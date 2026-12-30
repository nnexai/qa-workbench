import { mkdirSync, realpathSync, rmSync } from "node:fs"
import { dirname, join } from "node:path"
import { directories, privateTemp, regular } from "./files.ts"
import { probeFiles, probeIssues } from "./probes.ts"
import { profiles, type EmulatorProfile } from "./profile.ts"
import { buildTools, inspectionArgs, type EmulatorBackend, type Tools } from "./types.ts"
import { device, manifest, phoneEnvironment, workerArgs } from "./worker.ts"

// The Apple SDK runs directly. Never inherit a developer's Android settings,
// ADB endpoint, proxy, Java flags, signing files or shell startup environment.
function nativeEnvironment({ sdk, java }: Tools, root: string) {
  const home = join(root, "home")
  const temp = join(root, "tmp")
  const runtime = join(root, "run")
  for (const dir of [home, temp, runtime]) mkdirSync(dir, { recursive: true, mode: 0o700 })
  return { ...phoneEnvironment(sdk, java, home, temp, runtime), CFFIXED_USER_HOME: home }
}

function inspectHost(profile: EmulatorProfile, tools: Tools, root: string) {
  const env = nativeEnvironment(tools, root)
  const files = {
    emulator: join(tools.sdk, probeFiles.emulator), adb: join(tools.sdk, probeFiles.adb), python: tools.python,
  }
  const issues = probeIssues(profile, tools, (tool, args) => ({ file: files[tool], args, cwd: root, env }))
  // The SDK shell wrapper splits its toolsdir on whitespace. The supervisor
  // uses the SDK's Java entry point in that case, so check that too.
  const manager = "cmdline-tools/latest/lib/avdmanager-classpath.jar"
  if (/\s/.test(tools.sdk) && !regular(join(tools.sdk, manager)))
    issues.push("The Android SDK needs " + manager + ".")
  return issues
}

export const macos: EmulatorBackend = {
  profile: profiles["macos-hvf"],
  sdkHome: (home) => join(home, "Library/Android/sdk"),
  javaHomes(home) {
    return [
      "/Applications/Android Studio.app/Contents/jbr/Contents/Home",
      join(home, "Applications/Android Studio.app/Contents/jbr/Contents/Home"),
      ...[home, "/"].flatMap((base) =>
        directories(join(base, "Library/Java/JavaVirtualMachines")).map((dir) => join(dir, "Contents/Home"))),
      "/opt/homebrew/opt/openjdk@21/libexec/openjdk.jdk/Contents/Home",
    ]
  },
  python() {
    for (const path of ["/opt/homebrew/bin/python3", "/usr/local/bin/python3", "/usr/bin/python3"]) {
      try {
        const file = realpathSync(path)
        if (regular(file, true)) return file
      } catch {
        // Try the next installation.
      }
    }
    return ""
  },

  check(tools) {
    let root: string | undefined
    try {
      root = privateTemp("qa-doctor-")
      return inspectHost(this.profile, tools, root)
    } catch {
      return ["Cannot check the local Android SDK. Check permissions on the Mac’s temporary directory."]
    } finally {
      if (root) rmSync(root, { force: true, recursive: true })
    }
  },

  inspect(tools, apk, tool) {
    const cwd = dirname(apk)
    return {
      file: join(tools.sdk, buildTools, tool), args: inspectionArgs(tool, apk), cwd, env: nativeEnvironment(tools, cwd),
    }
  },

  launch(tools, { directory, stage }) {
    return {
      file: tools.python, processGroup: true, args: workerArgs(this.profile, device, manifest, directory, stage), cwd: directory,
      env: { ...nativeEnvironment(tools, directory), QA_PHONE_OWNER: String(process.pid) },
    }
  },
}
