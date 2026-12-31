import { existsSync, lstatSync, readFileSync, realpathSync } from "node:fs"
import { homedir } from "node:os"
import { dirname, isAbsolute, join, resolve } from "node:path"
import { InputError } from "../../model.ts"
import { directories, regular } from "./files.ts"
import { missingSdk, needsFlutterEmulator, privateDirectory, privateTools } from "./layout.ts"
import { emulatorHost, hostIssue } from "./profile.ts"
import {
  buildTools, imagePath, type CheckOptions, type EmulatorBackend, type FoundTools, type Readiness, type SdkTools, type Tools,
} from "./types.ts"
import { linux } from "./linux.ts"
import { macos } from "./macos.ts"
import { phoneFiles } from "./worker.ts"
import { macPythonHelp } from "./probes.ts"

export const backends = { "linux-kvm": linux, "macos-hvf": macos }

function installedJdk(dir: string | undefined, apple: boolean) {
  if (!dir || !isAbsolute(dir)) return
  try {
    // Zulu for macOS, also from SDKMAN, and Homebrew link bin and release into
    // a nested Contents/Home. Follow java to the installation it belongs to.
    const root = dirname(dirname(realpathSync(join(dir, "bin/java"))))
    const release = join(root, "release")
    if (root === "/" || root === homedir() || !regular(release) || lstatSync(release).size > 65536) return
    const metadata = readFileSync(release, "utf8")
    if (!/^JAVA_VERSION="21(?:[.+-][^"]*)?"$/m.test(metadata)) return
    // Older SDKMAN or JAVA_HOME settings can point at an Intel JDK on
    // Apple Silicon. Keep looking for a JDK that works without Rosetta.
    const arch = /^OS_ARCH="([^"]+)"$/m.exec(metadata)?.[1]
    if (apple && arch && !/^(?:aarch64|arm64)$/i.test(arch)) return
    if (["java", "javac", "jar", "keytool"].every((file) => regular(join(root, "bin", file), true))) return root
  } catch {
    // Try the next JDK.
  }
}

export function sdkTools(backend: EmulatorBackend, env = process.env, home = homedir()): FoundTools {
  const apple = backend.profile.id === "macos-hvf"
  const local = privateTools(home, backend.profile)
  const managed = privateDirectory(local.base) && privateDirectory(local.dir)
  const preferred = env[apple ? "JAVA_HOME_21_ARM64" : "JAVA_HOME_21_X64"]
  const candidates = [
    env.JAVA_HOME, preferred, ...(managed ? [local.java] : []),
    ...directories(join(home, ".sdkman/candidates/java")).filter((entry) => entry.includes("21")),
    ...backend.javaHomes(home),
  ]
  const path = resolve(env.ANDROID_HOME || env.ANDROID_SDK_ROOT ||
    (managed && privateDirectory(local.sdk) && !missingSdk(backend.profile, local.sdk).files.length
      ? local.sdk : backend.sdkHome(home)))
  let sdk = path
  try { sdk = realpathSync(path) } catch { /* Missing SDK components are reported individually. */ }
  const pythons = backend.pythons(apple && managed && !env.QA_ANDROID_PYTHON && existsSync(local.interpreter)
    ? { QA_ANDROID_PYTHON: local.interpreter } : env)
  const engine = join(local.flutter, "emulator")
  const runtime = !apple && managed && needsFlutterEmulator(sdk) && privateDirectory(local.flutter) &&
    regular(join(engine, "emulator"), true) && regular(join(engine, "qemu/linux-x86_64/qemu-system-x86_64-headless"), true)
    ? { flutterEmulator: engine } : {}
  for (const candidate of candidates) {
    const java = installedJdk(candidate, apple)
    if (java) return { java, sdk, pythons, ...runtime }
  }
  return { java: "", sdk, pythons, ...runtime }
}

const needJava = (backend: EmulatorBackend) => backend.profile.id === "macos-hvf"
  ? "Set JAVA_HOME to a native Apple Silicon JDK 21."
  : "Set JAVA_HOME to a local JDK 21."

// A Play image may translate other ABIs. Only rule out an APK if the SDK
// supplies both lists. Otherwise leave the decision to Android at install.
export function nativeLibraryIssue({ profile }: EmulatorBackend, { sdk }: SdkTools, manifest: string) {
  const declared = /^native-code:[ \t]+((?:'[-\w]+'[ \t]*)+)$/m.exec(manifest)?.[1]
  if (!declared || declared.includes("'" + profile.abi + "'")) return
  const file = join(sdk, imagePath(profile), "build.prop")
  try {
    if (!regular(file) || lstatSync(file).size > 256 * 1024) return
    const abis = /^ro\.system\.product\.cpu\.abilist=([-\w,]+)$/m.exec(readFileSync(file, "utf8"))?.[1]?.split(",")
    if (!abis?.includes(profile.abi) || abis.some((abi) => declared.includes("'" + abi + "'"))) return
    return "This APK’s native libraries do not match the Android image. Use a universal APK or a build with " + profile.abi + "."
  } catch {
    // APK registration works even without a complete system image.
  }
}

// Registration only needs signed package inspection. It can be done without
// a bootable system image, a hypervisor or an existing AVD, and runs no probe.
export function inspectIssues(backend: EmulatorBackend, { sdk, java }: SdkTools) {
  const issues: string[] = []
  if (!java) issues.push(needJava(backend))
  if (!["aapt2", "apksigner"].every((tool) => regular(join(sdk, buildTools, tool), true)))
    issues.push("Set ANDROID_HOME to an Android SDK with build-tools 35.0.0.")
  return issues
}

/** Every reason a phone cannot start here, and the Python that a start would use. */
export async function runReadiness(backend: EmulatorBackend, tools: FoundTools, options?: CheckOptions): Promise<Readiness> {
  const issues: string[] = []
  if (!tools.java) issues.push(needJava(backend))
  if (!tools.pythons.length) issues.push(backend.profile.id === "macos-hvf" ? macPythonHelp : "Install Python 3.9 or later.")
  for (const file of missingSdk(backend.profile, tools.sdk).files) issues.push("The Android SDK needs " + file + ".")
  if (!phoneFiles.every((file) => regular(file))) issues.push("Restore the Android driver files.")
  const checked = await backend.check(tools, options)
  return { python: checked.python, issues: issues.concat(checked.issues) }
}

function selectedBackend() {
  const host = emulatorHost()
  const backend = host.id === "unsupported" ? undefined : backends[host.id]
  return { backend, enabled: host.enabled, issue: hostIssue(host) }
}

/** The tools that read an APK. Synchronous, because it starts nothing. */
export function inspectBackend() {
  const { backend, issue } = selectedBackend()
  if (!backend || issue) throw new InputError(issue!)
  const tools = sdkTools(backend)
  const issues = inspectIssues(backend, tools)
  if (issues.length) throw new InputError(issues.join(" "))
  return { backend, tools }
}

/** A fresh readiness check for one start. It never reuses the check of a preview. */
export async function runBackend(signal?: AbortSignal) {
  const { backend, issue } = selectedBackend()
  if (!backend || issue) throw new InputError(issue!)
  const found = sdkTools(backend)
  const { python, issues } = await runReadiness(backend, found, { signal })
  if (issues.length) throw new InputError(issues.join(" "))
  const tools: Tools = { sdk: found.sdk, java: found.java, python, flutterEmulator: found.flutterEmulator }
  return { backend, tools }
}

export async function doctor(signal?: AbortSignal) {
  const { backend, enabled, issue } = selectedBackend()
  const issues = !backend || issue ? [issue!] : (await runReadiness(backend, sdkTools(backend), { signal })).issues
  const emulator = backend && {
    ...backend.profile,
    image: imagePath(backend.profile).replaceAll("/", ";"),
    enabled,
  }
  return { ok: !issues.length, emulator, issues }
}
