import { existsSync, mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { z } from "zod"
import { InputError, key } from "../model.ts"
import { hash } from "../work/projects.ts"
import { editorStart, reviewJourney, saveJourney } from "./editor.ts"
import { permittedLabels } from "./explore-agent.ts"
import { discoverOffline } from "./explore.ts"
import { discoverOnStaging } from "./explore-staging.ts"
import { openingCheck } from "./opening.ts"
import { build, checkBuild, configFile, configured, describe, revision } from "./registry.ts"
import { journeySchema } from "./spec.ts"

const digest = z.string().regex(/^[0-9a-f]{64}$/, "Refresh the app to review this build.")
// The web app can use only a registration it displayed. No file paths,
// raw policies, model settings, user scripts or replay approval.
const request = z.strictObject({
  source: z.strictObject({ name: key, sha256: digest, identity: digest }),
  name: key,
  label: z.string().optional(),
  id: z.string().optional(),
  hint: z.string().trim().min(1).max(160).regex(/^[^\p{C}\u2028\u2029]+$/u).optional(),
  limit: z.int().min(1).max(12).default(6),
  mayTap: permittedLabels.optional(),
})
const start = z.strictObject({ input: request, expect: digest, allowCommit: z.literal(true).optional() })

async function discover({ input, expect, allowCommit }: {
  input: z.infer<typeof request>; expect?: string; allowCommit?: true
}, signal: AbortSignal) {
  const { source, name, label, id, hint, limit, mayTap } = input
  const app = configured(source.name)
  const { info } = app
  if (app.guest || info.sha256 !== source.sha256 || describe(app).identity !== source.identity)
    throw new InputError("Choose an unchanged offline or staging build. Refresh the app to check its current settings.")
  if (existsSync(configFile(name))) throw new InputError("That Android journey name is taken. Choose another name.")
  if (!!app.staging !== !!mayTap) throw new InputError("List the permitted control labels for a staging build only.")
  checkBuild(app)
  const wanted = "Find " + (label ?? id ?? "")
  const check = openingCheck({ label, id, title: wanted.length <= 160 ? wanted : "Find the expected screen" })
  const journey = journeySchema.parse({ ...check, package: info.package })
  signal.throwIfAborted()
  const output = mkdtempSync(join(tmpdir(), "qa-find-"))
  try {
    const apk = build(app)
    if (app.staging && mayTap) return await discoverOnStaging(
      { registered: app, apk, info, name, journey, hint, limit, output, signal },
      { pin: app.staging, mayTap, expect, plan: expect === undefined, allowCommit: !!allowCommit },
    )
    if (allowCommit) throw new InputError("An offline journey cannot approve changes to a site.")
    const { source: current } = editorStart(source.name)
    if (current.identity !== source.identity || current.sha256 !== source.sha256)
      throw new InputError("The Android journey changed. Refresh the app.")
    const review = {
      format: "qa.android.discovery/v1", source: app.name, revision: revision(app),
      package: info.package, version: info.version, sha256: info.sha256,
      title: journey.title, goal: journey.steps[0]!, hint, limit, saveAs: name,
    }
    const stamp = hash(JSON.stringify(review))
    if (expect === undefined) return { ...review, stamp,
      note: "Local discovery can tap controls and use Back. A route must be replayed independently to verify it." }
    if (expect !== stamp) throw new InputError("The Android discovery plan changed. Review it again.")
    const candidate = await discoverOffline({ apk, sha256: info.sha256, journey, output, signal },
      limit, [hint, label ?? id].filter(Boolean).join(" "))
    if ("error" in candidate || signal.aborted)
      return { status: signal.aborted ? "cancelled" : "inconclusive", saved: false,
        reason: signal.aborted ? "Discovery stopped." : "error" in candidate ? candidate.error : "No route was confirmed." }
    const draft = { source: current, name, title: journey.title, steps: candidate.journey.steps }
    const checked = reviewJourney(draft)
    await saveJourney({ ...draft, expect: checked.expect }, signal)
    return { status: "saved", saved: true, name, journey: candidate.journey, view: "#runs/android/" + name }
  } finally {
    rmSync(output, { recursive: true, force: true })
  }
}

// The start request owns the phone. Disconnecting stops discovery, then
// the staging gateway drains any accepted request and confirms cleanup.
export function discoveryApi() {
  let active: Promise<unknown> | undefined
  const closing = new AbortController()
  return {
    async post(path: string, raw: unknown, signal: AbortSignal) {
      const stop = AbortSignal.any([signal, closing.signal])
      if (path === "/api/android/discovery/plan") return discover({ input: request.parse(raw) }, stop)
      if (path !== "/api/android/discovery/start") throw new InputError("Unknown Android discovery operation.")
      if (active) throw new InputError("Workbench is already finding a route. Wait for it to finish.")
      active = discover(start.parse(raw), stop)
      try { return await active }
      finally { active = undefined }
    },
    async close() {
      closing.abort()
      await active?.catch(() => {})
    },
  }
}
