import { lstatSync, readFileSync, realpathSync } from "node:fs"
import { homedir } from "node:os"
import { isAbsolute, join, resolve } from "node:path"
import { InputError } from "../../model.ts"
import { directories, regular } from "./files.ts"
import { emulatorHost, hostIssue } from "./profile.ts"
import { buildTools, imagePath, sdkPlatform, type EmulatorBackend, type Tools } from "./types.ts"
import { linux } from "./linux.ts"
import { macos } from "./macos.ts"
import { phoneFiles } from "./worker.ts"

const backends = { "linux-kvm": linux, "macos-hvf": macos }

function installedJdk(dir: string | undefined) {
  if (!dir || !isAbsolute(dir)) return
  try {
    const root = realpathSync(dir)
    const release = join(root, "release")
    if (
      root !== "/" && root !== homedir() && regular(release) && lstatSync(release).size <= 65536 &&
      /^JAVA_VERSION="21(?:[.+-][^"]*)?"$/m.test(readFileSync(release, "utf8")) &&
      ["java", "javac", "jar", "keytool"].every((file) => regular(join(root, "bin", file), true))
    ) return root
  } catch {
    // Try the next JDK.
  }
}

export function sdkTools(backend: EmulatorBackend, env = process.env, home = homedir()): Tools {
  const preferred = env[backend.profile.abi === "arm64-v8a" ? "JAVA_HOME_21_ARM64" : "JAVA_HOME_21_X64"]
  const candidates = [
    env.JAVA_HOME, preferred,
    ...directories(join(home, ".sdkman/candidates/java")).filter((entry) => entry.includes("21")),
    ...backend.javaHomes(home),
  ]
  const path = resolve(env.ANDROID_HOME || env.ANDROID_SDK_ROOT || backend.sdkHome(home))
  let sdk = path
  try { sdk = realpathSync(path) } catch { /* Missing SDK components are reported individually. */ }
  for (const candidate of candidates) {
    const java = installedJdk(candidate)
    if (java) return { java, sdk, python: backend.python() }
  }
  return { java: "", sdk, python: backend.python() }
}

// Registration only needs signed package inspection. It can be done without
// a bootable system image, a hypervisor or an existing AVD.
export function toolIssues(backend: EmulatorBackend, tools: Tools, purpose: "inspect" | "run") {
  const issues: string[] = []
  if (!tools.java) issues.push("Set JAVA_HOME to a local JDK 21.")
  if (purpose === "inspect") {
    if (!["aapt2", "apksigner"].every((tool) => regular(join(tools.sdk, buildTools, tool), true)))
      issues.push("Set ANDROID_HOME to an Android SDK with build-tools 35.0.0.")
    return issues
  }
  if (!tools.python) issues.push("Install Python 3.9 or later.")
  for (const file of [
    "emulator/emulator", "cmdline-tools/latest/bin/avdmanager", "platform-tools/adb",
    buildTools + "/aapt2", buildTools + "/d8", buildTools + "/apksigner",
    sdkPlatform + "/android.jar", imagePath(backend.profile) + "/system.img",
  ])
    if (!regular(join(tools.sdk, file), !/\.(jar|img)$/.test(file)))
      issues.push("The Android SDK needs " + file + ".")
  if (!phoneFiles.every((file) => regular(file))) issues.push("Restore the Android driver files.")
  return issues.concat(backend.check(tools))
}

function resolveBackend(purpose: "inspect" | "run") {
  const host = emulatorHost()
  const enabled = host.enabled && host.id !== "unsupported"
  const backend = host.id === "unsupported" ? undefined : backends[host.id]
  if (!enabled || !backend) return { backend, issues: [hostIssue(host)!] }
  const tools = sdkTools(backend)
  return { backend, tools, issues: toolIssues(backend, tools, purpose) }
}

export function requireBackend(purpose: "inspect" | "run") {
  const { backend, tools, issues } = resolveBackend(purpose)
  if (!backend || !tools || issues.length) throw new InputError(issues.join(" "))
  return { backend, tools }
}

export function doctor() {
  const { backend, issues } = resolveBackend("run")
  const emulator = backend && {
    ...backend.profile,
    image: imagePath(backend.profile).replaceAll("/", ";"),
    enabled: emulatorHost().enabled,
  }
  return { ok: !issues.length, emulator, issues }
}
