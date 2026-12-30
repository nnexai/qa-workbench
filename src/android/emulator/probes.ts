import { spawnSync } from "node:child_process"
import { join } from "node:path"
import { regular } from "./files.ts"
import type { EmulatorProfile } from "./profile.ts"
import type { Command, Tools } from "./types.ts"

export type ProbeTool = "emulator" | "adb" | "python"
export const probeFiles = { emulator: "emulator/emulator", adb: "platform-tools/adb" }

const hosts = {
  "linux-kvm": {
    accelerated: /accel:\s*0\s+KVM\b/i,
    accelerator: "Use an x86_64 Android Emulator that can open KVM. Check emulator -accel-check.",
    python: "Install Python 3.9 or later as /usr/bin/python3.",
  },
  "macos-hvf": {
    accelerated: /accel:\s*0\s+Hypervisor\.Framework\b/i,
    accelerator: "Use the native Apple Silicon Android Emulator with Hypervisor.framework. Check emulator -accel-check.",
    python: "Install Python 3.9 or later for Apple Silicon.",
  },
}

// Ask installed tools for the features device/emulator.py depends on. These
// calls only print text. They never start an emulator or an ADB server. The
// backend decides how a tool is launched, and on Linux that is always a jail.
export function probeIssues({ id }: EmulatorProfile, tools: Tools, command: (tool: ProbeTool, args: string[]) => Command) {
  const issues: string[] = []
  const host = hosts[id]
  const ask = (tool: ProbeTool, ...input: string[]) => {
    const { file, args, cwd, env } = command(tool, input)
    const result = spawnSync(file, args, {
      cwd, env, encoding: "utf8", timeout: 5000, killSignal: "SIGKILL", maxBuffer: 128 * 1024,
    })
    return result.status === 0 ? result.stdout + result.stderr : ""
  }
  if (regular(join(tools.sdk, probeFiles.emulator), true)) {
    if (!host.accelerated.test(ask("emulator", "-accel-check"))) issues.push(host.accelerator)
    if (!ask("emulator", "-help-net-socket").includes("fd="))
      issues.push("Update the Android Emulator to a version with -net-socket fd support.")
  }
  if (regular(join(tools.sdk, probeFiles.adb), true) && !ask("adb", "help").includes("--one-device"))
    issues.push("Update Android SDK Platform-Tools for a dedicated ADB server.")
  if (tools.python && !ask("python", "-ISB", "-c",
    "import sys; print('ready' if sys.version_info >= (3, 9) else 'old')").includes("ready"))
    issues.push(host.python)
  return issues
}
