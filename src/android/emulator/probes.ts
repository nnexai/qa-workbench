import { spawn } from "node:child_process"
import { join } from "node:path"
import { regular } from "./files.ts"
import type { EmulatorProfile } from "./profile.ts"
import type { CheckOptions, Command, FoundTools, Readiness } from "./types.ts"

export type ProbeTool = "emulator" | "adb" | "python"
export const probeFiles = { emulator: "emulator/emulator", adb: "platform-tools/adb" }
// macOS scans a newly installed tool before its first start, and a cold disk
// is slow too. Nothing waits for this limit when the tools are healthy.
const patience = 20_000
const maxAnswer = 128 * 1024

type Problem = "slow" | "start" | "cancelled"
type Answer = { ok: boolean; text: string; problem?: Problem }

/** Run one short question without blocking. Its output never leaves the host layer. */
export function ask(
  { file, args, cwd, env, processGroup }: Command, { signal, limit = patience }: CheckOptions = {},
): Promise<Answer> {
  const start = () => spawn(file, args, { cwd, env, detached: processGroup, stdio: ["ignore", "pipe", "pipe"] })
  return new Promise((settle) => {
    if (signal?.aborted) return settle({ ok: false, text: "", problem: "cancelled" })
    let child: ReturnType<typeof start>
    try {
      child = start()
    } catch {
      // Node throws for some start failures, such as a wrong CPU type.
      return settle({ ok: false, text: "", problem: "start" })
    }
    let [out, err] = ["", ""]
    // Bubblewrap takes its private PID namespace along. A native tool leads
    // its own process group, because the emulator asks a helper process.
    const kill = () => {
      try {
        if (processGroup && child.pid) process.kill(-child.pid, "SIGKILL")
        else child.kill("SIGKILL")
      } catch { /* It already exited. */ }
    }
    const finish = (answer: Answer) => {
      clearTimeout(timer)
      signal?.removeEventListener("abort", cancel)
      settle(answer)
    }
    const stop = (problem?: Problem) => {
      kill()
      child.stdout.destroy()
      child.stderr.destroy()
      finish({ ok: false, text: "", problem })
    }
    const cancel = () => stop("cancelled")
    const timer = setTimeout(stop, limit, "slow")
    signal?.addEventListener("abort", cancel, { once: true })
    const check = () => { if (out.length + err.length > maxAnswer) stop() }
    child.stdout.setEncoding("utf8").on("data", (chunk) => { out += chunk; check() })
    child.stderr.setEncoding("utf8").on("data", (chunk) => { err += chunk; check() })
    child.once("error", () => finish({ ok: false, text: "", problem: "start" }))
    if (processGroup) child.once("exit", kill)
    child.once("close", (code) => {
      if (code === 0) return finish({ ok: true, text: out + err })
      // A signal, a shell's 126 and above, or a jail that could not execute
      // the tool. Any other exit is the tool's own answer.
      const crashed = code === null || code >= 126 || /^bwrap: /m.test(err)
      finish({ ok: false, text: "", ...(crashed && { problem: "start" }) })
    })
  })
}

const names = {
  bubblewrap: ["Bubblewrap", "bwrap --version"],
  emulator: ["The Android Emulator", "emulator -accel-check"],
  adb: ["ADB from Android SDK Platform-Tools", "adb help"],
  python: ["Python", "python3 --version"],
} as const
export function trouble(tool: keyof typeof names, problem: Problem) {
  const [name, command] = names[tool]
  if (problem === "cancelled") return "The Android setup check was cancelled."
  return problem === "slow"
    ? name + " took too long to answer. Its first start can be slow, so try again. If this repeats, run " + command + " in a terminal."
    : name + " could not start. Run " + command + " in a terminal, or reinstall it for this computer."
}

export const macPythonHelp = "Install Python 3.9 or later for Apple Silicon. To use a private installation, set QA_ANDROID_PYTHON to the absolute path of its python3 executable."

const hosts = {
  "linux-kvm": {
    accelerated: /accel:\s*0\s+KVM\b/i,
    accelerator: "Use an x86_64 Android Emulator that can open KVM. Check emulator -accel-check.",
    python: "Install Python 3.9 or later as /usr/bin/python3.",
  },
  "macos-hvf": {
    accelerated: /accel:\s*0\s+Hypervisor\.Framework\b/i,
    accelerator: "Use the native Apple Silicon Android Emulator with Hypervisor.framework. Check emulator -accel-check.",
    python: macPythonHelp,
  },
}

// Ask installed tools for the features device/emulator.py depends on. These
// calls only print text. They never start an emulator or an ADB server. The
// backend decides how a tool is launched, and on Linux that is always a jail.
export async function probeTools(
  { id }: EmulatorProfile, { sdk, pythons }: FoundTools,
  command: (tool: ProbeTool, args: string[], python: string) => Command, options?: CheckOptions,
): Promise<Readiness> {
  const host = hosts[id]
  const query = (tool: ProbeTool, args: string[], python = "") => ask(command(tool, args, python), options)

  async function emulator() {
    if (!regular(join(sdk, probeFiles.emulator), true)) return []
    const issues: string[] = []
    for (const [flag, feature, missing] of [
      ["-accel-check", host.accelerated, host.accelerator],
      ["-help-net-socket", /fd=/, "Update the Android Emulator to a version with -net-socket fd support."],
    ] as const) {
      const { text, problem } = await query("emulator", [flag])
      // Do not wait again for an emulator that cannot answer.
      if (problem) return [...issues, trouble("emulator", problem)]
      if (!feature.test(text)) issues.push(missing)
    }
    return issues
  }
  async function adb() {
    if (!regular(join(sdk, probeFiles.adb), true)) return []
    const { text, problem } = await query("adb", ["help"])
    if (problem) return [trouble("adb", problem)]
    return text.includes("--one-device") ? [] : ["Update Android SDK Platform-Tools for a dedicated ADB server."]
  }
  // The first installation can be an old one. Try the others in order, and
  // run the phone with exactly the Python that answered.
  async function python(): Promise<Readiness> {
    const problems: (Problem | undefined)[] = []
    for (const candidate of pythons) {
      const { text, problem } = await query("python", ["-ISB", "-c",
        "import sys; print('ready' if sys.version_info >= (3, 9) else 'old')"], candidate)
      if (text.includes("ready")) return { python: candidate, issues: [] }
      problems.push(problem)
    }
    if (!problems.length) return { python: "", issues: [] }
    // A slow one may be fine next time, so do not ask for an installation.
    const problem = problems.find((p) => p === "slow" || p === "cancelled") ?? problems[0]
    return { python: "", issues: [problem ? trouble("python", problem) : host.python] }
  }
  const [first, second, third] = await Promise.all([emulator(), adb(), python()])
  return { python: third.python, issues: [...new Set([...first, ...second, ...third.issues])] }
}
