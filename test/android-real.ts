// npm run test:android. Builds the bundled samples and runs the opt-in phone
// tests on this host's real emulator. Not a test file, so npm test skips it.
import { spawn, spawnSync, type ChildProcess } from "node:child_process"
import { subscribe } from "node:diagnostics_channel"
import { once } from "node:events"
import { existsSync, readFileSync, rmSync } from "node:fs"
import { join, resolve } from "node:path"

const root = resolve(import.meta.dirname, "..")
const signals = ["SIGHUP", "SIGINT", "SIGTERM"] as const

const samples = { list: ["list"], guest: ["guest"], hybrid: ["hybrid"], "two-sites": ["hybrid", "--two-sites"] }
// Only the tests that need a phone, and how many of them must pass. npm test
// already covers the rest of each file. Update the count when adding one.
const suites: [file: string, sample: keyof typeof samples, variable: string, tests: string, count: number][] = [
  ["android-scroll.test.ts", "list", "QA_TEST_ANDROID_LIST_APK", "^A real list", 4],
  ["android-guest.test.ts", "guest", "QA_TEST_ANDROID_GUEST_APK", "^A debug Android client", 1],
  ["android-backend.test.ts", "guest", "QA_TEST_ANDROID_BRIDGE_APK", "^A real registered Android client", 1],
  ["android-hybrid-kvm.test.ts", "hybrid", "QA_TEST_HYBRID_APK", "^Quiet Hours on a real emulator", 4],
  ["android-hybrid-origins.test.ts", "two-sites", "QA_TEST_TWO_SITES_APK", "on a real emulator$", 1],
]

// Each command leads its own process group, so only this process sees Ctrl+C.
async function run(file: string, args: string[], env: NodeJS.ProcessEnv, signal: AbortSignal) {
  signal.throwIfAborted()
  const child = spawn(file, args, { cwd: root, env, detached: true, stdio: ["ignore", "inherit", "inherit"] })
  const kill = (name: NodeJS.Signals) => {
    if (child.pid) try { process.kill(-child.pid, name) } catch { /* The group already exited. */ }
  }
  let force: NodeJS.Timeout | undefined
  const stop = () => {
    kill("SIGTERM")
    force = setTimeout(kill, 30_000, "SIGKILL").unref()
  }
  signal.addEventListener("abort", stop, { once: true })
  try {
    return (await once(child, "exit"))[0] === 0
  } finally {
    signal.removeEventListener("abort", stop)
    clearTimeout(force)
  }
}

async function main(signal: AbortSignal) {
  // Test processes preload this file. A static import would load the workspace
  // paths there before support.ts can point them at a temporary folder.
  const { chrome } = await import("../src/browser.ts")
  const { privateTemp } = await import("../src/android/emulator/files.ts")
  const { runBackend } = await import("../src/android/emulator/tools.ts")
  const { environment } = await import("../src/android/emulator/types.ts")

  // The same checks as qa android doctor, then what the two-site test needs.
  const { backend, tools } = await runBackend(signal)
  const browser = chrome()
  if (spawnSync("openssl", ["version"], { stdio: "ignore", timeout: 5000 }).status !== 0) throw new Error("Install openssl.")

  const temp = privateTemp("qa-real-")
  try {
    const sdk = { TMPDIR: temp, JAVA_HOME: tools.java, ANDROID_HOME: tools.sdk }
    const apk = (sample: string) => join(temp, sample + ".apk")
    for (const [sample, [folder, ...options]] of Object.entries(samples)) {
      const args = [join(root, "examples/android", folder!, "build.sh"), apk(sample), ...options, ...backend.sampleArgs]
      if (!(await run("/bin/bash", args, { ...environment, ...sdk, HOME: temp }, signal)))
        throw new Error("Could not build the " + sample + " sample.")
    }

    const env: NodeJS.ProcessEnv = { ...process.env, ...sdk, CHROME: browser, NODE_OPTIONS: "--import=" + import.meta.url + "?child" }
    for (const name of Object.keys(env)) if (/^(QA_TEST_|NODE_TEST_CONTEXT$)/.test(name)) delete env[name]
    const failed: string[] = []
    for (const [file, sample, variable, tests, count] of suites) {
      console.log("\n" + file + " on " + backend.profile.host + " with " + backend.profile.accelerator)
      const report = join(temp, file + ".tap")
      // No --test here. On a signal its runner kills the file before it can clean up.
      const ok = await run(process.execPath, [
        "--test-name-pattern=" + tests, "--test-reporter=spec", "--test-reporter-destination=stdout",
        "--test-reporter=tap", "--test-reporter-destination=" + report, join(root, "test", file),
      ], { ...env, [variable]: apk(sample) }, signal)
      // Node also exits with 0 when tests are missing, skipped or marked todo.
      const tap = existsSync(report) ? readFileSync(report, "utf8") : ""
      const complete = ["tests", "pass"].every((name) => new RegExp("^# " + name + " " + count + "$", "m").test(tap))
      if (ok && !complete) console.error("Expected exactly " + count + " passing phone tests in " + file + ".")
      if (!ok || !complete) failed.push(file)
    }
    if (failed.length) throw new Error("Failed: " + failed.join(", "))
  } finally {
    rmSync(temp, { recursive: true, force: true, maxRetries: 5 })
  }
}

if (import.meta.url.endsWith("?child")) {
  // Stop only the phone supervisor. The test then fails as if its phone had
  // crashed, and removes its own files, including those outside TMPDIR.
  let phone: ChildProcess | undefined
  let stopped = false
  subscribe("child_process", (message) => {
    const { process: child } = message as { process: ChildProcess }
    child.once("spawn", () => {
      if (child.spawnargs.some((arg) => arg.endsWith("/emulator.py"))) phone = child
      if (stopped) phone?.kill()
    })
  })
  for (const name of signals) process.on(name, () => {
    stopped = true
    process.env.QA_ANDROID_BACKEND = "cancelled" // Later tests fail before they start a phone.
    process.stdout.on("error", () => { /* The terminal may be gone. */ })
    phone?.kill()
  })
} else {
  const controller = new AbortController(), { signal } = controller
  for (const name of signals) process.on(name, () => controller.abort())
  signal.addEventListener("abort", () => console.error("\nCancelling. Wait for the cleanup to finish."))
  try {
    await main(signal)
    signal.throwIfAborted()
    console.log("\nAll Android phone tests passed.")
  } catch (e) {
    console.error((signal.aborted ? "Cancelled. " : "") + (e instanceof Error ? e.message : e))
    process.exitCode = signal.aborted ? 130 : 1
  }
}
