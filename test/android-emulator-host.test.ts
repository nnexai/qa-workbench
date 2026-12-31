import { temp } from "./support.ts"
import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, renameSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs"
import { dirname, join } from "node:path"
import { test } from "node:test"
import { setTimeout as delay } from "node:timers/promises"
import { pathToFileURL } from "node:url"
import { linux } from "../src/android/emulator/linux.ts"
import { macos } from "../src/android/emulator/macos.ts"
import { emulatorHost, hostIssue, platformEmulator } from "../src/android/emulator/profile.ts"
import { inspectIssues, nativeLibraryIssue, runReadiness, sdkTools } from "../src/android/emulator/tools.ts"
import type { CheckOptions, EmulatorBackend } from "../src/android/emulator/types.ts"
import { root } from "../src/local.ts"

// The Android settings of whoever runs these tests must not reach them.
for (const name of Object.keys(process.env)) if (/^(ANDROID_|JAVA_|QA_ANDROID_)/.test(name)) delete process.env[name]

const base = realpathSync(temp)
const image = "system-images/android-36.1/google_apis_playstore/arm64-v8a/system.img"
const accel = "accel:\n0\nHypervisor.Framework OS X Version 15.5\naccel"
const socket = "  -net-socket <fd=N>  use an open socket"
const adbHelp = " --one-device SERIAL|USB  only allowed with 'start-server'"
const studio = "Applications/Android Studio.app/Contents/jbr/Contents/Home"

function tool(path: string, body: string) {
  mkdirSync(dirname(path), { recursive: true })
  writeFileSync(path, "#!/bin/sh\n" + body + "\n", { mode: 0o755 })
}
const runIssues = async (backend: EmulatorBackend, { sdk, java, python }: { sdk: string; java: string; python: string }, options?: CheckOptions) =>
  (await runReadiness(backend, { sdk, java, pythons: python ? [python] : [] }, options)).issues
const says = (text: string) => "cat <<'END'\n" + text + "\nEND"
function jdk(path: string, version = "21.0.7") {
  for (const name of ["java", "javac", "jar", "keytool"]) tool(join(path, "bin", name), "exit 99")
  writeFileSync(join(path, "release"), 'IMPLEMENTOR="Fixture"\nJAVA_VERSION="' + version + '"\n')
  return path
}
// aapt2 prints the fixture APK, which is its own manifest. Anything the host
// layer should not ask of a tool exits 99, so no emulator can be started.
const inspectors = (sdk: string) => {
  tool(join(sdk, "build-tools/35.0.0/aapt2"), 'test "$1 $2 $#" = "dump badging 3" || exit 99\ncat "$3"')
  tool(join(sdk, "build-tools/35.0.0/apksigner"), 'test "$1 $#" = "verify 2" || exit 99\ngrep -q "^signed$" "$2"')
}
const emulator = (acceleration: string, help = says(socket)) =>
  'case "$*" in\n-accel-check)\n' + acceleration + "\n;;\n-help-net-socket)\n" + help + "\n;;\n*) exit 99;;\nesac"
function completeSdk(sdk: string) {
  inspectors(sdk)
  tool(join(sdk, "emulator/emulator"), emulator(says(accel)))
  tool(join(sdk, "platform-tools/adb"), 'test "$*" = help || exit 99\n' + says(adbHelp))
  for (const file of ["cmdline-tools/latest/bin/avdmanager", "cmdline-tools/latest/lib/avdmanager-classpath.jar",
    "build-tools/35.0.0/d8", "platforms/android-36/android.jar", image])
    tool(join(sdk, file), "exit 99")
  return sdk
}

// A Mac account whose name, SDK and Android Studio all have spaces in the path.
function mac({ complete = true } = {}) {
  const home = join(mkdtempSync(join(base, "mac-")), "Test User")
  const sdk = join(home, "Library/Android/sdk")
  if (complete) completeSdk(sdk)
  else inspectors(sdk)
  const python = join(home, "Python 3/python3")
  tool(python, 'test "$1 $2" = "-ISB -c" || exit 99\necho ready')
  return { home, sdk, python, java: jdk(join(home, studio)) }
}
type Mac = ReturnType<typeof mac>
type Started = { file: string; args: string[]; cwd: string; env: Record<string, string> }

function qa(args: string[], { home, python }: Mac, extra: NodeJS.ProcessEnv = {}, host = "darwin/arm64") {
  const trace = join(mkdtempSync(join(base, "trace-")), "trace.jsonl")
  writeFileSync(trace, "")
  const child = spawnSync(process.execPath, [
    "--import", pathToFileURL(join(import.meta.dirname, "android-host-preload.ts")).href, join(root, "src/cli.ts"), "android", ...args,
  ], {
    encoding: "utf8", timeout: 30_000,
    env: {
      PATH: "/usr/bin:/bin", HOME: home, QA_WORKBENCH_HOME: join(home, "qa data"),
      QA_FAKE_HOST: host, QA_FAKE_PYTHON: python, QA_FAKE_TRACE: trace, ...extra,
    },
  })
  const events = readFileSync(trace, "utf8").split("\n").filter(Boolean).map((line) => JSON.parse(line))
  return {
    code: child.status, out: child.stdout, err: child.stderr,
    looked: events.flatMap((e): string[] => e.looked ? [e.looked] : []),
    // Workbench identifies its own process with these two on any Mac.
    started: events.filter((e): e is Started => e.file && !["/bin/ps", "/usr/sbin/sysctl"].includes(e.file)),
  }
}
const optIn = { QA_ANDROID_BACKEND: "macos-hvf" }

// Everything an SDK tool can see, and nothing else.
function privateEnvironment({ sdk, java }: Mac, at: string) {
  const home = join(at, "home")
  return {
    PATH: [sdk + "/emulator", sdk + "/platform-tools", sdk + "/cmdline-tools/latest/bin", java + "/bin",
      "/usr/bin", "/bin", "/usr/sbin", "/sbin"].join(":"),
    HOME: home, CFFIXED_USER_HOME: home, USER: "qa", LOGNAME: "qa", LANG: "en_US.UTF-8",
    TMPDIR: join(at, "tmp"), XDG_RUNTIME_DIR: join(at, "run"), XDG_CACHE_HOME: join(home, ".cache"),
    JAVA_HOME: java, JAVA_TOOL_OPTIONS: "-Duser.home=" + home + " -Djava.io.tmpdir=" + at + "/tmp -Djava.awt.headless=true -XX:-UsePerfData",
    ANDROID_HOME: sdk, ANDROID_SDK_ROOT: sdk, ANDROID_TMP: join(at, "tmp"), ANDROID_AVD_HOME: join(home, ".android/avd"),
    ANDROID_EMULATOR_HOME: join(home, ".android"), ANDROID_USER_HOME: join(home, ".android"), QT_LOGGING_RULES: "qt.*=false",
  }
}
// What a developer's shell could hold. None of it may reach an SDK tool.
const developer = {
  ANDROID_AVD_HOME: "/dev-avd", ANDROID_USER_HOME: "/dev-android", ANDROID_SERIAL: "emulator-5554",
  ANDROID_ADB_SERVER_PORT: "5037", ADB_SERVER_SOCKET: "tcp:127.0.0.1:5037", ADB_VENDOR_KEYS: "/dev-keys",
  HTTPS_PROXY: "http://127.0.0.1:9", JAVA_TOOL_OPTIONS: "-Dfixture=1", _JAVA_OPTIONS: "-Dfixture=1", JAVA_OPTS: "-Dfixture=1",
  BASH_ENV: "/dev-bashrc", ENV: "/dev-shrc", PYTHONPATH: "/dev-python", FIXTURE_SIGNING_PASSWORD: "synthetic",
}

test("only Linux x86_64 and Apple Silicon have an emulator, and only an exact opt-in enables a Mac", () => {
  for (const [platform, arch, id] of [
    ["linux", "x64", "linux-kvm"], ["darwin", "arm64", "macos-hvf"], ["darwin", "x64", undefined],
    ["linux", "arm64", undefined], ["win32", "x64", undefined], ["win32", "arm64", undefined],
  ] as const) {
    assert.equal(platformEmulator(platform, arch), id)
    if (id) continue
    for (const selection of ["", "linux-kvm", "macos-hvf"]) {
      const host = emulatorHost(platform, arch, selection)
      assert.deepEqual(host, { id: "unsupported", enabled: false })
      assert.match(hostIssue(host)!, /arm64 build of Node/)
    }
  }
  const enabled = (platform: NodeJS.Platform, arch: string, selection?: string) => emulatorHost(platform, arch, selection).enabled
  for (const wrong of [undefined, "", "1", "true", "linux-kvm", "macos", "MACOS-HVF", " macos-hvf", "macos-hvf "])
    assert.equal(enabled("darwin", "arm64", wrong), false, String(wrong))
  assert.equal(enabled("darwin", "arm64", "macos-hvf"), true)
  // Linux works without a setting, but never ignores one meant for a Mac.
  for (const [selection, on] of [[undefined, true], ["", true], ["linux-kvm", true], ["macos-hvf", false], ["kvm", false]] as const)
    assert.equal(enabled("linux", "x64", selection), on, String(selection))
  assert.equal(hostIssue({ id: "macos-hvf", enabled: true }), undefined)
  assert.match(hostIssue({ id: "macos-hvf", enabled: false })!, /as your Mac account, set QA_ANDROID_BACKEND=macos-hvf and restart/)
  assert.match(hostIssue({ id: "linux-kvm", enabled: false })!, /requires QA_ANDROID_BACKEND=linux-kvm or an unset/)
})

test("a Mac can use a private Python without Xcode and never falls back from an invalid pin", async () => {
  const { home, java, python } = mac()
  const link = join(home, "my python")
  symlinkSync(python, link)
  const tools = (path: string) => sdkTools(macos, { JAVA_HOME: java, QA_ANDROID_PYTHON: path }, home)
  assert.deepEqual(tools(link).pythons, [python])
  assert.deepEqual((await runReadiness(macos, tools(link))).issues, [])
  const data = join(home, "no execute")
  writeFileSync(data, "not a Python executable", { mode: 0o600 })
  for (const path of ["python3", "./my python", home, data, join(home, "missing")]) {
    const invalid = tools(path)
    assert.deepEqual(invalid.pythons, [])
    const { issues } = await runReadiness(macos, invalid)
    assert.equal(issues.length, 1)
    assert.match(issues[0]!, /QA_ANDROID_PYTHON.*absolute path/)
    assert(!issues[0]!.includes(home))
  }
  assert.deepEqual(sdkTools(linux, { QA_ANDROID_PYTHON: link }, home).pythons, linux.pythons())
})

test("SDK and JDK roots follow the Mac layout, including spaces, and explicit settings win", () => {
  const { home, sdk, java } = mac()
  // Only the fixture's own Studio and JDKs are candidates.
  const localMac = { ...macos, javaHomes: () => macos.javaHomes(home).filter((dir) => dir.startsWith(home + "/")) }
  const find = (env: NodeJS.ProcessEnv = {}, backend: EmulatorBackend = localMac) => sdkTools(backend, env, home)
  assert.deepEqual([find().sdk, find().java], [sdk, java])
  assert.equal(find({}, linux).sdk, join(home, "Android/Sdk"))

  const roots = macos.javaHomes(home)
  assert.deepEqual(roots.slice(0, 2), ["/" + studio, join(home, studio)])
  assert.equal(roots.at(-1), "/opt/homebrew/opt/openjdk@21/libexec/openjdk.jdk/Contents/Home")
  assert(!roots.some((path) => path.startsWith("/usr/lib/jvm")))

  // An old, incomplete or relative JDK falls through to the next one.
  const old = jdk(join(home, "old jdk"), "17.0.15")
  const partial = jdk(join(home, "partial jdk"))
  rmSync(join(partial, "bin/javac"))
  for (const JAVA_HOME of [old, partial, "jdk", join(home, "missing")]) assert.equal(find({ JAVA_HOME }).java, java, JAVA_HOME)
  const arm = jdk(join(home, "arm jdk"))
  const x64 = jdk(join(home, "x64 jdk"))
  const both = { JAVA_HOME_21_ARM64: arm, JAVA_HOME_21_X64: x64 }
  assert.deepEqual([find(both).java, find(both, linux).java, find({ JAVA_HOME_21_X64: x64 }).java], [arm, x64, java])
  assert.equal(find({ ...both, JAVA_HOME: x64 }).java, x64)
  writeFileSync(join(x64, "release"), 'JAVA_VERSION="21.0.7"\nOS_ARCH="x86_64"\n')
  for (const arch of ["aarch64", "arm64"]) {
    writeFileSync(join(arm, "release"), 'JAVA_VERSION="21.0.7"\nOS_ARCH="' + arch + '"\n')
    assert.equal(find({ ...both, JAVA_HOME: x64 }).java, arm)
  }
  assert.equal(find({ JAVA_HOME: x64 }, linux).java, x64)

  const other = join(home, "Other SDK")
  inspectors(other)
  assert.equal(find({ ANDROID_HOME: other, ANDROID_SDK_ROOT: sdk }).sdk, other)
  assert.equal(find({ ANDROID_SDK_ROOT: other }).sdk, other)

  // Zulu links whole folders into its bundle. Homebrew links single commands
  // and has no release file beside them. Both are what JAVA_HOME names there.
  const zulu = join(home, ".sdkman/candidates/java/21.0.7-zulu")
  const nested = jdk(join(zulu, "zulu-21.jdk/Contents/Home"))
  for (const name of ["bin", "release"]) symlinkSync(join("zulu-21.jdk/Contents/Home", name), join(zulu, name))
  const keg = join(home, "homebrew/opt/openjdk@21")
  const brewed = jdk(join(keg, "libexec/openjdk.jdk/Contents/Home"))
  mkdirSync(join(keg, "bin"))
  for (const name of ["java", "javac", "jar", "keytool"])
    symlinkSync(join("../libexec/openjdk.jdk/Contents/Home/bin", name), join(keg, "bin", name))
  assert.deepEqual([zulu, keg].map((JAVA_HOME) => find({ JAVA_HOME }).java), [nested, brewed])
  assert.equal(find().java, nested, "SDKMAN is searched without JAVA_HOME")
  rmSync(join(home, ".sdkman"), { recursive: true })

  // Without Android Studio, an installed JDK 21 is preferred to JDK 17.
  rmSync(join(home, "Applications"), { recursive: true })
  const intelOnly = find({ JAVA_HOME: x64 })
  assert.equal(intelOnly.java, "")
  assert.deepEqual(inspectIssues(localMac, intelOnly), ["Set JAVA_HOME to a native Apple Silicon JDK 21."])
  const machines = join(home, "Library/Java/JavaVirtualMachines")
  jdk(join(machines, "temurin-17.jdk/Contents/Home"), "17.0.15")
  const installed = jdk(join(machines, "temurin 21.jdk/Contents/Home"))
  assert(macos.javaHomes(home).includes(installed))
  assert.equal(find().java, installed)
})

test("a linked SDK root is resolved, but a linked or non-executable tool is refused", async () => {
  const { home, sdk, java, python } = mac({ complete: false })
  const linked = join(home, "linked sdk")
  symlinkSync(sdk, linked)
  const tools = { ...sdkTools(macos, { ANDROID_HOME: linked }, home), java, python }
  assert.equal(tools.sdk, sdk)
  assert.deepEqual(inspectIssues(linux, tools), [])
  // Inspection needs neither an emulator nor an image. A run names every gap.
  const missing = await runIssues(macos, tools)
  for (const file of ["emulator/emulator", "cmdline-tools/latest/bin/avdmanager", "platform-tools/adb", "build-tools/35.0.0/d8",
    "platforms/android-36/android.jar", image]) assert(missing.includes("The Android SDK needs " + file + "."), file)
  assert(!missing.join().includes("x86_64"))
  assert(missing.some((message) => message.includes("avdmanager-classpath.jar")))
  assert.equal(missing.length, 7)

  const bin = join(sdk, "build-tools/35.0.0")
  const aapt2 = join(bin, "aapt2")
  const refused = ["Set ANDROID_HOME to an Android SDK with build-tools 35.0.0."]
  renameSync(bin, bin + "-real")
  symlinkSync(bin + "-real", bin)
  assert.deepEqual(inspectIssues(linux, tools), refused)
  rmSync(bin)
  renameSync(bin + "-real", bin)
  rmSync(aapt2)
  symlinkSync("apksigner", aapt2)
  assert.deepEqual(inspectIssues(linux, tools), refused)
  rmSync(aapt2)
  writeFileSync(aapt2, "", { mode: 0o644 })
  assert.deepEqual(inspectIssues(linux, tools), refused)
  assert.deepEqual(inspectIssues(linux, { ...tools, java: "" }), ["Set JAVA_HOME to a local JDK 21.", ...refused])
})

test("readiness accepts only Hypervisor.framework and the emulator, ADB and Python features a run needs", async () => {
  const { sdk, java, python } = mac()
  const check = () => runIssues(macos, { sdk, java, python })
  const file = join(sdk, "emulator/emulator")
  assert.deepEqual(await check(), [])
  tool(file, emulator("{ " + says(accel) + "\n} >&2"))
  assert.deepEqual(await check(), [])
  for (const [name, answer] of [
    ["unavailable", says("accel:\n4\nHypervisor.Framework is not supported\naccel")],
    ["two-digit code", says("accel:\n10\nHypervisor.Framework OS X Version 15.5\naccel")],
    ["Intel HAXM", says("accel:\n0\nHAXM version 7.6.5 (4) is installed and usable.\naccel")],
    ["Linux KVM", says("accel:\n0\nKVM (version 12) is installed and usable.\naccel")],
    ["failed exit", says(accel) + "\nexit 1"],
    ["no output", ":"],
  ] as const) {
    tool(file, emulator(answer))
    const issues = await check()
    assert.equal(issues.length, 1, name)
    assert.match(issues[0]!, /Hypervisor\.framework\. Check emulator -accel-check/, name)
  }
  tool(file, emulator(says(accel), says("unknown option")))
  tool(join(sdk, "platform-tools/adb"), says("Android Debug Bridge version 1.0.39"))
  tool(python, "echo old")
  const issues = await check()
  assert.equal(issues.length, 3)
  for (const [index, wanted] of [/-net-socket fd support/, /dedicated ADB server/, /Python 3\.9 or later for Apple Silicon/].entries())
    assert.match(issues[index]!, wanted)
  assert((await runIssues(macos, { sdk, java, python: "" })).some((issue) => issue.includes("QA_ANDROID_PYTHON")))
})

test("a slow or broken tool gets its own advice, and its output is never shown", async () => {
  const host = mac()
  const { sdk, java, python } = host
  const file = join(sdk, "emulator/emulator")
  const adb = join(sdk, "platform-tools/adb")
  const pid = join(host.home, "helper.pid")
  // Its helper keeps the output open and ignores a polite request to stop.
  tool(file, `echo "private $PWD"\ntrap "" TERM\nsleep 60 &\necho $! > "${pid}"\nwait`)
  writeFileSync(adb, "\x7fELF not a program", { mode: 0o755 })
  let ticks = 0
  const timer = setInterval(() => ticks++, 20)
  const started = Date.now()
  const issues = await runIssues(macos, { sdk, java, python }, { limit: 2000 })
  clearInterval(timer)
  // The second question is not asked, so this waits for one limit only.
  assert(Date.now() - started < 3900)
  assert(ticks > 20, "the event loop kept running")
  assert.equal(issues.length, 2)
  assert.match(issues[0]!, /^The Android Emulator took too long to answer\. .*try again.*emulator -accel-check in a terminal/)
  assert.match(issues[1]!, /^ADB from Android SDK Platform-Tools could not start\. Run adb help/)
  assert(!issues.join().includes("private") && !issues.join().includes(sdk))
  const helper = Number(readFileSync(pid, "utf8"))
  const gone = () => { try { process.kill(helper, 0); return false } catch { return true } }
  for (let n = 0; n < 100 && !gone(); n++) await delay(20)
  assert(gone(), "no helper process survives")

  // A crash is not a missing feature. A cancelled check asks nothing more.
  tool(file, "kill -TERM $$")
  tool(adb, "test \"$*\" = help || exit 99\n" + says(adbHelp))
  const crashed = await runIssues(macos, { sdk, java, python })
  assert.equal(crashed.length, 1)
  assert.match(crashed[0]!, /^The Android Emulator could not start\./)
  tool(file, "sleep 60")
  const controller = new AbortController()
  const pending = runIssues(macos, { sdk, java, python }, { signal: controller.signal })
  setTimeout(() => controller.abort(), 300)
  assert.deepEqual(await pending, ["The Android setup check was cancelled."])
})

test("Ctrl+C during a plain native doctor check stops the SDK probe and removes its home", () => {
  const host = mac()
  const pid = join(host.home, "probe.pid")
  tool(join(host.sdk, "emulator/emulator"), 'echo $$ > "' + pid + '"\nkill -INT "$PPID"\nexec sleep 60')
  const { code, out, err, started } = qa(["doctor"], host, { ...optIn, JAVA_HOME: host.java })
  assert.equal(code, 130, err + out)
  assert.deepEqual(JSON.parse(out).issues, ["The Android setup check was cancelled."])
  assert.equal(existsSync(started[0]!.cwd), false)
  assert.throws(() => process.kill(Number(readFileSync(pid, "utf8")), 0), { code: "ESRCH" })
})

test("a slow first start is waited for", async () => {
  const { sdk, java, python } = mac()
  const adb = join(sdk, "platform-tools/adb")
  tool(adb, "sleep 6\n" + says(adbHelp))
  assert.deepEqual(await runIssues(macos, { sdk, java, python }), [])
})

test("a Mac uses the first Python that works", async () => {
  const host = mac()
  const [old, slow, broken, unused] = ["old", "slow", "broken", "unused"].map((name) => join(host.home, name + " python3")) as [string, string, string, string]
  tool(old, "echo old")
  tool(slow, "sleep 60")
  writeFileSync(broken, "\x7fELF not a program", { mode: 0o755 })
  tool(unused, "touch \"$0.ran\"\necho ready")
  const pick = (...pythons: string[]) => runReadiness(macos, { sdk: host.sdk, java: host.java, pythons }, { limit: 1500 })
  assert.deepEqual(await pick(old, broken, host.python, unused), { python: host.python, issues: [] })
  assert(!existsSync(unused + ".ran"))
  const failed = async (...pythons: string[]) => {
    const { python, issues } = await pick(...pythons)
    assert.deepEqual([python, issues.length], ["", 1])
    return issues[0]!
  }
  assert.match(await failed(old, broken), /Python 3\.9 or later for Apple Silicon/)
  assert.match(await failed(broken), /^Python could not start/)
  assert.match(await failed(old, slow), /^Python took too long/)

  // The command finds the same candidates in the fixed Mac locations.
  const { code, out, started } = qa(["doctor"], { ...host, python: old + ":" + host.python }, optIn)
  assert.equal(code, 0, out)
  assert.deepEqual(started.filter(({ args }) => args[0] === "-ISB").map(({ file }) => file), [old, host.python])
})

test("the Mac doctor finds a default SDK, asks four questions in a private root and never looks for KVM", () => {
  const host = mac()
  const { code, out, err, started, looked } = qa(["doctor"], host, { ...optIn, ...developer, TMPDIR: host.home })
  assert.equal(code, 0, err + out)
  assert.deepEqual(JSON.parse(out), {
    ok: true, issues: [],
    emulator: { ...macos.profile, enabled: true, image: "system-images;android-36.1;google_apis_playstore;arm64-v8a" },
  })
  assert.deepEqual(looked, [])
  const { sdk, python } = host
  assert.deepEqual(started.map(({ file, args }) => [file, ...args.slice(0, 2)]), [
    [join(sdk, "emulator/emulator"), "-accel-check"], [join(sdk, "platform-tools/adb"), "help"],
    [python, "-ISB", "-c"], [join(sdk, "emulator/emulator"), "-help-net-socket"],
  ])
  const [{ cwd }] = started as [Started]
  // Short enough for Unix sockets whatever TMPDIR says, and gone afterwards.
  assert.match(cwd, /^(?:\/private)?\/tmp\/qa-doctor-\w{6}$/)
  assert(!existsSync(cwd))
  for (const child of started) {
    assert.equal(child.cwd, cwd)
    assert.deepEqual(child.env, privateEnvironment(host, cwd))
  }
})

test("a Mac without the opt-in, or with x64 Node, starts no tool and registers nothing", () => {
  const host = mac()
  const apk = join(host.home, "app.apk")
  writeFileSync(apk, "signed\n")
  for (const [setting, on, wanted] of [
    [{}, "darwin/arm64", /set QA_ANDROID_BACKEND=macos-hvf/],
    [{ QA_ANDROID_BACKEND: "linux-kvm" }, "darwin/arm64", /set QA_ANDROID_BACKEND=macos-hvf/],
    [optIn, "darwin/x64", /arm64 build of Node/],
  ] as const) {
    const doctor = qa(["doctor"], host, setting, on)
    const { ok, emulator, issues } = JSON.parse(doctor.out)
    assert.deepEqual([doctor.code, ok, issues.length], [2, false, 1])
    assert.match(issues[0], wanted)
    assert.deepEqual([emulator?.id, emulator?.enabled], on === "darwin/x64" ? [undefined, undefined] : ["macos-hvf", false])
    assert.deepEqual([doctor.started, doctor.looked], [[], []])
  }
  const add = qa(["add", "notes", "--apk", apk, "--visible", "Welcome"], host)
  assert.equal(add.code, 2)
  assert.match(add.err, /set QA_ANDROID_BACKEND=macos-hvf/)
  assert.deepEqual([add.started, add.looked], [[], []])
  assert.deepEqual(JSON.parse(qa(["list"], host).out).journeys, [])
})

test("the same trace does see Linux probes when the CLI runs as Linux", () => {
  const { code, out, looked, started } = qa(["doctor"], mac(), {}, "linux/x64")
  assert.equal(code, 2)
  assert.equal(JSON.parse(out).emulator.id, "linux-kvm")
  for (const path of ["/usr/bin/bwrap", "/dev/kvm"]) assert(looked.includes(path), path)
  // The host's own bubblewrap may be missing, but no SDK tool runs without it.
  assert(started.every(({ file }) => file === "/usr/bin/bwrap"))
})

// Linux tools only answer from inside the jail: a private home, no host path
// and a read-only SDK. Only the emulator gets KVM.
const kvm = "accel:\n0\nKVM (version 12) is installed and usable.\naccel"
const boxed = (sdk: string, body: string, device = "!") =>
  'test "$HOME" = /tmp/home && test ! -e "' + sdk + '" && test ' + device + " -e /dev/kvm || exit 98\n" +
  'touch "$0.write" 2>/dev/null && exit 97\n' + body
function linuxSdk() {
  const host = mac()
  const sdk = join(host.home, "Linux SDK")
  completeSdk(sdk)
  tool(join(sdk, image.replace("arm64-v8a", "x86_64")), "exit 99")
  tool(join(sdk, "emulator/emulator"), boxed(sdk, emulator(says(kvm)), ""))
  tool(join(sdk, "platform-tools/adb"), boxed(sdk, 'test "$*" = help || exit 99\n' + says(adbHelp)))
  return { ...host, sdk, python: "python3" }
}
// With no SDK, only a missing jail, KVM or Python is left to report.
const jail = { skip: (process.platform !== "linux" || !linux.pythons().length ||
  (await linux.check({ sdk: "/nonexistent", java: "", pythons: [] })).issues.length > 0) && "No private namespace or KVM device on this machine." }

test("the Linux doctor asks the same four questions, each inside bubblewrap", jail, () => {
  const host = linuxSdk()
  const { code, out, err, started } = qa(["doctor"], host, { ...developer, ANDROID_HOME: host.sdk, JAVA_HOME: host.java }, "linux/x64")
  assert.equal(code, 0, err + out)
  assert.deepEqual(JSON.parse(out).issues, [])
  assert(started.every(({ file }) => file === "/usr/bin/bwrap"))
  assert.deepEqual(started.map(({ args }) => args.slice(args.indexOf("--") + 1).slice(0, 3)), [
    ["/usr/bin/true"], ["/android/emulator/emulator", "-accel-check"], ["/android/platform-tools/adb", "help"],
    ["python3", "-ISB", "-c"], ["/android/emulator/emulator", "-help-net-socket"],
  ])
  for (const { args, env } of started) {
    assert(args.includes("--unshare-all") && args.includes("--clearenv") && !args.includes("--bind"))
    assert.deepEqual(env, { PATH: "/usr/bin:/bin", LANG: "C.UTF-8" })
  }
})

test("Linux readiness names each outdated tool and starts none when the SDK is incomplete", jail, async () => {
  const { sdk, java, python } = linuxSdk()
  const check = () => runIssues(linux, { sdk, java, python })
  const file = join(sdk, "emulator/emulator")
  const adb = join(sdk, "platform-tools/adb")
  assert.deepEqual(await check(), [])
  for (const answer of [says("accel:\n8\n/dev/kvm is not found"), says(accel), says(kvm) + "\nexit 1"]) {
    tool(file, emulator(answer))
    const issues = await check()
    assert.equal(issues.length, 1, answer)
    assert.match(issues[0]!, /can open KVM\. Check emulator -accel-check/)
  }
  tool(file, emulator(says(kvm), says("unknown option")))
  tool(adb, says("Android Debug Bridge version 1.0.39"))
  // A run finds python3 on the same path, where this one comes first.
  tool(join(sdk, "emulator/python3"), "echo old")
  const issues = await check()
  assert.equal(issues.length, 3)
  for (const [index, wanted] of [/-net-socket fd support/, /dedicated ADB server/, /Python 3\.9 or later as \/usr\/bin\/python3/].entries())
    assert.match(issues[index]!, wanted)
  rmSync(adb)
  assert.deepEqual(await check(), ["The Android SDK needs platform-tools/adb."])
})

test("a hung Linux tool is stopped with its jail", { ...jail, timeout: 20_000 }, async () => {
  const { sdk, java, python } = linuxSdk()
  tool(join(sdk, "platform-tools/adb"), 'trap "" TERM\nsleep 60')
  const started = Date.now()
  const issues = await runIssues(linux, { sdk, java, python }, { limit: 3000 })
  assert.equal(issues.length, 1)
  assert.match(issues[0]!, /^ADB from Android SDK Platform-Tools took too long .* try again/)
  assert(Date.now() - started < 12_000)
})

test("registering a signed APK on a Mac runs only its two inspectors on a private copy", () => {
  const host = mac({ complete: false })
  const manifest = "package: name='org.qa.notes' versionCode='7' versionName='1.2'\nlaunchable-activity: name='org.qa.notes.Main'\n"
  const apk = join(host.home, "My $(build).apk")
  const add = (name: string, body: string) => {
    writeFileSync(apk, body)
    return qa(["add", name, "--apk", apk, "--visible", "Welcome"], host, { ...optIn, ...developer })
  }
  const { code, out, err, started, looked } = add("notes", manifest + "signed\n")
  assert.equal(code, 0, err)
  const app = JSON.parse(out)
  assert.deepEqual([app.emulator, app.package, app.version], ["macos-hvf", "org.qa.notes", "1.2"])
  assert.deepEqual(looked, [])
  const [{ cwd }] = started as [Started]
  assert.match(cwd, /^(?:\/private)?\/tmp\/qa-apk-\w{6}$/)
  assert(!existsSync(cwd))
  const env = privateEnvironment(host, cwd)
  const bin = join(host.sdk, "build-tools/35.0.0")
  assert.deepEqual(started, [
    { file: join(bin, "aapt2"), args: ["dump", "badging", join(cwd, "app.apk")], cwd, env },
    { file: join(bin, "apksigner"), args: ["verify", join(cwd, "app.apk")], cwd, env },
  ])

  const unsigned = add("unsigned", manifest)
  assert.deepEqual([unsigned.code, unsigned.started.length], [2, 2])
  assert.match(unsigned.err, /could not verify this APK's signature/)
  const unreadable = add("unreadable", "signed\n")
  assert.deepEqual([unreadable.code, unreadable.started.length], [2, 1])
  assert.match(unreadable.err, /valid application ID and launcher activity/)
  for (const run of [unsigned, unreadable]) assert(!existsSync(run.started[0]!.cwd))
  assert.deepEqual(JSON.parse(qa(["list"], host).out).journeys.map((j: { name: string }) => j.name), ["notes"])
})

test("the image's supported ABIs decide whether a signed APK is clearly incompatible before boot", () => {
  const host = mac()
  const apk = join(host.home, "app.apk")
  const manifest = "package: name='org.qa.notes' versionCode='1' versionName='1'\nlaunchable-activity: name='org.qa.notes.Main'\nsigned\n"
  const arm = "native-code: 'arm64-v8a'"
  const intel = "native-code: 'x86_64'"
  assert.equal(nativeLibraryIssue(macos, host, intel), undefined, "missing metadata never blocks inspection")
  const file = join(host.sdk, dirname(image), "build.prop")
  writeFileSync(file, "ro.system.product.cpu.abilist=arm64-v8a\n")
  writeFileSync(apk, manifest + intel + "\n")
  const wrong = qa(["add", "notes", "--apk", apk, "--visible", "Welcome"], host, optIn)
  assert.deepEqual([wrong.code, wrong.started.length], [2, 2])
  assert.match(wrong.err, /universal APK or a build with arm64-v8a/)
  assert.deepEqual(JSON.parse(qa(["list"], host).out).journeys, [])
  for (const body of [manifest, arm, intel + " 'arm64-v8a'", "native-code: unsupported format"])
    assert.equal(nativeLibraryIssue(macos, host, body), undefined)
  const other = file.replace("/arm64-v8a/", "/x86_64/")
  mkdirSync(dirname(other))
  writeFileSync(other, "ro.system.product.cpu.abilist=x86_64,arm64-v8a\n")
  assert.equal(nativeLibraryIssue(linux, host, arm), undefined, "this Play image supports translation")
  assert.match(nativeLibraryIssue(linux, host, "native-code: 'x86' 'armeabi-v7a'")!, /x86_64/)
})

test("inspection commands are direct on a Mac and namespaced on Linux", (t) => {
  const host = mac()
  const directory = mkdtempSync(join(base, "phone-"))
  const apk = join(directory, "app.apk")
  const mask = process.umask(0)
  t.after(() => process.umask(mask))
  const native = macos.inspect(host, apk, "aapt2")
  assert.deepEqual(native, {
    file: join(host.sdk, "build-tools/35.0.0/aapt2"), args: ["dump", "badging", apk], cwd: directory,
    env: privateEnvironment(host, directory),
  })
  for (const name of ["home", "tmp", "run"]) assert.equal(statSync(join(directory, name)).mode & 0o777, 0o700)

  const boxed = linux.inspect(host, apk, "apksigner")
  assert.equal(boxed.file, "/usr/bin/bwrap")
  assert(boxed.args.includes("--unshare-all") && boxed.args.includes("--clearenv"))
  assert(!boxed.args.includes("/dev/kvm") && !boxed.args.includes("--bind"))
  assert.deepEqual(boxed.args.slice(boxed.args.indexOf("--") + 1), ["/tools/apksigner", "verify", "/app.apk"])
  assert.deepEqual(boxed.env, { PATH: "/usr/bin:/bin", LANG: "C.UTF-8" })
})
