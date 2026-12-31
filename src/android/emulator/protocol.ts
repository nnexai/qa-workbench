import { spawn } from "node:child_process"
import { writeFileSync } from "node:fs"
import { join } from "node:path"
import { PNG } from "pngjs"
import { guestPipe } from "../device/guest.ts"
import type { JourneyOptions, JourneyResult } from "../driver.ts"
import { stepTitle, type Observation } from "../spec.ts"
import type { EmulatorProfile } from "./profile.ts"
import { MiB, type Command } from "./types.ts"

function writeScreen(output: string, index: number, encoded: string) {
  const name = String(index + 1).padStart(2, "0") + ".png"
  const bytes = Buffer.from(encoded, "base64")
  if (bytes.length > 3 * MiB || bytes.readUInt32BE(16) !== 540 || bytes.readUInt32BE(20) !== 1140)
    throw new Error()
  PNG.sync.read(bytes, { checkCRC: true })
  writeFileSync(join(output, name), bytes, { flag: "wx", mode: 0o600 })
  return name
}

function setupProblem(log: string, profile: EmulatorProfile) {
  const problems: Record<string, string> = {
    abi: "Use a signed APK compatible with " + profile.abi + ".",
    install: "Android could not install this APK. Check the signature and use a standalone build.",
    settle: "Android did not finish setting up the installed app. Retry the journey on a fresh phone.",
    busy: "Android was still processing the installation after 90 seconds. Try again when the host is less busy.",
    adb: "Could not start a dedicated ADB server. Check Android SDK Platform-Tools.",
    ports: "No free emulator port pair is available. Close an unused emulator and try again.",
    device: "Android did not confirm the expected test emulator. No app was installed.",
    network: "The emulator could not confirm an offline device. Check the Android SDK and image.",
    inspect: "The Android inspector could not be built. Check JDK 21, platform 36 and build-tools 35.0.0.",
    avd: "Could not create a fresh Android 36.1 " + profile.abi + " phone. Check the system image and free disk space.",
    boot: "The Android emulator did not finish starting. Check " + profile.accelerator + " and the Android SDK.",
    bootwait: "Android did not finish booting within three minutes. Check the system image and available memory.",
  }
  const code = /\0qa:problem:([a-z]+)\0/.exec(log)?.[1]
  if (code && Object.hasOwn(problems, code)) return problems[code]!
  return log.includes("\0qa:started\0") ? "The virtual phone stopped before reporting a complete result."
    : "Phone setup did not finish. Check " + profile.accelerator + ", the Android SDK and the signed APK."
}

// Only the workbench writes host evidence. The bridge sends one bounded
// result at a time, so cancellation can still retain completed observations.
export async function executePhone(
  { file, args, cwd, env, processGroup }: Command, profile: EmulatorProfile,
  { journey, output, signal, progress, readGuestJson, gateway, explore }: JourneyOptions,
): Promise<JourneyResult & { coldBootTimeout?: true }> {
  const observations: Observation[] = []
  const options = { cwd, env, detached: processGroup }
  const child = readGuestJson || explore
    ? spawn(file, args, options)
    : spawn(file, args, { ...options, stdio: ["ignore", "pipe", "pipe"] })
  // A crashed supervisor cannot reap its helper processes. A native job
  // owns the entire group, including any descendants holding pipes open.
  function reap() {
    if (processGroup && child.pid) {
      try { process.kill(-child.pid, "SIGKILL") } catch { /* The group already exited. */ }
    }
  }
  child.once("exit", reap)
  const guest = readGuestJson && guestPipe(readGuestJson, (line) => child.stdin!.write(line), stop)
  child.stdin?.on("error", () => stop(explore ? "Android exploration stopped." : "Could not send the Android JSON response."))
  let error: string | undefined
  let pending = false,
    done = false
  let line = "",
    log = "",
    bytes = 0
  function stop(reason: string) {
    if (error) return
    error = reason
    guest?.close()
    // Bubblewrap owns a private PID namespace. A native supervisor instead
    // leads a new process group containing only this test and its children.
    if (child.exitCode === null && child.signalCode === null) {
      reap()
      child.kill("SIGKILL")
    }
  }
  const abort = () => stop("Android journey cancelled.")
  signal?.addEventListener("abort", abort, { once: true })
  if (signal?.aborted) abort()
  const timer = setTimeout(() => stop("The Android journey exceeded ten minutes."), 600_000)

  // These two messages can only occur during setup. They help distinguish
  // a slow installation from a slow boot and never count as observations.
  let setup: "install" | "settle" | undefined = "install"
  function event(raw: string) {
    const record = JSON.parse(raw)
    const index = observations.length
    const step = journey.steps[index]
    const finished = !step || (index > 0 && observations.at(-1)?.status !== "pass")
    if (done || raw.length > 4 * MiB) throw new Error()
    if ("setup" in record) {
      if (!setup || record.setup !== setup || Object.keys(record).length !== 1) throw new Error()
      progress?.(setup === "install" ? "Installing the APK on the virtual phone" : "Waiting for Android to finish setup")
      setup = setup === "install" ? "settle" : undefined
      return
    }
    setup = undefined
    if (explore) {
      if (record.done === true && explore.ended && Object.keys(record).length === 1) done = true
      else explore.receive(record, (reply) => child.stdin!.write(reply), stop)
      return
    }
    if ("guest" in record) {
      if (!guest || Object.keys(record).length !== 1 || (!pending && !index)) throw new Error()
      guest.event(record.guest)
      return
    }
    if (record.done === true && !pending && finished) {
      done = true
      return
    }
    if (!step || finished || record.index !== index) throw new Error()
    const title = stepTitle(step)
    if (!pending && record.started === true) {
      pending = true
      progress?.("Step " + (index + 1) + " of " + journey.steps.length + " · " + title)
      return
    }
    const { status, reason, png } = record
    if (
      !pending ||
      !["pass", "fail", "inconclusive"].includes(status) ||
      typeof reason !== "string" ||
      !/^[^\p{Cc}]{1,320}$/u.test(reason) ||
      (gateway && !gateway.screenshots ? !!png : !png && status !== "inconclusive")
    )
      throw new Error()
    const image = png ? writeScreen(output, index, png) : undefined
    observations.push({ index, title, status, reason, image })
    pending = false
  }
  // No adb, emulator or inspector logs are ever published.
  child.stderr.on("data", (chunk: Buffer) => {
    if (log.length + chunk.length > MiB) stop("The virtual phone exceeded the startup log limit.")
    else log += chunk.toString()
  })
  child.stdout.on("data", (chunk: Buffer) => {
    if (error) return
    bytes += chunk.length
    if (bytes > 80 * MiB) return stop("Android evidence exceeded the transfer limit.")
    line += chunk.toString("ascii")
    try {
      let next
      while ((next = line.indexOf("\n")) >= 0 && !error) {
        event(line.slice(0, next))
        line = line.slice(next + 1)
      }
      if (line.length > 4 * MiB) throw new Error()
    } catch {
      stop("Could not verify or store Android step evidence.")
    }
  })
  const code = await new Promise<number | null>((finish) => {
    child.once("error", () => stop("Could not start the Android emulator."))
    child.once("close", finish)
  })
  clearTimeout(timer)
  signal?.removeEventListener("abort", abort)
  // Only a dedicated supervisor exit before its very first protocol byte
  // can be retried. The same timeout during a journey reboot is final.
  const coldBootTimeout = !error && !bytes && code === 1 && log === "\0qa:problem:bootwait\0"
  if (!error && (code !== 0 || !done || line)) {
    error = setupProblem(log, profile)
  }
  const incomplete = guest?.finish()
  const last = observations.at(-1)
  if (last?.status === "inconclusive") error ??= last.reason
  error ??= incomplete ?? explore?.error
  return {
    observations, ...(error ? { error } : {}), ...(guest ? { guest: guest.proof } : {}),
    ...(coldBootTimeout && { coldBootTimeout: true }),
  }
}
