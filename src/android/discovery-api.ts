import { emulatorId } from "./emulator/profile.ts"
import { randomBytes } from "node:crypto"
import { existsSync, rmSync } from "node:fs"
import { privateTemp } from "./emulator/files.ts"
import { z } from "zod"
import { config } from "../local.ts"
import { InputError, key } from "../model.ts"
import { hasPi } from "../pi.ts"
import { hash } from "../work/projects.ts"
import { replaySaved } from "./discovery-replay.ts"
import { editorStart, reviewJourney, saveJourney } from "./editor.ts"
import { permittedLabels } from "./explore-agent.ts"
import { discoverOffline } from "./explore.ts"
import { discoverOnStaging } from "./explore-staging.ts"
import { openingCheck } from "./opening.ts"
import {
  build, checkBuild, configFile, configured, definition, describe, revision, saveInspectedJourney, type Definition,
} from "./registry.ts"
import { journeySchema } from "./spec.ts"

const digest = z.string().regex(/^[0-9a-f]{64}$/, "Refresh the app to review this build.")
// Neither form accepts file paths, model settings, user scripts or approval to
// change a site during a replay. An offline search can ask for one replay.
// It can also ask for the operator's model, but never name one.
export const searchInput = z.strictObject({
  name: key,
  label: z.string().optional(),
  id: z.string().optional(),
  hint: z.string().trim().min(1).max(160).regex(/^[^\p{C}\u2028\u2029]+$/u).optional(),
  limit: z.int().min(1).max(12).default(6),
  mayTap: permittedLabels.optional(),
  replay: z.literal(true).optional(),
  agent: z.literal(true).optional(),
})
const request = searchInput.extend({ source: z.strictObject({ name: key, sha256: digest, identity: digest }) })
export const approval = z.strictObject({
  expect: digest, allowCommit: z.literal(true).optional(), allowModel: z.literal(true).optional(),
})
const start = approval.extend({ input: request })

type Search = { input: z.infer<typeof searchInput>; expect?: string; allowCommit?: true; allowModel?: true }
type Subject = Pick<Definition, "info" | "staging"> & { apk: string; registered?: Definition }

// Only Workbench's own settings choose the model. Pi's account default is never
// used, and a name without a provider would let Pi pick one. This sends nothing.
function configuredModel() {
  const { models, runnerModel } = config()
  const model = models.executor?.model ?? runnerModel
  const local = " Or leave the model option off to search locally."
  if (!model) throw new InputError("No model is set for this search. Set an Execution model or the Runner default in Models." + local)
  if (!/^[^/]+\/[^/]/.test(model)) throw new InputError("The model in Models needs its provider, as PROVIDER/NAME." + local)
  if (!hasPi()) throw new InputError("Pi is not available on the Workbench host. Install Pi and sign in there to use a model." + local)
  return model
}

async function discover({ input, expect, allowCommit, allowModel }: Search, subject: Subject, signal: AbortSignal) {
  const { name, label, id, hint, limit, mayTap, replay, agent } = input
  const { apk, info, staging, registered } = subject
  if (replay && (staging || mayTap || allowCommit || registered?.guest))
    throw new InputError("Only an offline search can replay its route. Save a staging route, then review and approve its run separately.")
  if (agent && (staging || mayTap || allowCommit || registered?.guest))
    throw new InputError("A model can choose controls only in an offline search. Leave the model option off here.")
  if (existsSync(configFile(name))) throw new InputError("That Android journey name is taken. Choose another name.")
  if (!!staging !== !!mayTap) throw new InputError("List the permitted control labels for a staging build only.")
  const wanted = "Find " + (label ?? id ?? "")
  const check = openingCheck({ label, id, title: wanted.length <= 160 ? wanted : "Find the expected screen" })
  const journey = journeySchema.parse({ ...check, package: info.package })
  signal.throwIfAborted()
  const output = privateTemp("qa-find-")
  try {
    if (staging && mayTap) {
      const result = await discoverOnStaging(
        { registered, apk, info, name, journey, hint, limit, output, signal },
        { pin: staging, mayTap, expect, plan: expect === undefined, allowCommit: !!allowCommit },
      )
      return expect === undefined ? { ...result, size: info.size } : result
    }
    if (allowCommit) throw new InputError("An offline journey cannot approve changes to a site.")
    const current = registered && editorStart(registered.name).source
    if (current && registered && (current.identity !== describe(registered).identity || current.sha256 !== info.sha256))
      throw new InputError("The Android journey changed. Refresh the app.")
    const model = agent && configuredModel()
    const review = {
      format: "qa.android.discovery/v1", emulator: emulatorId(), ...(registered && { source: registered.name, revision: revision(registered) }),
      package: info.package, version: info.version, sha256: info.sha256, size: info.size,
      title: journey.title, goal: journey.steps[0]!, hint, limit, saveAs: name,
      ...(replay && { replay }), ...(model && { model }),
    }
    const stamp = hash(JSON.stringify(review))
    if (expect === undefined) return { ...review, stamp,
      note: (model ? "The model can only pick an offered control, go Back or stop. "
        : "Local discovery can tap controls and use Back. ") + (replay
        ? "Finding a route is not a pass. Only the replay on a fresh phone can verify it."
        : "A route must be replayed independently to verify it.") }
    if (expect !== stamp) throw new InputError("The Android discovery plan changed. Review it again.")
    if (model && !allowModel) throw new InputError("Approve sharing this search with the model, or review it again without one.")
    const candidate = await discoverOffline({ apk, sha256: info.sha256, journey, output, signal },
      limit, [hint, label ?? id].filter(Boolean).join(" "), model)
    if ("error" in candidate || signal.aborted)
      return { status: signal.aborted ? "cancelled" : "inconclusive", saved: false,
        reason: signal.aborted ? "Discovery stopped." : "error" in candidate ? candidate.error : "No route was confirmed." }
    if (current) {
      const draft = { source: current, name, title: journey.title, steps: candidate.journey.steps }
      const checked = reviewJourney(draft)
      await saveJourney({ ...draft, expect: checked.expect }, signal)
    } else {
      await saveInspectedJourney(apk, definition.parse({ name, info, journey: candidate.journey }), signal)
    }
    const saved = { status: "saved", saved: true, name, journey: candidate.journey, view: "#runs/android/" + name }
    // The route stays saved whatever comes of its replay.
    return replay ? { ...saved, replay: await replaySaved({ name, info, journey: candidate.journey }, signal) } : saved
  } finally {
    rmSync(output, { recursive: true, force: true })
  }
}

// Registered builds and new uploads share one discovery slot. Disconnecting
// stops the phone, then the gateway drains requests and confirms cleanup.
export function discoveryApi() {
  let active: Promise<unknown> | undefined
  const closing = new AbortController()
  // Reviewing an identical search must never revive an earlier approval.
  // Remember only a digest, never the controls, requested goal or APK.
  const offered = new Map<string, { stamp: string; until: number }>()
  async function search(task: Search, subject: Subject, signal: AbortSignal) {
    const stop = AbortSignal.any([signal, closing.signal])
    stop.throwIfAborted()
    if (task.expect === undefined) {
      const review = await discover(task, subject, stop)
      if (task.input.agent && "stamp" in review && review.stamp) {
        while (offered.size >= 100) offered.delete(offered.keys().next().value!)
        const stamp = randomBytes(32).toString("hex")
        offered.set(stamp, { stamp: review.stamp, until: Date.now() + 15 * 60_000 })
        return { ...review, stamp }
      }
      return review
    }
    if (task.input.agent || task.allowModel) {
      const approval = offered.get(task.expect)
      offered.delete(task.expect)
      if (!approval || approval.until <= Date.now() || !task.input.agent)
        throw new InputError("Review this search again. Each approval shares one search with the model.")
      task = { ...task, expect: approval.stamp }
    }
    if (active) throw new InputError("Workbench is already finding a route. Wait for it to finish.")
    active = discover(task, subject, stop)
    try { return await active }
    finally { active = undefined }
  }
  return {
    search,
    async post(path: string, raw: unknown, signal: AbortSignal) {
      const task = path === "/api/android/discovery/plan" ? { input: request.parse(raw) }
        : path === "/api/android/discovery/start" ? start.parse(raw) : undefined
      if (!task) throw new InputError("Unknown Android discovery operation.")
      const { source } = task.input
      const app = configured(source.name)
      if (app.guest || app.info.sha256 !== source.sha256 || describe(app).identity !== source.identity)
        throw new InputError("Choose an unchanged offline or staging build. Refresh the app to check its current settings.")
      checkBuild(app)
      return search(task, { registered: app, apk: build(app), info: app.info, staging: app.staging }, signal)
    },
    async close() {
      closing.abort()
      offered.clear()
      await active?.catch(() => {})
    },
  }
}
