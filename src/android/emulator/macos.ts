import { existsSync, mkdirSync, realpathSync, rmSync } from "node:fs"
import { dirname, isAbsolute, join } from "node:path"
import { directories, privateTemp, regular } from "./files.ts"
import { probeFiles, probeTools } from "./probes.ts"
import { profiles, type EmulatorProfile } from "./profile.ts"
import { buildTools, inspectionArgs, type CheckOptions, type EmulatorBackend, type FoundTools, type SdkTools } from "./types.ts"
import { device, manifest, phoneEnvironment, workerArgs } from "./worker.ts"

// The Apple SDK runs directly. Never inherit a developer's Android settings,
// ADB endpoint, proxy, Java flags, signing files or shell startup environment.
function nativeEnvironment({ sdk, java }: SdkTools, root: string) {
  const home = join(root, "home")
  const temp = join(root, "tmp")
  const runtime = join(root, "run")
  for (const dir of [home, temp, runtime]) mkdirSync(dir, { recursive: true, mode: 0o700 })
  return { ...phoneEnvironment(sdk, java, home, temp, runtime), CFFIXED_USER_HOME: home }
}

async function inspectHost(profile: EmulatorProfile, tools: FoundTools, root: string, options?: CheckOptions) {
  const env = nativeEnvironment(tools, root)
  const { python, issues } = await probeTools(profile, tools, (tool, args, python) => ({
    file: tool === "python" ? python : join(tools.sdk, probeFiles[tool]), args, cwd: root, env, processGroup: true,
  }), options)
  // The SDK shell wrapper splits its toolsdir on whitespace. The supervisor
  // uses the SDK's Java entry point in that case, so check that too.
  const manager = "cmdline-tools/latest/lib/avdmanager-classpath.jar"
  if (/\s/.test(tools.sdk) && !regular(join(tools.sdk, manager)))
    issues.push("The Android SDK needs " + manager + ".")
  return { python, issues }
}

export const macos: EmulatorBackend = {
  profile: profiles["macos-hvf"],
  sampleArgs: ["--native"],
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
  pythons(env = process.env) {
    // On a fresh Mac, /usr/bin/python3 may just prompt to install Xcode.
    // The operator can pin a private interpreter without changing PATH.
    const pinned = env.QA_ANDROID_PYTHON
    const candidates = pinned ? [pinned] : ["/opt/homebrew/bin/python3", "/usr/local/bin/python3", "/usr/bin/python3"]
    const files = candidates.flatMap((path) => {
      if (!isAbsolute(path)) return []
      // Invoking Apple's placeholder can open a developer tools installer
      // on the desktop, even for an unattended check. An explicit pin wins.
      if (!pinned && process.platform === "darwin" && path === "/usr/bin/python3" &&
        !existsSync("/Library/Developer/CommandLineTools/usr/bin/python3") &&
        !existsSync("/Applications/Xcode.app/Contents/Developer/usr/bin/python3")) return []
      try {
        const file = realpathSync(path)
        return regular(file, true) ? [file] : []
      } catch {
        return [] // Not installed here.
      }
    })
    return [...new Set(files)]
  },

  async check(tools, options) {
    try {
      const root = privateTemp("qa-doctor-")
      try {
        return await inspectHost(this.profile, tools, root, options)
      } finally {
        // A tool stopped a moment ago may still be closing its files.
        rmSync(root, { force: true, recursive: true, maxRetries: 3 })
      }
    } catch {
      return {
        python: "", issues: ["Cannot check the local Android SDK. Check permissions on the Mac’s temporary directory."],
      }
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
