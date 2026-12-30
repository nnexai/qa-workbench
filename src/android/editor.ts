import { existsSync } from "node:fs"
import { z } from "zod"
import { InputError, key } from "../model.ts"
import { hash } from "../work/projects.ts"
import {
  maxSteps,
  mayRepeat,
  problems,
  reviewNotes,
  startingSteps,
  type EditorApp,
  type EditorReview,
  type EditorStart,
  type Source,
} from "./journey-edit.ts"
import {
  androidList,
  build,
  checkBuild,
  configFile,
  configured,
  definition,
  describe,
  saveInspectedJourney,
  type Definition,
} from "./registry.ts"
import { isWebStep, journeySchema, packageSchema } from "./spec.ts"

const digest = z.string().regex(/^[0-9a-f]{64}$/, "Refresh the app and try again.")
const inputSchema = z.strictObject({
  source: z.strictObject({ name: key, package: packageSchema, sha256: digest, identity: digest }),
  name: key,
  title: z.string(),
  steps: z.array(z.unknown()).max(maxSteps, "Use 1 to " + maxSteps + " steps."),
})
const saveSchema = inputSchema.extend({ expect: digest })
const taken = "That Android journey name is taken. Choose another name."

// Only a plain offline registration can be copied. A later option must opt in
// here, so a copy can never quietly drop how its original is meant to run.
const supported: Record<string, string[]> = {
  registration: ["name", "info", "journey"],
  journey: ["title", "package", "steps"],
}
function offline(name: string): Definition {
  const app = configured(name)
  const plain = (value: object, fields: string[]) =>
    Object.entries(value).every(([field, v]) => v === undefined || fields.includes(field))
  if (!plain(app, supported.registration!) || !plain(app.journey, supported.journey!))
    throw new InputError("This editor supports offline Android journeys only.")
  return app
}

function publicFields(app: Definition) {
  const { name, title, version, size, package: id, sha256, identity } = describe(app)
  const typed = app.journey.steps.flatMap((s) => (s.action === "type" ? [s.text] : []))
  const source: Source = { name, package: id, sha256, identity }
  return { source, title: mayRepeat(title, typed) ? name : title, version, size }
}

export function editorApps(): { apps: EditorApp[] } {
  const apps: EditorApp[] = []
  for (const { name } of androidList().journeys)
    try {
      const app = offline(name)
      apps.push({ ...publicFields(app), steps: app.journey.steps.length })
    } catch {
      // It changed while listing, or needs options this editor cannot copy.
    }
  return { apps }
}

export function editorStart(name: string): EditorStart {
  const app = offline(name)
  checkBuild(app)
  return { ...publicFields(app), steps: startingSteps(app.journey) }
}

function current(source: Source) {
  const app = offline(source.name)
  const now = publicFields(app).source
  if (
    now.package !== source.package || now.sha256 !== source.sha256 || now.identity !== source.identity
  )
    throw new InputError("The app build or its journey changed. Load the current app and review again.")
  checkBuild(app)
  return app
}

// The approval covers the source build, its journey, the new name and every
// parsed instruction. Saving repeats this instead of trusting a client copy.
function review(raw: z.infer<typeof inputSchema>) {
  const app = current(raw.source)
  if (existsSync(configFile(raw.name))) throw new InputError(taken)
  const parsed = journeySchema.safeParse({ title: raw.title, package: app.info.package, steps: raw.steps })
  if (!parsed.success) {
    const { step, message } = problems(parsed.error)[0]!
    throw new InputError((step === undefined ? "" : "Step " + (step + 1) + " · ") + message)
  }
  if (parsed.data.steps.some(isWebStep)) throw new InputError("This editor supports offline Android journeys only.")
  const next = definition.parse({ name: raw.name, info: app.info, journey: parsed.data })
  return { app, next, expect: hash(JSON.stringify([raw.source, next])) }
}

export function reviewJourney(raw: unknown): EditorReview {
  const { next, expect } = review(inputSchema.parse(raw))
  const { name, journey, info } = next
  return {
    name, journey, expect, version: info.version, sha256: info.sha256, size: info.size,
    notes: reviewNotes(journey),
  }
}

export async function saveJourney(raw: unknown, signal?: AbortSignal) {
  const { expect, ...input } = saveSchema.parse(raw)
  const { app, next, expect: reviewed } = review(input)
  if (expect !== reviewed) throw new InputError("The journey changed after its review. Review it again.")
  return saveInspectedJourney(build(app), next, signal, () => current(input.source))
}

const base = "/api/android/editor"
export function editorGet(path: string) {
  if (path === base) return editorApps()
  const name = key.safeParse(path.slice(base.length + 1))
  if (!name.success) throw new InputError("Choose a registered Android app.")
  return editorStart(name.data)
}
export async function editorPost(path: string, raw: unknown, signal?: AbortSignal) {
  if (path === base + "/review") return reviewJourney(raw)
  if (path === base + "/save") return saveJourney(raw, signal)
  throw new InputError("Unknown Android editor operation.")
}
