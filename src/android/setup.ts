import { spawn } from "node:child_process"
import { lstatSync, mkdirSync, rmSync, rmdirSync } from "node:fs"
import { homedir } from "node:os"
import { dirname, join, resolve } from "node:path"
import { createInterface } from "node:readline"
import { InputError } from "../model.ts"
import { bootstrap, type Component } from "./bootstrap.ts"
import { privateTemp, regular } from "./emulator/files.ts"
import { flutterEmulator, missingSdk, needsFlutterEmulator, privateDirectory, privateTools } from "./emulator/layout.ts"
import { emulatorId, hostIssue } from "./emulator/profile.ts"
import { backends, sdkTools } from "./emulator/tools.ts"
import { environment, type EmulatorBackend } from "./emulator/types.ts"
import { smoke } from "./smoke.ts"

// The only callers are operator commands in the terminal. Changing plans or
// visiting the web app cannot grant a host opt-in, enable uploads or install.
export function operatorBackend(uploads: boolean, env = process.env) {
  const id = emulatorId()
  if (!id) throw new InputError(hostIssue({ id: "unsupported", enabled: false }))
  if (env.QA_ANDROID_BACKEND && env.QA_ANDROID_BACKEND !== id)
    throw new InputError("Remove the conflicting QA_ANDROID_BACKEND setting before continuing.")
  if (uploads && env.QA_WORKBENCH_APK_IMPORT && env.QA_WORKBENCH_APK_IMPORT !== "1")
    throw new InputError("APK uploads are disabled by QA_WORKBENCH_APK_IMPORT. Unset it to use --android.")
  env.QA_ANDROID_BACKEND = id
  if (uploads) env.QA_WORKBENCH_APK_IMPORT = "1"
  return backends[id]
}

const labels = { tools: "Google Android command-line tools", java: "Eclipse Temurin JDK 21", python: "Python for Apple Silicon" }
const terms = "https://developer.android.com/studio/terms"

export async function setupPlan(backend: EmulatorBackend, signal: AbortSignal, env = process.env, home = homedir()) {
  const { profile } = backend
  const local = privateTools(home, profile)
  const tools = sdkTools(backend, env, home)
  const apple = profile.id === "macos-hvf"
  const problems: string[] = []
  const downloads: Exclude<Component, "flutterEmulator">[] = []
  const missing = missingSdk(profile, tools.sdk)
  const checked = await backend.check(tools, { signal })
  signal.throwIfAborted()
  const needPython = apple && !checked.python
  const update = checked.issues.some((s) => s.startsWith("Update "))
  for (const issue of checked.issues) {
    if (issue.startsWith("Update ") || (needPython && /^(Install Python|Python could not start)/.test(issue))) continue
    problems.push(issue)
  }
  if (!apple && !tools.pythons.length) problems.push("Install Python 3.9 or later as /usr/bin/python3.")
  if (needPython && env.QA_ANDROID_PYTHON)
    problems.push("Fix QA_ANDROID_PYTHON or unset it to install a private Python.")
  else if (needPython) downloads.push("python")
  if (!tools.java) downloads.push("java")

  let packages: string[] = []
  if (missing.files.length || update) {
    const pinned = env.ANDROID_HOME || env.ANDROID_SDK_ROOT
    if (pinned && resolve(pinned) !== local.sdk) {
      problems.push("The selected SDK is incomplete. Finish it in Android Studio or unset ANDROID_HOME and ANDROID_SDK_ROOT to use a private SDK.")
    } else {
      const own = missingSdk(profile, local.sdk)
      if (own.tools || !regular(join(local.tools, "bin/android"), true)) downloads.push("tools")
      packages = [...new Set([...own.packages, ...(update ? ["emulator", "platform-tools"] : [])])]
    }
  }
  // A fresh SDK's actual emulator revision is only known after installation.
  const flutter = !apple && !tools.flutterEmulator &&
    (packages.includes("emulator") || needsFlutterEmulator(tools.sdk))
  return {
    host: profile.id, abi: profile.abi, downloads, packages, problems, folder: local.dir,
    ...(flutter ? { flutterEmulator: { version: flutterEmulator, onlyIfNeeded: true } } : {}),
    ...(packages.length || downloads.includes("tools") || flutter ? { terms } : {}),
  }
}

function ensurePrivate(path: string) {
  if (!lstatSync(path, { throwIfNoEntry: false })) mkdirSync(path, { mode: 0o700 })
  if (!privateDirectory(path))
    throw new InputError("Use a private setup directory owned by this account, without links. Check " + path + ".")
}

// CLI tools 24 can download the whole SDK after only printing a URL. Check
// with the operator first. Never write license files or answer for them.
export async function confirmSdkDownload(
  env: NodeJS.ProcessEnv, signal: AbortSignal, progress: (text: string) => void,
  input: NodeJS.ReadableStream & { isTTY?: boolean } = process.stdin,
) {
  signal.throwIfAborted()
  if (env.QA_ANDROID_SDK_TERMS === "accepted") return
  progress("Review the Android SDK terms at " + terms)
  if (!input.isTTY)
    throw new InputError("Run setup in a terminal to confirm the download. For unattended setup, set QA_ANDROID_SDK_TERMS=accepted only if you have accepted the terms.")
  progress("Have you accepted these terms and want to download the SDK now? [y/N]")
  const lines = createInterface({ input, terminal: false, signal })
  try {
    for await (const answer of lines) {
      if (/^y(es)?$/i.test(answer.trim())) return
      break
    }
  } finally {
    lines.close()
  }
  throw new InputError("Download declined. No tools were installed.")
}

// Keep any further SDK prompts on the operator's terminal. Never pipe an answer
// or inherit another Android installation, shell or Java configuration.
async function installPackages(sdk: string, java: string, android: string, packages: string[], signal: AbortSignal) {
  signal.throwIfAborted()
  const scratch = privateTemp("qa-packages-")
  try {
    await new Promise<void>((complete, fail) => {
      const child = spawn(android, ["--no-metrics", "--sdk=" + sdk, "sdk", "install", ...packages], {
        cwd: scratch, stdio: ["inherit", 2, 2], detached: true,
        env: {
          ...environment, HOME: scratch, CFFIXED_USER_HOME: scratch, TMPDIR: scratch,
          ANDROID_HOME: sdk, ANDROID_SDK_ROOT: sdk, ANDROID_USER_HOME: join(scratch, ".android"),
          JAVA_HOME: java, JAVA_TOOL_OPTIONS: "-Duser.home=" + scratch + " -XX:-UsePerfData",
        },
      })
      const stop = () => {
        if (child.pid) try { process.kill(-child.pid, "SIGKILL") } catch { /* Already exited. */ }
      }
      signal.addEventListener("abort", stop, { once: true })
      const timer = setTimeout(stop, 60 * 60_000)
      child.on("error", () => fail(new InputError("Could not start the Android SDK manager.")))
      child.once("close", (status) => {
        clearTimeout(timer)
        signal.removeEventListener("abort", stop)
        if (status === 0) complete()
        else fail(new InputError("Android SDK installation stopped. Check the download, free disk space and license prompts, then retry."))
      })
    })
  } finally {
    rmSync(scratch, { recursive: true, force: true, maxRetries: 3 })
  }
}

const installers = { bootstrap, installPackages, confirmSdkDownload }
export async function installMissing(backend: EmulatorBackend, signal: AbortSignal, progress: (text: string) => void,
  env = process.env, home = homedir(), install = installers) {
  const plan = await setupPlan(backend, signal, env, home)
  if (plan.problems.length) throw new InputError(plan.problems.join(" "))
  if (!plan.downloads.length && !plan.packages.length && !plan.flutterEmulator) return plan
  if (plan.terms) await install.confirmSdkDownload(env, signal, progress)
  signal.throwIfAborted()
  const dirs = privateTools(home, backend.profile)
  ensurePrivate(dirs.base)
  ensurePrivate(dirs.dir)
  const lock = join(dirs.dir, ".installing")
  try {
    mkdirSync(lock, { mode: 0o700 })
  } catch {
    throw new InputError("Another setup may be active. Wait for it to finish. If it was interrupted, remove the empty folder " + lock + ".")
  }
  try {
    const targets = { java: dirs.jdk, python: dirs.python, tools: dirs.tools }
    if (plan.packages.length || plan.downloads.includes("tools")) {
      ensurePrivate(dirs.sdk)
      ensurePrivate(dirname(dirs.tools))
    }
    for (const part of plan.downloads) {
      signal.throwIfAborted()
      progress("Installing " + labels[part])
      await install.bootstrap(plan.host, part, targets[part], signal)
    }
    if (plan.packages.length) {
      const manager = join(dirs.tools, "bin/android")
      if (!regular(manager, true)) throw new InputError("The Android SDK manager is unavailable.")
      const { java } = sdkTools(backend, env, home)
      if (!java) throw new InputError("The private JDK 21 could not be found.")
      progress("Installing Android SDK packages for " + plan.abi + ". Review any license prompts in this terminal.")
      await install.installPackages(dirs.sdk, java, manager, plan.packages, signal)
      signal.throwIfAborted()
      if (missingSdk(backend.profile, dirs.sdk).files.length)
        throw new InputError("The Android SDK is incomplete. Check free disk space and any declined licenses before retrying.")
    }
    if (plan.flutterEmulator) {
      const current = sdkTools(backend, env, home)
      if (!current.flutterEmulator && needsFlutterEmulator(current.sdk)) {
        signal.throwIfAborted()
        progress("Installing a separate Android Emulator " + flutterEmulator + " for Flutter APKs")
        await install.bootstrap(plan.host, "flutterEmulator", dirs.flutter, signal)
      }
    }
    return plan
  } finally {
    rmdirSync(lock)
  }
}

export async function androidSetup(install: boolean) {
  const backend = operatorBackend(false)
  const control = new AbortController()
  const stop = () => control.abort()
  const signals = ["SIGHUP", "SIGINT", "SIGTERM"] as const
  for (const name of signals) process.on(name, stop)
  const log = (text: string) => console.error(text)
  try {
    if (!install) return await setupPlan(backend, control.signal)
    log(backend.profile.isolation)
    await installMissing(backend, control.signal, log)
    log("Verifying the bundled sample on a fresh phone")
    const report = await smoke(control.signal, log)
    if (!report.ok) throw new InputError(report.issues.join(" ") || report.smoke.reason || "The sample did not pass.")
    log("All six sample steps passed.")
    return report
  } catch (e) {
    if (control.signal.aborted) {
      process.exitCode = 130
      return { ok: false, cancelled: true }
    }
    throw e
  } finally {
    for (const name of signals) process.off(name, stop)
  }
}
