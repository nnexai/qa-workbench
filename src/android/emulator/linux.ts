import { accessSync, constants, existsSync, lstatSync, writeFileSync } from "node:fs"
import { basename, join } from "node:path"
import { directories, regular } from "./files.ts"
import { ask, probeFiles, probeTools, trouble, type ProbeTool } from "./probes.ts"
import { profiles } from "./profile.ts"
import {
  buildTools, environment, imagePath, inspectionArgs, MiB, sdkPlatform, type EmulatorBackend,
} from "./types.ts"
import { phoneEnvironment, phoneFiles, workerArgs } from "./worker.ts"

const bwrap = "/usr/bin/bwrap"

function namespace(mib: number) {
  const args = [
    "--unshare-all",
    "--die-with-parent",
    "--new-session",
    "--clearenv",
    "--hostname",
    "qa",
    "--proc",
    "/proc",
    "--dev",
    "/dev",
    "--size",
    String(mib * MiB),
    "--tmpfs",
    "/tmp",
    "--dir",
    "/tmp/home",
    "--dir",
    "/run/qa",
  ]
  for (const dir of [
    "/usr",
    "/bin",
    "/sbin",
    "/lib",
    "/lib64",
    "/etc/fonts",
    "/etc/ld.so.cache",
    "/etc/nsswitch.conf",
    "/etc/alternatives",
  ])
    if (existsSync(dir)) args.push("--ro-bind", dir, dir)
  return args
}

// Probes and runs see the same paths, so both resolve the same Python.
const phoneVars = {
  ...phoneEnvironment("/android", "/jdk", "/tmp/home", "/tmp", "/run/qa"),
  LANG: "C.UTF-8", QT_QPA_PLATFORM: "offscreen",
}
const setenv = (vars: Record<string, string>) => Object.entries(vars).flatMap(([k, v]) => ["--setenv", k, v])

// Feature probes get a read-only SDK, no network and no home directory. Only
// the emulator can open KVM, which its acceleration check needs.
function probe(sdk: string, tool: ProbeTool, input: string[], python: string) {
  const args = namespace(64)
  if (tool === "emulator") args.push("--dev-bind", "/dev/kvm", "/dev/kvm")
  for (const part of ["emulator", "platform-tools"]) args.push("--ro-bind", join(sdk, part), "/android/" + part)
  args.push(...setenv(phoneVars), "--chdir", "/tmp/home", "--",
    tool === "python" ? python : "/android/" + probeFiles[tool], ...input)
  return { file: bwrap, args, cwd: "/", env: environment }
}

export const linux: EmulatorBackend = {
  profile: profiles["linux-kvm"],
  sampleArgs: [],
  sdkHome: (home) => join(home, "Android/Sdk"),
  javaHomes: () => [...directories("/usr/lib/jvm").filter((dir) => dir.includes("21")), "/opt/android-studio/jbr"],
  pythons: () => existsSync("/usr/bin/python3") ? ["python3"] : [],

  async check(tools, options) {
    const issues: string[] = []
    const jail = existsSync(bwrap) &&
      await ask({ file: bwrap, args: [...namespace(16), "--", "/usr/bin/true"], cwd: "/", env: environment }, options)
    if (jail && (jail.problem === "slow" || jail.problem === "cancelled")) issues.push(trouble("bubblewrap", jail.problem))
    else if (!jail || !jail.ok) issues.push("Enable private bubblewrap user, PID and network namespaces.")
    try {
      if (!lstatSync("/dev/kvm").isCharacterDevice()) throw new Error()
      accessSync("/dev/kvm", constants.R_OK | constants.W_OK)
    } catch {
      issues.push("Enable KVM and give this account read and write access to /dev/kvm.")
    }
    // Without a jail, KVM or both SDK tools, report that and run nothing.
    if (issues.length || !Object.values(probeFiles).every((file) => regular(join(tools.sdk, file), true)))
      return { python: "", issues }
    return probeTools(this.profile, tools, (tool, args, python) => probe(tools.sdk, tool, args, python), options)
  },

  // Even the manifest and signature readers get no network, KVM or writable bind.
  inspect({ sdk, java }, apk, tool) {
    const args = [
      ...namespace(64),
      "--ro-bind", join(sdk, buildTools), "/tools",
      "--ro-bind", apk, "/app.apk",
      "--ro-bind", java, "/jdk",
      "--setenv", "JAVA_HOME", "/jdk",
      "--setenv", "PATH", "/jdk/bin:/usr/bin:/bin",
      "--setenv", "HOME", "/tmp/home",
      "--", "/tools/" + tool, ...inspectionArgs(tool, "/app.apk"),
    ]
    return { file: bwrap, args, cwd: "/", env: environment }
  },

  launch({ sdk, java, python, flutterEmulator }, { directory, stage }) {
    const passwd = join(directory, "passwd")
    writeFileSync(passwd, "qa:x:" + process.getuid!() + ":" + process.getgid!() + ":Workbench:/tmp/home:/bin/bash\n",
      { mode: 0o600, flag: "wx" })
    const args = [
      ...namespace(12 * 1024),
      "--dev-bind", "/dev/kvm", "/dev/kvm",
      "--ro-bind", java, "/jdk",
      "--ro-bind", "/sys/devices/system/cpu", "/sys/devices/system/cpu",
      "--ro-bind", passwd, "/etc/passwd",
      "--ro-bind", join(directory, "app.apk"), "/bench/app.apk",
      "--ro-bind", join(directory, "plan.json"), "/bench/plan.json",
    ]
    for (const file of phoneFiles) args.push("--ro-bind", file, "/bench/inspect/" + basename(file))
    if (stage) args.push("--ro-bind", stage, "/bench/stage")
    if (flutterEmulator) args.push("--ro-bind", flutterEmulator, "/bench/flutter-emulator")
    for (const part of ["emulator", "cmdline-tools/latest", "platform-tools", sdkPlatform, buildTools, imagePath(this.profile)])
      args.push("--ro-bind", join(sdk, part), "/android/" + part)
    args.push(...setenv({ ...phoneVars, QA_PHONE_NAMESPACE: "1" }))
    args.push("--chdir", "/tmp/home", "--", python, ...workerArgs(this.profile, "/bench/inspect",
      "/bench/inspect/AndroidManifest.xml", "/bench", stage && "/bench/stage"))
    return { file: bwrap, args, cwd: "/", env: environment }
  },
}
