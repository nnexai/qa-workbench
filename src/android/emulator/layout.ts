import { lstatSync, readFileSync } from "node:fs"
import { join } from "node:path"
import { directPath, regular } from "./files.ts"
import type { EmulatorProfile } from "./profile.ts"
import { buildTools, imagePath, sdkPlatform } from "./types.ts"

export const flutterEmulator = "36.5.11"

// These Linux emulator builds exited on a real Flutter launch even after the
// Java sample passed. Keep the exception narrow and let newer SDKs run normally.
export function needsFlutterEmulator(sdk: string) {
  const file = join(sdk, "emulator/source.properties")
  try {
    if (!regular(file) || lstatSync(file).size > 65536) return false
    return /^Pkg\.Revision=(36\.6\.11|37\.2\.13|37\.3\.10)\r?$/m.test(readFileSync(file, "utf8"))
  } catch {
    return false
  }
}

// Keep executable tools out of the selected workspace. A shared suite or a
// restored workspace must never be able to supply a JDK, SDK or interpreter.
export function privateTools(home: string, profile: EmulatorProfile) {
  const base = join(home, ".qa-workbench-tools")
  const dir = join(base, profile.id)
  const jdk = join(dir, "jdk")
  const sdk = join(dir, "sdk")
  const python = join(dir, "python")
  return {
    base, dir, jdk, sdk, python, tools: join(sdk, commandTools), flutter: join(dir, "flutter-emulator-" + flutterEmulator),
    java: profile.id === "macos-hvf" ? join(jdk, "Contents/Home") : jdk,
    interpreter: join(python, "bin/python3"),
  }
}

export function privateDirectory(path: string) {
  try {
    const info = lstatSync(path)
    return info.isDirectory() && info.uid === process.getuid?.() && !(info.mode & 0o077) && directPath(path)
  } catch {
    return false
  }
}

export const commandTools = "cmdline-tools/latest"

// Share the package list with doctor. In particular the image must always
// match the host architecture, even when the APK is portable.
export function missingSdk(profile: EmulatorProfile, sdk: string) {
  const image = imagePath(profile)
  const required = {
    emulator: ["emulator"], [commandTools]: ["bin/avdmanager"], "platform-tools": ["adb"],
    [buildTools]: ["aapt2", "d8", "apksigner"], [sdkPlatform]: ["android.jar"], [image]: ["system.img"],
  }
  const files: string[] = [], packages: string[] = []
  let tools = false
  for (const [component, names] of Object.entries(required)) {
    const missing = names.filter((file) => !regular(join(sdk, component, file), !/\.(jar|img)$/.test(file)))
    if (!missing.length) continue
    files.push(...missing.map((file) => component + "/" + file))
    if (component === commandTools) tools = true
    else packages.push(component.replaceAll("/", ";"))
  }
  return { files, tools, packages }
}
