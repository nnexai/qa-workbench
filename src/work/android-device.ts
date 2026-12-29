import { createHash } from "node:crypto"
import { accessSync, constants, lstatSync, readFileSync, realpathSync } from "node:fs"
import { join } from "node:path"
import { root } from "../local.ts"
import { InputError } from "../model.ts"
import { locateAndroid } from "./android-tools.ts"
import { trackedFile } from "./git.ts"
import type { CheckSpec, Control, Project } from "./types.ts"

const rig = join(root, "src/work/android")
const scripts = ["Inspect.java", "AndroidManifest.xml", "boot.sh", "check.py", "compile.sh"]
const deviceCheck = "notifications"

export const ignoredPause: Control = {
  id: "ignored-pause",
  title: "Ignore Pause sent by an Android notification",
  check: deviceCheck,
  path: "lib/services/notification_action_handler.dart",
  before: "await _db.pauseSession(sessionId);",
  after: "// The command was accepted but did nothing.",
  failure: "test_notification_controls (__main__.Android.test_notification_controls)",
}

// Only a built-in adapter may use the private virtual phone. The client
// cannot supply an APK path, guest script, device serial, or emulator flags.
export const notificationCheck: CheckSpec = {
  id: deviceCheck,
  title: "Pause, resume and stop a timer from Android notifications with the app open",
  keywords: [
    "Android emulator foreground notification timer pause resume stop",
    "Benachrichtigung Pause fortsetzen stoppen",
  ],
  flutter: true,
  command: ["bash", "/bench/examples/projects/timekeeper/android-build.sh"],
  report: "unittest",
  timeout: 600,
  minimum: 1,
  artifacts: ["build.txt", "android.json", "07-last-screen.png"],
}

function driverFingerprint() {
  const hash = createHash("sha256")
  for (const name of scripts) {
    const path = join(rig, name)
    if (!lstatSync(path).isFile()) throw new InputError("The Android driver must contain regular files.")
    hash.update(name).update("\0").update(readFileSync(path)).update("\0")
  }
  return hash.digest("hex")
}

export function androidRegistration(repository: string, commit: string) {
  const pin = trackedFile(repository, commit, "android/gradle/wrapper/gradle-wrapper.properties")
  if (!pin) throw new InputError("The chosen commit has no usable Android Gradle wrapper.")
  return { tools: locateAndroid(pin), driver: driverFingerprint() }
}

export function needsPhone(p: Project, c: CheckSpec) {
  return p.recipe === "timekeeper" && c.id === deviceCheck
}

export function requirePhone(p: Project) {
  if (!p.android || p.recipe !== "timekeeper")
    throw new InputError("Register Timekeeper with --android to use a private virtual phone.")
  if (driverFingerprint() !== p.android.driver)
    throw new InputError("The Android driver changed. Inspect and register the updated profile.")
  const { tools } = p.android
  for (const file of [
    "emulator/emulator",
    "cmdline-tools/latest/bin/avdmanager",
    "platform-tools/adb",
    "build-tools/35.0.0/d8",
    tools.image + "/system.img",
  ]) {
    const name = join(tools.sdk, file)
    try {
      if (!lstatSync(name).isFile() || realpathSync(name) !== name) throw new Error()
      accessSync(name, file.endsWith(".img") ? constants.R_OK : constants.X_OK)
    } catch {
      throw new InputError("The Android check needs a local SDK with " + file + ".")
    }
  }
  try {
    if (!lstatSync("/dev/kvm").isCharacterDevice()) throw new Error()
    accessSync("/dev/kvm", constants.R_OK | constants.W_OK)
  } catch {
    throw new InputError("The private phone needs read and write access to /dev/kvm. No device was started.")
  }
  return tools
}

// The device namespace receives the signed build only. Build commands,
// project files and their /work overlay are absent, even for patch trials.
export function phoneBindings(p: Project, apk: string, passwd: string) {
  const tools = requirePhone(p)
  const info = lstatSync(apk, { throwIfNoEntry: false })
  if (
    !info?.isFile() ||
    realpathSync(apk) !== apk ||
    info.nlink !== 1 ||
    !info.size ||
    info.size > 160 * 1024 ** 2
  )
    throw new InputError("The isolated build did not return one regular debug APK of at most 160 MiB.")
  const args = [
    "--dev-bind",
    "/dev/kvm",
    "/dev/kvm",
    "--dir",
    "/run/qa",
    "--ro-bind",
    tools.java,
    "/jdk",
    "--ro-bind",
    "/sys/devices/system/cpu",
    "/sys/devices/system/cpu",
    "--ro-bind",
    passwd,
    "/etc/passwd",
    "--ro-bind",
    apk,
    "/bench/app.apk",
  ]
  for (const name of scripts) args.push("--ro-bind", join(rig, name), "/bench/inspect/" + name)
  for (const part of [
    "emulator",
    "cmdline-tools/latest",
    "platform-tools",
    "platforms/android-36",
    "build-tools/35.0.0",
    tools.image,
  ])
    args.push("--ro-bind", join(tools.sdk, part), "/android/" + part)
  const env = {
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
  for (const [k, v] of Object.entries(env)) args.push("--setenv", k, v)
  args.push("--chdir", "/tmp/home", "--", "/usr/bin/bash", "/bench/inspect/boot.sh")
  return args
}
