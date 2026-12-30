import { spawn } from "node:child_process"
import { mkdirSync, readdirSync, readFileSync, rmSync } from "node:fs"
import { join, resolve } from "node:path"
import { isDeepStrictEqual as equal } from "node:util"
import { PNG } from "pngjs"
import { InputError } from "../model.ts"
import { doctor, runJourney, type JourneyResult } from "./driver.ts"
import { privateTemp, regular } from "./emulator/files.ts"
import { runBackend } from "./emulator/tools.ts"
import { environment } from "./emulator/types.ts"
import { journeySchema, stepTitle } from "./spec.ts"

const script = resolve(import.meta.dirname, "../../examples/android/list/build.sh")

// The tap changes the second line. Only a fresh start of the app resets it, so
// the last two checks cannot pass on a screen left over from before the reboot.
export const smokeJourney = journeySchema.parse({
  title: "Check local emulator support",
  package: "org.qa.list",
  steps: [
    { action: "visible", label: "Parcels", timeoutMs: 30_000 },
    { action: "tap", label: "Parcel 02" },
    { action: "visible", label: "Opened Parcel 02" },
    { action: "relaunch" },
    { action: "visible", label: "Nothing opened", timeoutMs: 30_000 },
    { action: "visible", label: "Parcels" },
  ],
})

type Status = "pass" | "fail" | "inconclusive" | "cancelled" | "not-run"
type Outcome = { status: Status; reason?: string; steps?: { title: string; status: string }[] }
const cancelled: Outcome = { status: "cancelled", reason: "Android smoke check cancelled." }
const exits: Record<Status, number> = { pass: 0, fail: 1, inconclusive: 2, "not-run": 2, cancelled: 130 }

// Build tools can print host paths, so none of their output is kept. The build
// removes its own work folder when it exits. Ask first, then stop the group.
async function finishes(file: string, args: string[], cwd: string, env: NodeJS.ProcessEnv, signal: AbortSignal) {
  const child = spawn(file, args, { cwd, env, stdio: "ignore", detached: true })
  const kill = (name: NodeJS.Signals) => {
    if (child.pid) try { process.kill(-child.pid, name) } catch { /* The group already exited. */ }
  }
  let force: NodeJS.Timeout | undefined
  const stop = () => {
    if (force) return
    kill("SIGTERM")
    force = setTimeout(kill, 3000, "SIGKILL")
  }
  const limit = setTimeout(stop, 180_000)
  signal.addEventListener("abort", stop, { once: true })
  if (signal.aborted) stop()
  const ok = await new Promise<boolean>((done) => {
    child.once("error", () => done(false))
    child.once("exit", (code) => done(code === 0))
  })
  kill("SIGKILL")
  clearTimeout(limit)
  clearTimeout(force)
  signal.removeEventListener("abort", stop)
  return ok && !force
}

// The only APK this command can run is the bundled sample. Its build sees the
// tools that doctor checked and an empty home, never the caller's environment.
async function buildSample(temp: string, signal: AbortSignal) {
  const { backend, tools } = await runBackend(signal)
  const [home, scratch, apk] = [join(temp, "home"), join(temp, "tmp"), join(temp, "list.apk")]
  for (const dir of [home, scratch]) mkdirSync(dir, { mode: 0o700 })
  const args = [script, apk, ...backend.sampleArgs]
  const env = { ...environment, HOME: home, TMPDIR: scratch, JAVA_HOME: tools.java, ANDROID_HOME: tools.sdk }
  if (!regular(script) || !(await finishes("/bin/bash", args, temp, env, signal)) || !regular(apk)) {
    const retry = ["bash examples/android/list/build.sh sample.apk", ...backend.sampleArgs].join(" ")
    throw new InputError("Could not build the bundled sample. Set JAVA_HOME to JDK 21 and run " + retry + " from the checkout for details.")
  }
  return apk
}

function drawn(file: string) {
  const { width, height, data } = PNG.sync.read(readFileSync(file))
  const first = data.subarray(0, 4)
  for (let i = 4; i < data.length; i += 4)
    if (data.compare(first, 0, 4, i, i + 4)) return width === 540 && height === 1140
  return false
}

export function judge({ observations, error }: JourneyResult, output: string): Outcome {
  const planned = smokeJourney.steps
  const steps = planned.map((step, i) => ({ title: stepTitle(step), status: observations[i]?.status ?? "not-run" }))
  const result = (status: Status, reason?: string): Outcome => ({ status, ...(reason && { reason }), steps })
  const unproven = result("inconclusive", "The phone did not return complete evidence for every step.")
  if (observations.length > planned.length || observations.some((o, i) => o.index !== i || o.title !== steps[i]!.title))
    return unproven
  if (error) return result("inconclusive", error)
  const bad = observations.find((o) => o.status !== "pass")
  if (bad) return result(bad.status, "Step " + (bad.index + 1) + ": " + bad.reason)
  const files = planned.map((_, i) => String(i + 1).padStart(2, "0") + ".png")
  if (!equal(observations.map((o) => o.image), files) || !equal(readdirSync(output).sort(), files)) return unproven
  // A step that saw a label must also have a picture of it. The image after a
  // reboot may still show an empty launch window.
  if (planned.some((step, i) => step.action === "visible" && !drawn(join(output, files[i]!))))
    return result("inconclusive", "The phone returned a blank screenshot. Check the emulator's graphics support.")
  return result("pass")
}

const local = { doctor, build: buildSample, run: runJourney }

export async function smoke(signal: AbortSignal, progress?: (message: string) => void, host: typeof local = local) {
  const started = Date.now()
  const setup = await host.doctor(signal)
  const report = (outcome: Outcome) => ({
    ...setup, ok: outcome.status === "pass",
    smoke: { ...outcome, seconds: Math.round((Date.now() - started) / 1000) },
  })
  if (!setup.ok) return report(signal.aborted ? cancelled
    : { status: "not-run", reason: "Fix the listed issues first. Nothing was built or started." })
  let temp: string | undefined
  let outcome: Outcome
  try {
    signal.throwIfAborted()
    temp = privateTemp("qa-smoke-")
    const output = join(temp, "evidence")
    mkdirSync(output, { mode: 0o700 })
    progress?.("Building the bundled sample")
    const apk = await host.build(temp, signal)
    signal.throwIfAborted()
    outcome = judge(await host.run({ apk, journey: smokeJourney, output, signal, progress }), output)
  } catch (e) {
    outcome = { status: "inconclusive",
      reason: e instanceof InputError ? e.message : "Could not prepare or read the private smoke files. Check free disk space." }
  }
  if (signal.aborted) outcome = { ...cancelled, steps: outcome.steps }
  try {
    if (temp) rmSync(temp, { recursive: true, force: true, maxRetries: 5 })
  } catch {
    const reason = "Could not remove the private smoke files. Delete qa-smoke-* from the temporary folder."
    outcome = { ...outcome, status: outcome.status === "pass" ? "inconclusive" : outcome.status,
      reason: [outcome.reason, reason].filter(Boolean).join(" ") }
  }
  return report(outcome)
}

// Native probes lead their own process groups. Forward cancellation even
// when we're only checking setup, so a stalled SDK helper cannot linger.
export async function doctorCommand(sample: boolean, progress?: (message: string) => void) {
  const controller = new AbortController()
  const stop = () => controller.abort()
  const signals = ["SIGHUP", "SIGINT", "SIGTERM"] as const
  for (const name of signals) process.on(name, stop)
  try {
    if (!sample) {
      const result = await doctor(controller.signal)
      if (controller.signal.aborted) process.exitCode = 130
      else if (!result.ok) process.exitCode = 2
      return result
    }
    const result = await smoke(controller.signal, progress)
    process.exitCode = exits[result.smoke.status]
    return result
  } finally {
    for (const name of signals) process.off(name, stop)
  }
}
