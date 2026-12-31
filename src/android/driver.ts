import { execFile } from "node:child_process"
import { createHash } from "node:crypto"
import {
  constants,
  createWriteStream,
  lstatSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from "node:fs"
import { open } from "node:fs/promises"
import { join, resolve } from "node:path"
import { pipeline } from "node:stream/promises"
import { promisify } from "node:util"
import { InputError } from "../model.ts"
import type { GuestDelivery, GuestReader } from "./device/guest.ts"
import { isWebStep, journeySchema, packageSchema, type Journey, type Observation } from "./spec.ts"
import type { DeviceGateway } from "./staging-run.ts"
import type { Exploration } from "./explore-agent.ts"
import { firstDevicePort, type StageProof } from "./staging-spec.ts"

import { directPath, privateTemp } from "./emulator/files.ts"
import { executePhone } from "./emulator/protocol.ts"
import { inspectBackend, nativeLibraryIssue, runBackend } from "./emulator/tools.ts"
import { MiB, type ApkTool, type EmulatorBackend, type SdkTools } from "./emulator/types.ts"

export { doctor } from "./emulator/tools.ts"
export type { GuestDelivery, GuestReader } from "./device/guest.ts"
export type ApkInfo = { package: string; version: string; activity: string; sha256: string; size: number }
export type JourneyOptions = {
  apk: string
  sha256?: string
  journey: Journey
  output: string
  signal?: AbortSignal
  progress?: (message: string) => void
  readGuestJson?: GuestReader
  gateway?: DeviceGateway
  explore?: Exploration
}
export type JourneyResult = {
  observations: Observation[]; error?: string; guest?: GuestDelivery; staging?: StageProof
  /** The first phone stalled during its cold boot and a second one was launched. */
  bootRetry?: true
}

// Read an immutable private copy for both metadata and installation. Never
// reopen an APK by its supplied name between validating and running it.
export async function snapshotApk(path: string, file: string, signal?: AbortSignal) {
  const message = "Choose one unlinked, regular APK file of at most 160 MiB."
  try {
    const source = resolve(path)
    if (!directPath(source)) throw new InputError(message)
    const fd = await open(source, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
    try {
      const stat = await fd.stat()
      if (!stat.isFile() || stat.nlink !== 1 || !stat.size || stat.size > 160 * MiB)
        throw new InputError(message)
      const hash = createHash("sha256")
      const reader = fd.createReadStream({ autoClose: false, end: stat.size - 1 })
      reader.on("data", (chunk) => hash.update(chunk))
      await pipeline(reader, createWriteStream(file, { flags: "wx", mode: 0o600 }), { signal })
      const after = await fd.stat()
      if (reader.bytesRead !== stat.size || after.size !== stat.size || after.mtimeMs !== stat.mtimeMs)
        throw new InputError("The APK changed while being read. Try again.")
      return { sha256: hash.digest("hex"), size: stat.size }
    } finally {
      await fd.close()
    }
  } catch (e) {
    throw e instanceof InputError ? e : new InputError(message)
  }
}

async function metadata(apk: string, backend: EmulatorBackend, tools: SdkTools, signal?: AbortSignal) {
  const tool = (name: ApkTool) => {
    const { file, args, cwd, env } = backend.inspect(tools, apk, name)
    return promisify(execFile)(file, args, {
      cwd, env, signal, timeout: 15_000, killSignal: "SIGKILL", maxBuffer: MiB,
    })
  }
  let out: string
  try {
    out = (await tool("aapt2")).stdout
  } catch {
    throw new InputError("Cannot read the APK manifest. Check the Android SDK and use a standalone APK.")
  }
  const info = /^package: name='([^'\r\n]+)' versionCode='(\d*)' versionName='([^'\r\n]*)'/m.exec(out)
  const name = packageSchema.safeParse(info?.[1])
  const activity = /^launchable-activity: name='([A-Za-z_$][\w$]*(?:\.[A-Za-z_$][\w$]*)+)'/m.exec(out)?.[1]
  if (!info || !name.success || !activity || activity.length > 512)
    throw new InputError("Use a standalone Android APK with a valid application ID and launcher activity.")
  try {
    await tool("apksigner")
  } catch {
    throw new InputError(
      "The Android SDK could not verify this APK's signature. Use an intact, signed build.",
    )
  }
  const mismatch = nativeLibraryIssue(backend, tools, out)
  if (mismatch) throw new InputError(mismatch)
  const version = /^[\w .+()-]{1,80}$/.test(info[3]!) ? info[3]! : info[2] || "unspecified"
  return { package: name.data, version, activity }
}

export async function inspectApk(apk: string, signal?: AbortSignal): Promise<ApkInfo> {
  const temp = privateTemp("qa-apk-")
  try {
    const file = join(temp, "app.apk")
    const copy = await snapshotApk(apk, file, signal)
    const { backend, tools } = inspectBackend()
    return { ...copy, ...(await metadata(file, backend, tools, signal)) }
  } finally {
    rmSync(temp, { recursive: true, force: true })
  }
}

export async function runJourney(options: JourneyOptions): Promise<JourneyResult> {
  return attemptJourney(options, true)
}

async function attemptJourney(options: JourneyOptions, retry: boolean): Promise<JourneyResult> {
  const { signal, apk, output, progress, sha256, gateway } = options
  if (gateway && options.readGuestJson)
    throw new InputError("Choose either Android staging or one guest JSON endpoint.")
  const parsed = journeySchema.safeParse(options.journey)
  if (!parsed.success)
    return {
      observations: [],
      error: "Invalid Android journey. Check the steps and finish with a visible check.",
    }
  const journey = parsed.data
  if (journey.steps.some((step) => isWebStep(step) && (!gateway || (step.origin ?? 0) >= gateway.ports)))
    return { observations: [], error: "A WebView step needs its origin in the reviewed Android staging policy." }
  if (options.explore && (!!gateway !== !!options.explore.grants || options.readGuestJson || journey.steps.length !== 1 ||
      journey.steps[0]!.action !== "visible"))
    throw new InputError("Explore one expected screen with the reviewed Android network mode.")
  let temp: string | undefined
  try {
    signal?.throwIfAborted()
    if (
      !directPath(output) ||
      !lstatSync(output).isDirectory() ||
      readdirSync(output).length
    )
      throw new InputError("Choose a new, empty Android evidence directory.")
    const { backend, tools } = await runBackend(signal)
    signal?.throwIfAborted()
    progress?.("Checking the Android package and journey")
    temp = privateTemp("qa-phone-")
    const file = join(temp, "app.apk")
    const copy = await snapshotApk(apk, file, signal)
    if (sha256 !== undefined && sha256 !== copy.sha256)
      throw new InputError("The Android APK changed. Review and register the replacement before testing it.")
    const info = await metadata(file, backend, tools, signal)
    if (info.package !== journey.package)
      throw new InputError("The APK application ID does not match this journey.")
    writeFileSync(
      join(temp, "plan.json"),
      JSON.stringify({
        ...journey, activity: info.activity, guest: Boolean(options.readGuestJson),
        ...(options.explore && { explore: { limit: options.explore.limit, ...options.explore.grants } }),
        ...(gateway && { staging: { first: firstDevicePort, count: gateway.ports, screenshots: gateway.screenshots } }),
      }),
      {
        mode: 0o600,
      },
    )
    const mode = gateway ? "with approved staging endpoints" : options.readGuestJson ? "with one JSON endpoint" : "offline"
    progress?.("Starting Android 36.1 " + backend.profile.abi + " on " + backend.profile.accelerator + " " + mode)
    signal?.throwIfAborted()
    const command = backend.launch(tools, { directory: temp, stage: gateway?.directory })
    const { coldBootTimeout, ...result } = await executePhone(command, backend.profile, { ...options, journey })
    // Record the second phone only after its launch, whatever its outcome.
    if (!retry) return { ...result, bootRetry: true }
    if (!coldBootTimeout || signal?.aborted) return result
    // Nothing was installed or run. Keep the approved bytes, but give
    // Android a new home, virtual device, ADB server and process group.
    progress?.("Android did not finish booting. Trying one fresh phone before installing the APK")
    return await attemptJourney({ ...options, apk: file, sha256: copy.sha256 }, false)
  } catch (e) {
    return {
      observations: [],
      error: signal?.aborted
        ? "Android journey cancelled."
        : e instanceof InputError
          ? e.message
          : "Could not prepare private Android test files.",
    }
  } finally {
    if (temp) rmSync(temp, { recursive: true, force: true, maxRetries: 3 })
  }
}
