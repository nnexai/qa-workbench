import { join, resolve } from "node:path"
import type { EmulatorProfile } from "./profile.ts"

export const device = resolve(import.meta.dirname, "../device")
export const manifest = resolve(import.meta.dirname, "../../work/android/AndroidManifest.xml")
export const phoneFiles = [manifest, ...[
  "Inspect.java", "emulator.py", "check.py", "guest.py", "webview.py", "explore.py",
].map((file) => join(device, file))]

// Both adapters run this exact supervisor, AVD profile, inspector and
// evidence stream. Only these trusted paths and the SDK image vary.
export function workerArgs(profile: EmulatorProfile, rig: string, xml: string, input: string, stage?: string) {
  return ["-ISB", join(rig, "emulator.py"), profile.abi, xml, input, stage ?? ""]
}

export function phoneEnvironment(sdk: string, java: string, home: string, temp: string, runtime: string) {
  return {
    PATH: [sdk + "/emulator", sdk + "/platform-tools", sdk + "/cmdline-tools/latest/bin", java + "/bin",
      "/usr/bin", "/bin", "/usr/sbin", "/sbin"].join(":"),
    JAVA_HOME: java,
    JAVA_TOOL_OPTIONS: "-Duser.home=" + home + " -Djava.io.tmpdir=" + temp + " -Djava.awt.headless=true -XX:-UsePerfData",
    LANG: "en_US.UTF-8",
    TMPDIR: temp,
    HOME: home,
    USER: "qa",
    LOGNAME: "qa",
    ANDROID_HOME: sdk,
    ANDROID_SDK_ROOT: sdk,
    ANDROID_TMP: temp,
    ANDROID_AVD_HOME: join(home, ".android/avd"),
    ANDROID_EMULATOR_HOME: join(home, ".android"),
    ANDROID_USER_HOME: join(home, ".android"),
    XDG_RUNTIME_DIR: runtime,
    XDG_CACHE_HOME: join(home, ".cache"),
    QT_LOGGING_RULES: "qt.*=false",
  }
}
