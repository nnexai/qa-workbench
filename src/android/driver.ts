import { execFile, spawn, spawnSync } from "node:child_process"
import { createHash } from "node:crypto"
import {
  accessSync,
  constants,
  createWriteStream,
  existsSync,
  lstatSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs"
import { open } from "node:fs/promises"
import { homedir, tmpdir } from "node:os"
import { basename, isAbsolute, join, resolve } from "node:path"
import { pipeline } from "node:stream/promises"
import { promisify } from "node:util"
import { PNG } from "pngjs"
import { InputError } from "../model.ts"
import { guestPipe, type GuestDelivery, type GuestReader } from "./device/guest.ts"
import { isWebStep, journeySchema, packageSchema, stepTitle, type Journey, type Observation } from "./spec.ts"
import type { DeviceGateway } from "./staging-run.ts"
import type { Exploration } from "./explore-agent.ts"
import { firstDevicePort, type StageProof } from "./staging-spec.ts"

const bwrap = "/usr/bin/bwrap"
const env = { PATH: "/usr/bin:/bin", LANG: "C.UTF-8" }
const image = "system-images/android-36.1/google_apis_playstore/x86_64"
const build = "build-tools/35.0.0"
const sharedRig = resolve(import.meta.dirname, "../work/android")
const rig = join(import.meta.dirname, "device")
const scripts = ["boot.sh", "compile.sh", "AndroidManifest.xml"]
  .map((file) => join(sharedRig, file))
  .concat(["Inspect.java", "check.py", "guest.py", "guest-boot.sh", "webview.py", "explore.py"].map((file) => join(rig, file)))
const MiB = 1024 ** 2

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
export type JourneyResult = { observations: Observation[]; error?: string; guest?: GuestDelivery; staging?: StageProof }

function regular(path: string, executable = false) {
  try {
    if (realpathSync(path) !== path || !lstatSync(path).isFile()) return false
    accessSync(path, executable ? constants.X_OK : constants.R_OK)
    return true
  } catch {
    return false
  }
}

function sdkHome() {
  return resolve(process.env.ANDROID_HOME || process.env.ANDROID_SDK_ROOT || join(homedir(), "Android/Sdk"))
}

function javaHome() {
  const versions = [join(homedir(), ".sdkman/candidates/java"), "/usr/lib/jvm"]
  for (const dir of [
    process.env.JAVA_HOME,
    process.env.JAVA_HOME_21_X64,
    ...versions.flatMap((dir) => {
      try {
        return readdirSync(dir)
          .filter((entry) => entry.includes("21"))
          .sort()
          .reverse()
          .map((entry) => join(dir, entry))
      } catch {
        return []
      }
    }),
    "/opt/android-studio/jbr",
  ]) {
    if (!dir || !isAbsolute(dir)) continue
    try {
      const root = realpathSync(dir)
      const release = join(root, "release")
      if (
        root !== "/" &&
        root !== homedir() &&
        regular(release) &&
        lstatSync(release).size <= 65536 &&
        /^JAVA_VERSION="21(?:[.+-][^"]*)?"$/m.test(readFileSync(release, "utf8")) &&
        ["java", "javac", "jar", "keytool"].every((file) => regular(join(root, "bin", file), true))
      )
        return root
    } catch {
      /* Try the next installed JDK. */
    }
  }
}

function namespace(mib: number) {
  const args = [
    "--unshare-all",
    "--die-with-parent",
    "--new-session",
    "--clearenv",
    "--hostname",
    "qa",
    "--proc",
    "/proc",
    "--dev",
    "/dev",
    "--size",
    String(mib * MiB),
    "--tmpfs",
    "/tmp",
    "--dir",
    "/tmp/home",
    "--dir",
    "/run/qa",
  ]
  for (const dir of [
    "/usr",
    "/bin",
    "/sbin",
    "/lib",
    "/lib64",
    "/etc/fonts",
    "/etc/ld.so.cache",
    "/etc/nsswitch.conf",
    "/etc/alternatives",
  ])
    if (existsSync(dir)) args.push("--ro-bind", dir, dir)
  return args
}

// No build checkout, Gradle distribution, user AVD or Flutter SDK required.
function discover() {
  const sdk = sdkHome()
  const java = javaHome()
  const issues: string[] = []
  if (process.platform !== "linux" || process.arch !== "x64")
    issues.push("Use a Linux x86_64 runner. From a Mac, connect over SSH as described in docs/android-remote.md.")
  if (!existsSync("/usr/bin/python3")) issues.push("Install Python 3.")
  if (
    !existsSync(bwrap) ||
    spawnSync(bwrap, [...namespace(16), "--", "/usr/bin/true"], { env, stdio: "ignore", timeout: 3500 })
      .status !== 0
  )
    issues.push("Enable private bubblewrap user, PID and network namespaces.")
  try {
    if (!lstatSync("/dev/kvm").isCharacterDevice()) throw new Error()
    accessSync("/dev/kvm", constants.R_OK | constants.W_OK)
  } catch {
    issues.push("Enable KVM and give this account read and write access to /dev/kvm.")
  }
  if (!java) issues.push("Set JAVA_HOME to a local JDK 21.")
  for (const file of [
    "emulator/emulator",
    "cmdline-tools/latest/bin/avdmanager",
    "platform-tools/adb",
    build + "/aapt2",
    build + "/d8",
    build + "/apksigner",
    "platforms/android-36/android.jar",
    image + "/system.img",
  ])
    if (!regular(join(sdk, file), !/\.(jar|img)$/.test(file)))
      issues.push("The Android SDK needs " + file + ".")
  if (!scripts.every((file) => regular(file))) issues.push("Restore the Android driver files.")
  return { sdk, java, issues }
}

export function doctor() {
  const { issues } = discover()
  return { ok: !issues.length, issues }
}

// Read an immutable private copy for both metadata and installation. Never
// reopen an APK by its supplied name between validating and running it.
export async function snapshotApk(path: string, file: string, signal?: AbortSignal) {
  const message = "Choose one unlinked, regular APK file of at most 160 MiB."
  try {
    const source = resolve(path)
    if (realpathSync(source) !== source) throw new InputError(message)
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

async function metadata(apk: string, sdk: string, signal?: AbortSignal, java = javaHome()) {
  if (!java) throw new InputError("Set JAVA_HOME to a local JDK 21.")
  if (!["aapt2", "apksigner"].every((tool) => regular(join(sdk, build, tool), true)))
    throw new InputError("Set ANDROID_HOME to an Android SDK with build-tools 35.0.0.")
  // Even the signature and manifest readers run without host network, KVM
  // or a writable bind. No host signing identity is exposed to apksigner.
  const args = [
    ...namespace(64),
    "--ro-bind",
    join(sdk, build),
    "/tools",
    "--ro-bind",
    apk,
    "/app.apk",
    "--ro-bind",
    java,
    "/jdk",
    "--setenv",
    "JAVA_HOME",
    "/jdk",
    "--setenv",
    "PATH",
    "/jdk/bin:/usr/bin:/bin",
    "--setenv",
    "HOME",
    "/tmp/home",
    "--",
  ]
  const tool = (...command: string[]) =>
    promisify(execFile)(bwrap, [...args, ...command], {
      cwd: "/",
      env,
      signal,
      timeout: 15_000,
      killSignal: "SIGKILL",
      maxBuffer: MiB,
    })
  let out: string
  try {
    out = (await tool("/tools/aapt2", "dump", "badging", "/app.apk")).stdout
  } catch {
    throw new InputError("Cannot read the APK manifest. Check bubblewrap and use a standalone APK.")
  }
  const info = /^package: name='([^'\r\n]+)' versionCode='(\d*)' versionName='([^'\r\n]*)'/m.exec(out)
  const name = packageSchema.safeParse(info?.[1])
  const activity = /^launchable-activity: name='([A-Za-z_$][\w$]*(?:\.[A-Za-z_$][\w$]*)+)'/m.exec(out)?.[1]
  if (!info || !name.success || !activity || activity.length > 512)
    throw new InputError("Use a standalone Android APK with a valid application ID and launcher activity.")
  try {
    await tool("/tools/apksigner", "verify", "/app.apk")
  } catch {
    throw new InputError(
      "The Android SDK could not verify this APK's signature. Use an intact, signed build.",
    )
  }
  const version = /^[\w .+()-]{1,80}$/.test(info[3]!) ? info[3]! : info[2] || "unspecified"
  return { package: name.data, version, activity }
}

export async function inspectApk(apk: string, signal?: AbortSignal): Promise<ApkInfo> {
  const temp = mkdtempSync(join(tmpdir(), "qa-apk-"))
  try {
    const file = join(temp, "app.apk")
    return { ...(await snapshotApk(apk, file, signal)), ...(await metadata(file, sdkHome(), signal)) }
  } finally {
    rmSync(temp, { recursive: true, force: true })
  }
}

// Reuse the pinned phone's startup and inspector compilation scripts without
// touching its fingerprint. Only this journey gets the generic inspector.
function phone(sdk: string, java: string, temp: string, guest: boolean, gateway?: DeviceGateway) {
  const args = [
    ...namespace(12 * 1024),
    "--dev-bind",
    "/dev/kvm",
    "/dev/kvm",
    "--ro-bind",
    java,
    "/jdk",
    "--ro-bind",
    "/sys/devices/system/cpu",
    "/sys/devices/system/cpu",
    "--ro-bind",
    join(temp, "passwd"),
    "/etc/passwd",
    "--ro-bind",
    join(temp, "app.apk"),
    "/bench/app.apk",
    "--ro-bind",
    join(temp, "plan.json"),
    "/bench/plan.json",
  ]
  for (const path of scripts) args.push("--ro-bind", path, "/bench/inspect/" + basename(path))
  if (gateway) args.push("--ro-bind", gateway.directory, "/bench/stage")
  for (const part of [
    "emulator",
    "cmdline-tools/latest",
    "platform-tools",
    "platforms/android-36",
    build,
    image,
  ])
    args.push("--ro-bind", join(sdk, part), "/android/" + part)
  const vars = {
    PATH: "/android/emulator:/android/platform-tools:/android/cmdline-tools/latest/bin:/jdk/bin:/usr/bin:/bin",
    JAVA_HOME: "/jdk",
    LANG: "C.UTF-8",
    TMPDIR: "/tmp",
    HOME: "/tmp/home",
    USER: "qa",
    LOGNAME: "qa",
    ANDROID_HOME: "/android",
    ANDROID_SDK_ROOT: "/android",
    ANDROID_AVD_HOME: "/tmp/home/.android/avd",
    ANDROID_EMULATOR_HOME: "/tmp/home/.android",
    XDG_RUNTIME_DIR: "/run/qa",
    QT_QPA_PLATFORM: "offscreen",
    QT_LOGGING_RULES: "qt.*=false",
  }
  for (const [k, v] of Object.entries(vars)) args.push("--setenv", k, v)
  return [
    ...args,
    "--chdir",
    "/tmp/home",
    "--",
    "/usr/bin/bash",
    guest ? "/bench/inspect/guest-boot.sh" : "/bench/inspect/boot.sh",
  ]
}

function writeScreen(output: string, index: number, encoded: string) {
  const name = String(index + 1).padStart(2, "0") + ".png"
  const bytes = Buffer.from(encoded, "base64")
  if (bytes.length > 3 * MiB || bytes.readUInt32BE(16) !== 540 || bytes.readUInt32BE(20) !== 1140)
    throw new Error()
  PNG.sync.read(bytes, { checkCRC: true })
  writeFileSync(join(output, name), bytes, { flag: "wx", mode: 0o600 })
  return name
}

// Only the workbench writes host evidence. The bridge sends one bounded
// result at a time, so cancellation can still retain completed observations.
async function execute(
  args: string[],
  { journey, output, signal, progress, readGuestJson, gateway, explore }: JourneyOptions,
): Promise<JourneyResult> {
  const observations: Observation[] = []
  const child = readGuestJson || explore
    ? spawn(bwrap, args, { cwd: "/", env })
    : spawn(bwrap, args, { cwd: "/", env, stdio: ["ignore", "pipe", "pipe"] })
  const guest = readGuestJson && guestPipe(readGuestJson, (line) => child.stdin!.write(line), stop)
  child.stdin?.on("error", () => stop(explore ? "Android exploration stopped." : "Could not send the Android JSON response."))
  let error: string | undefined
  let pending = false,
    done = false
  let line = "",
    log = "",
    bytes = 0
  function stop(reason: string) {
    if (error) return
    error = reason
    guest?.close()
    child.kill("SIGKILL")
  }
  const abort = () => stop("Android journey cancelled.")
  signal?.addEventListener("abort", abort, { once: true })
  if (signal?.aborted) abort()
  const timer = setTimeout(() => stop("The Android journey exceeded ten minutes."), 600_000)

  function event(raw: string) {
    const record = JSON.parse(raw)
    const index = observations.length
    const step = journey.steps[index]
    const finished = !step || (index > 0 && observations.at(-1)?.status !== "pass")
    if (done || raw.length > 4 * MiB) throw new Error()
    if (explore) {
      if (record.done === true && explore.ended && Object.keys(record).length === 1) done = true
      else explore.receive(record, (reply) => child.stdin!.write(reply), stop)
      return
    }
    if ("guest" in record) {
      if (!guest || Object.keys(record).length !== 1 || (!pending && !index)) throw new Error()
      guest.event(record.guest)
      return
    }
    if (record.done === true && !pending && finished) {
      done = true
      return
    }
    if (!step || finished || record.index !== index) throw new Error()
    const title = stepTitle(step)
    if (!pending && record.started === true) {
      pending = true
      progress?.("Step " + (index + 1) + " of " + journey.steps.length + " · " + title)
      return
    }
    const { status, reason, png } = record
    if (
      !pending ||
      !["pass", "fail", "inconclusive"].includes(status) ||
      typeof reason !== "string" ||
      !/^[^\p{Cc}]{1,320}$/u.test(reason) ||
      (gateway && !gateway.screenshots ? !!png : !png && status !== "inconclusive")
    )
      throw new Error()
    const image = png ? writeScreen(output, index, png) : undefined
    observations.push({ index, title, status, reason, image })
    pending = false
  }
  // No adb, emulator or inspector logs are ever published.
  child.stderr.on("data", (chunk: Buffer) => {
    if (log.length + chunk.length > MiB) stop("The virtual phone exceeded the startup log limit.")
    else log += chunk.toString()
  })
  child.stdout.on("data", (chunk: Buffer) => {
    if (error) return
    bytes += chunk.length
    if (bytes > 80 * MiB) return stop("Android evidence exceeded the transfer limit.")
    line += chunk.toString("ascii")
    try {
      let next
      while ((next = line.indexOf("\n")) >= 0 && !error) {
        event(line.slice(0, next))
        line = line.slice(next + 1)
      }
      if (line.length > 4 * MiB) throw new Error()
    } catch {
      stop("Could not verify or store Android step evidence.")
    }
  })
  const code = await new Promise<number | null>((finish) => {
    child.once("error", () => stop("Could not start the isolated Android engine."))
    child.once("close", finish)
  })
  clearTimeout(timer)
  signal?.removeEventListener("abort", abort)
  if (!error && (code !== 0 || !done || line)) {
    if (log.includes("INSTALL_FAILED_NO_MATCHING_ABIS")) error = "Use an APK compatible with x86_64."
    else if (log.includes("INSTALL_FAILED") || log.includes("INSTALL_PARSE_FAILED"))
      error = "Android could not install this APK. Check the signature and use a standalone build."
    else
      error = log.includes("\0qa:started\0")
        ? "The virtual phone stopped before reporting a complete result."
        : "Private phone setup did not finish. Check KVM, the Android SDK and the signed APK."
  }
  const incomplete = guest?.finish()
  const last = observations.at(-1)
  if (last?.status === "inconclusive") error ??= last.reason
  error ??= incomplete ?? explore?.error
  return { observations, ...(error ? { error } : {}), ...(guest ? { guest: guest.proof } : {}) }
}

export async function runJourney(options: JourneyOptions): Promise<JourneyResult> {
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
      realpathSync(output) !== resolve(output) ||
      !lstatSync(output).isDirectory() ||
      readdirSync(output).length
    )
      throw new InputError("Choose a new, empty Android evidence directory.")
    const { sdk, java, issues } = discover()
    if (!java || issues.length) throw new InputError(issues.join(" "))
    progress?.("Checking the Android package and journey")
    temp = mkdtempSync(join(tmpdir(), "qa-phone-"))
    const file = join(temp, "app.apk")
    const copy = await snapshotApk(apk, file, signal)
    if (sha256 !== undefined && sha256 !== copy.sha256)
      throw new InputError("The Android APK changed. Review and register the replacement before testing it.")
    const info = await metadata(file, sdk, signal, java)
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
    writeFileSync(
      join(temp, "passwd"),
      `qa:x:${process.getuid!()}:${process.getgid!()}:Workbench:/tmp/home:/bin/bash\n`,
      { mode: 0o600 },
    )
    progress?.(
      gateway ? "Starting a private Android 36.1 emulator with reviewed staging endpoints" : options.readGuestJson
        ? "Starting a private Android 36.1 emulator with one JSON endpoint"
        : "Starting a fresh offline Android 36.1 emulator",
    )
    signal?.throwIfAborted()
    return await execute(phone(sdk, java, temp, Boolean(options.readGuestJson), gateway), { ...options, journey })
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
    if (temp) rmSync(temp, { recursive: true, force: true })
  }
}
