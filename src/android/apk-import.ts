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
import { apkHeader, apkInput, apkLimit, moveInput, openingProblem, type ApkReview } from "./apk-input.ts"
import { inspectApk } from "./driver.ts"
import { openingCheck } from "./opening.ts"
import { build, configFile, definition, editRegistry, registrations, revision, type Definition } from "./registry.ts"
import { planUpdate, updateAndroid, type UpdatePlan, type UpdateResult } from "./update.ts"

const builds = join(dataDir, "android", "builds")
const reviewed = (again: string) => ({ expect: z.string().regex(/^[0-9a-f]{64}$/, again) })
const saveInput = apkInput.extend(reviewed("Review the app again."))
const applyInput = moveInput.extend(reviewed("Review the move again."))
type Answer = ApkReview | UpdatePlan | UpdateResult
const taken = "That Android journey name is taken. Choose another name."

function metadata(req: IncomingMessage): unknown {
  const raw = req.headers[apkHeader.toLowerCase()]
  try {
    if (typeof raw === "string" && raw.length <= 4096) return parseJson(decodeURIComponent(raw))
  } catch {
    // Reported below without repeating what was sent.
  }
  throw new InputError("The app details could not be read. Refresh the page and try again.")
}

// Node never reads past a declared length, so the limit holds before any byte
// is stored. The caller has created the file and removes it on every path.
async function receive(req: IncomingMessage, file: string, signal: AbortSignal) {
  const hash = createHash("sha256")
  const out = await open(file, "wx", 0o600)
  try {
    // Keep the connection usable for the answer if the disk is full.
    for await (const chunk of req.iterator({ destroyOnReturn: false })) {
      signal.throwIfAborted()
      hash.update(chunk)
      await out.writeFile(chunk)
    }
  } catch {
    throw new InputError(signal.aborted || req.destroyed
      ? "The upload was interrupted. Nothing was saved."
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

// Keep one upload as a private file for as long as it is being used.
async function received<T>(req: IncomingMessage, signal: AbortSignal, use: (file: string, sha256: string) => Promise<T>) {
  const size = Number(req.headers["content-length"])
  if (!size || size > apkLimit) throw new InputError("Choose one APK file of at most 160 MiB.")
  mkdirSync(builds, { recursive: true, mode: 0o700 })
  const temp = join(builds, "upload-" + identity(process.pid).replaceAll("/", "_") + "-" + randomUUID() + ".apk")
  try {
    return await use(temp, await receive(req, temp, signal))
  } finally {
    rmSync(temp, { force: true })
  }
}

async function add(save: boolean, req: IncomingMessage, signal: AbortSignal): Promise<ApkReview> {
  const raw = metadata(req)
  const { expect, ...input } = save ? saveInput.parse(raw) : { ...apkInput.parse(raw), expect: undefined }
  const { name, by, value } = input
  const problem = openingProblem(input)
  if (problem) throw new InputError(problem)
  if (existsSync(configFile(name))) throw new InputError(taken)
  return received(req, signal, async (temp, sha256) => {
    const info = await inspectApk(temp, signal)
    if (info.sha256 !== sha256) throw new InputError("The APK changed while being inspected. Try again.")
    const journey = { ...openingCheck({ [by]: value.trim() }), package: info.package }
    const next = definition.parse({ name, info, journey })
    // Covers the bytes, what the SDK read from them, the name and the check.
    const stamp = revision(next)
    if (save) {
      if (expect !== stamp) throw new InputError("The APK or its details changed after the review. Review the app again.")
      publish(next, temp, signal)
    }
    return { name, journey: next.journey, version: info.version, sha256, size: info.size, expect: stamp }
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
  return received(req, signal, async (file) => {
    // The upload can take minutes. Find the group as it is now.
    const name = onBuild(from)
    if (expect) return updateAndroid(name, file, expect, inspectApk, signal)
    const plan = await planUpdate(name, file, inspectApk, signal)
    if (plan.from.sha256 !== from) throw new InputError("The journeys changed during the review. Review the move again.")
    return plan
  })
}

const operations: Record<string, (req: IncomingMessage, signal: AbortSignal) => Promise<Answer>> = {
  review: (req, signal) => add(false, req, signal),
  save: (req, signal) => add(true, req, signal),
  "move/review": (req, signal) => move(false, req, signal),
  "move/apply": (req, signal) => move(true, req, signal),
}

// Only a server that was started with the import enabled creates this. Nothing
// is remembered between a review and its approval. The browser sends the file twice.
export function apkImporter() {
  let active: Promise<Answer> | undefined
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
      active = operations[step]!(req, signal)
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
