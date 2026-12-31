import { createHash, randomUUID } from "node:crypto"
import { existsSync, mkdirSync, readdirSync, renameSync, rmSync } from "node:fs"
import { open } from "node:fs/promises"
import type { IncomingMessage } from "node:http"
import { dirname, join } from "node:path"
import { z } from "zod"
import { dataDir, write } from "../local.ts"
import { InputError } from "../model.ts"
import { identity, live } from "../process-owner.ts"
import { parseJson } from "../request-json.ts"
import {
  apkHeader, apkInput, apkLimit, filesInput, filesLimit, moveInput, openingProblem, readJourney, readPolicy, type ApkReview, type FilesInput,
} from "./apk-input.ts"
import { approval, searchInput, type discoveryApi } from "./discovery-api.ts"
import { replaySaved, type Replay } from "./discovery-replay.ts"
import { inspectApk } from "./driver.ts"
import { openingCheck } from "./opening.ts"
import { build, configFile, definition, editRegistry, registrations, revision, webProblem, type Definition } from "./registry.ts"
import type { Journey } from "./spec.ts"
import { bindStaging, checkStaging } from "./staging.ts"
import type { StagingBinding } from "./staging-spec.ts"
import { planUpdate, updateAndroid } from "./update.ts"

const builds = join(dataDir, "android", "builds")
const reviewed = (again: string) => ({ expect: z.string().regex(/^[0-9a-f]{64}$/, again) })
// Only the save request itself can ask for one run. No uploaded file can.
const saving = { ...reviewed("Review the app again."), run: z.literal(true).optional() }
const saveInput = apkInput.extend(saving)
const saveFilesInput = filesInput.extend(saving)
const applyInput = moveInput.extend(reviewed("Review the move again."))
const goalInput = searchInput.extend({ trusted: z.literal(true), staging: filesInput.shape.staging })
const findInput = approval.extend({ input: goalInput })
type Discovery = ReturnType<typeof discoveryApi>
const taken = "That Android journey name is taken. Choose another name."
const unreadable = "The app details could not be read. Refresh the page and try again."
const interrupted = "The upload was interrupted. Nothing was saved."
type Chunks = AsyncIterable<Buffer>
// Keep the connection usable for the answer if the upload is refused.
const chunksOf = (req: IncomingMessage): AsyncIterator<Buffer> & Chunks => req.iterator({ destroyOnReturn: false })

function metadata(req: IncomingMessage): unknown {
  const raw = req.headers[apkHeader.toLowerCase()]
  try {
    if (typeof raw === "string" && raw.length <= 4096) return parseJson(decodeURIComponent(raw))
  } catch {
    // Reported below without repeating what was sent.
  }
  throw new InputError(unreadable)
}

// Node never reads past a declared length, so the limit holds before any byte
// is stored. The caller has created the file and removes it on every path.
async function receive(req: IncomingMessage, chunks: Chunks, file: string, signal: AbortSignal) {
  const hash = createHash("sha256")
  const out = await open(file, "wx", 0o600)
  try {
    for await (const chunk of chunks) {
      signal.throwIfAborted()
      hash.update(chunk)
      await out.writeFile(chunk)
    }
  } catch {
    throw new InputError(signal.aborted || req.destroyed
      ? interrupted
      : "The APK could not be stored. Check disk space and permissions on the Workbench host.")
  } finally {
    await out.close()
  }
  return hash.digest("hex")
}

// The new build and its registration appear together, or not at all.
function publish(next: Definition, temp: string, signal: AbortSignal) {
  mkdirSync(dirname(configFile(next.name)), { recursive: true, mode: 0o700 })
  editRegistry(() => {
    signal.throwIfAborted()
    if (next.staging) checkStaging(next.staging)
    if (existsSync(configFile(next.name))) throw new InputError(taken)
    renameSync(temp, build(next))
    try {
      write(configFile(next.name), next)
    } catch (e) {
      rmSync(build(next), { force: true })
      throw e
    }
  })
}

function checkSize(req: IncomingMessage, before = 0) {
  const size = Number(req.headers["content-length"]) - before
  if (!(size > 0 && size <= apkLimit)) throw new InputError("Choose one APK file of at most 160 MiB.")
}

// Keep one upload as a private file for as long as it is being used.
async function received<T>(
  req: IncomingMessage, signal: AbortSignal, use: (file: string, sha256: string) => Promise<T>, chunks: Chunks = chunksOf(req),
) {
  mkdirSync(builds, { recursive: true, mode: 0o700 })
  const temp = join(builds, "upload-" + identity(process.pid).replaceAll("/", "_") + "-" + randomUUID() + ".apk")
  try {
    return await use(temp, await receive(req, chunks, temp, signal))
  } finally {
    rmSync(temp, { force: true })
  }
}

type NewApp = { name: string; expect?: string; run?: true; staging?: StagingBinding; journey: (apk: string) => Journey }

// A review and a save build the same registration. Only the save needs a stamp.
async function register(
  { name, expect, run, staging, journey }: NewApp, save: boolean, req: IncomingMessage, signal: AbortSignal, chunks?: Chunks,
): Promise<ApkReview & { replay?: Replay }> {
  return received(req, signal, async (temp, sha256) => {
    const info = await inspectApk(temp, signal)
    if (info.sha256 !== sha256) throw new InputError("The APK changed while being inspected. Try again.")
    const next = definition.parse({ name, info, journey: journey(info.package), ...(staging && { staging }) })
    // Covers the bytes, what the SDK read from them, the name, every step and
    // the staging policy as the environment permits it now.
    const stamp = revision(next)
    if (save) {
      if (expect !== stamp) throw new InputError((staging ? "The APK, its files or the staging access" : "The APK or its details") + " changed after the review. Review the app again.")
      publish(next, temp, signal)
    }
    const review = { name, journey: next.journey, version: info.version, sha256, size: info.size, expect: stamp, ...(staging && { staging }) }
    // The app stays saved whatever comes of its run. Only offline fields are
    // passed on, so a network binding added since then is a difference.
    return save && run ? { ...review, replay: await replaySaved({ name, info, journey: next.journey }, signal) } : review
  }, chunks)
}

async function add(save: boolean, req: IncomingMessage, signal: AbortSignal) {
  const raw = metadata(req)
  const { expect, run, ...input } = save ? saveInput.parse(raw) : { ...apkInput.parse(raw), expect: undefined, run: undefined }
  const { name, by, value } = input
  const problem = openingProblem(input)
  if (problem) throw new InputError(problem)
  if (existsSync(configFile(name))) throw new InputError(taken)
  checkSize(req)
  return register({ name, expect, run, journey: (apk) => ({ ...openingCheck({ [by]: value.trim() }), package: apk }) }, save, req, signal)
}

function fromPolicy(access: FilesInput["staging"]) {
  if (!access) return
  const policy = readPolicy(access.policy)
  if (!policy.value) throw new InputError("Staging file. " + policy.problem)
  return bindStaging({ environment: access.environment, staging: policy.value })
}

function fromFiles(raw: unknown, save: boolean): NewApp {
  const { name, expect, run, journey: text, staging: access } =
    save ? saveFilesInput.parse(raw) : { ...filesInput.parse(raw), expect: undefined, run: undefined }
  if (run && access)
    throw new InputError("Only an offline journey can run as it is saved. Save a staging journey, then review and approve its run separately.")
  const journey = readJourney(text)
  if (!journey.value) throw new InputError("Journey file. " + journey.problem)
  const staging = fromPolicy(access)
  if (existsSync(configFile(name))) throw new InputError(taken)
  const problem = webProblem(journey.value, staging)
  if (problem) throw new InputError(problem)
  return {
    name, expect, run, staging,
    journey(apk) {
      if (apk !== journey.value.package) throw new InputError("This APK is " + apk + ". The journey file is for a different package.")
      return journey.value
    },
  }
}

// The body is one JSON object of exactly the declared size, then the APK. The
// files are checked in memory before any part of the APK is stored.
async function withFiles<T>(req: IncomingMessage, use: (raw: unknown, chunks: Chunks) => Promise<T>) {
  const count = req.headers[apkHeader.toLowerCase()]
  const size = typeof count === "string" && /^[1-9]\d{0,6}$/.test(count) ? Number(count) : 0
  if (!size || size > filesLimit) throw new InputError(unreadable)
  checkSize(req, size)
  const chunks = chunksOf(req)
  try {
    const parts: Buffer[] = []
    for (let read = 0; read < size; read += parts.at(-1)!.length) {
      const next = await chunks.next().catch(() => undefined)
      if (!next || next.done) throw new InputError(interrupted)
      parts.push(next.value)
    }
    const start = Buffer.concat(parts)
    let raw: unknown
    try {
      raw = parseJson(new TextDecoder("utf-8", { fatal: true }).decode(start.subarray(0, size)))
    } catch {
      throw new InputError(unreadable)
    }
    return await use(raw, (async function* () {
      if (start.length > size) yield start.subarray(size)
      yield* chunks
    })())
  } finally {
    await chunks.return?.()
    // A browser reads an early answer only after it has sent everything.
    req.resume()
  }
}

function addFiles(save: boolean, req: IncomingMessage, signal: AbortSignal) {
  return withFiles(req, (raw, chunks) => register(fromFiles(raw, save), save, req, signal, chunks))
}

// Inspect the exact bytes on both requests. Only a confirmed path can publish
// a registration. Closing a review or a failed search leaves no seed journey.
function findRoute(discovery: Discovery, start: boolean, req: IncomingMessage, signal: AbortSignal) {
  return withFiles(req, (raw, chunks) => {
    const task = start ? findInput.parse(raw) : { input: goalInput.parse(raw) }
    const staging = fromPolicy(task.input.staging)
    if (existsSync(configFile(task.input.name))) throw new InputError(taken)
    return received(req, signal, async (apk, sha256) => {
      const info = await inspectApk(apk, signal)
      if (info.sha256 !== sha256) throw new InputError("The APK changed while being inspected. Try again.")
      return discovery.search(task, { apk, info, staging }, signal)
    }, chunks)
  })
}

// Any journey on the build names the same group and gives the same stamp.
function onBuild(sha256: string) {
  const app = registrations().apps.find((app) => app.info.sha256 === sha256)
  if (!app) throw new InputError("No journey uses this build any more. No journey was changed. Refresh the page to see their current builds.")
  return app.name
}

// The same plan, stamp and switch as qa android update.
async function move(apply: boolean, req: IncomingMessage, signal: AbortSignal) {
  const raw = metadata(req)
  const { from, expect } = apply ? applyInput.parse(raw) : { ...moveInput.parse(raw), expect: undefined }
  onBuild(from)
  checkSize(req)
  return received(req, signal, async (file) => {
    // The upload can take minutes. Find the group as it is now.
    const name = onBuild(from)
    if (expect) return updateAndroid(name, file, expect, inspectApk, signal)
    const plan = await planUpdate(name, file, inspectApk, signal)
    if (plan.from.sha256 !== from) throw new InputError("The journeys changed during the review. Review the move again.")
    return plan
  })
}

const operations: Record<string, (req: IncomingMessage, signal: AbortSignal, discovery: Discovery) => Promise<unknown>> = {
  review: (req, signal) => add(false, req, signal),
  save: (req, signal) => add(true, req, signal),
  "review-files": (req, signal) => addFiles(false, req, signal),
  "save-files": (req, signal) => addFiles(true, req, signal),
  "discovery/plan": (req, signal, discovery) => findRoute(discovery, false, req, signal),
  "discovery/start": (req, signal, discovery) => findRoute(discovery, true, req, signal),
  "move/review": (req, signal) => move(false, req, signal),
  "move/apply": (req, signal) => move(true, req, signal),
}

// Only a server that was started with the import enabled creates this. Nothing
// is remembered between a review and its approval. The browser sends the file twice.
export function apkImporter(discovery: Discovery) {
  let active: Promise<unknown> | undefined
  // A killed server cannot clean up. Leave uploads of other live servers alone.
  if (existsSync(builds))
    for (const file of readdirSync(builds)) {
      const owner = /^upload-(.+)-[0-9a-f-]{36}\.apk$/.exec(file)?.[1]
      if (owner && !live(owner.replaceAll("_", "/"))) rmSync(join(builds, file), { force: true })
    }
  return {
    async post(path: string, req: IncomingMessage, signal: AbortSignal) {
      const step = path.slice("/api/android/import/".length)
      if (!Object.hasOwn(operations, step)) throw new InputError("Unknown Android import operation.")
      if (active) throw new InputError("Another APK is being checked. Try again when it finishes.")
      active = operations[step]!(req, signal, discovery)
      try {
        return await active
      } finally {
        active = undefined
      }
    },
    async close() {
      await active?.catch(() => {})
    },
  }
}
