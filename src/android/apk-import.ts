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
import { apkHeader, apkInput, apkLimit, openingProblem, type ApkReview } from "./apk-input.ts"
import { inspectApk } from "./driver.ts"
import { openingCheck } from "./opening.ts"
import { build, configFile, definition, editRegistry, revision, type Definition } from "./registry.ts"

const builds = join(dataDir, "android", "builds")
const saveInput = apkInput.extend({ expect: z.string().regex(/^[0-9a-f]{64}$/, "Review the app again.") })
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

async function handle(save: boolean, req: IncomingMessage, signal: AbortSignal): Promise<ApkReview> {
  const raw = metadata(req)
  const { expect, ...input } = save ? saveInput.parse(raw) : { ...apkInput.parse(raw), expect: undefined }
  const { name, by, value } = input
  const problem = openingProblem(input)
  if (problem) throw new InputError(problem)
  if (existsSync(configFile(name))) throw new InputError(taken)
  const size = Number(req.headers["content-length"])
  if (!size || size > apkLimit) throw new InputError("Choose one APK file of at most 160 MiB.")

  mkdirSync(builds, { recursive: true, mode: 0o700 })
  const temp = join(builds, "upload-" + identity(process.pid).replaceAll("/", "_") + "-" + randomUUID() + ".apk")
  try {
    const sha256 = await receive(req, temp, signal)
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
  } finally {
    rmSync(temp, { force: true })
  }
}

// Only a server that was started with the import enabled creates this. Nothing
// is remembered between a review and a save. The browser sends the file twice.
export function apkImporter() {
  let active: Promise<ApkReview> | undefined
  // A killed server cannot clean up. Leave uploads of other live servers alone.
  if (existsSync(builds))
    for (const file of readdirSync(builds)) {
      const owner = /^upload-(.+)-[0-9a-f-]{36}\.apk$/.exec(file)?.[1]
      if (owner && !live(owner.replaceAll("_", "/"))) rmSync(join(builds, file), { force: true })
    }
  return {
    async post(path: string, req: IncomingMessage, signal: AbortSignal) {
      const step = /^\/api\/android\/import\/(review|save)$/.exec(path)?.[1]
      if (!step) throw new InputError("Unknown Android import operation.")
      if (active) throw new InputError("Another APK is being checked. Try again when it finishes.")
      active = handle(step === "save", req, signal)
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
