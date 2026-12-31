import { temp } from "./support.ts"
import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, symlinkSync, writeFileSync } from "node:fs"
import { dirname, join } from "node:path"
import { test } from "node:test"
import { setTimeout as delay } from "node:timers/promises"
import { pathToFileURL } from "node:url"
import { PNG } from "pngjs"
import { deviceName } from "../src/android/emulator/device.ts"
import { root } from "../src/local.ts"
import { python } from "./python-fixture.ts"

// The real CLI, verification worker, Python supervisor and evidence reader on
// a pretend Apple Silicon Mac. Only the SDK, the JDK and the host are fake.
const supported = process.platform === "linux" || process.platform === "darwin"
const skip = !supported ? "needs Linux or macOS" : !python && "needs Python 3.9 or later"

const quote = (text: string) => "'" + text.replaceAll("'", "'\\''") + "'"
const device = deviceName("macos-hvf", "offline")

function script(path: string, ...lines: string[]) {
  mkdirSync(dirname(path), { recursive: true })
  writeFileSync(path, ["#!/bin/sh", ...lines, ""].join("\n"), { mode: 0o755 })
}

// Every location an operator can choose has a space in it.
function mac() {
  const home = join(mkdtempSync(join(realpathSync(temp), "mac-")), "Test User")
  const sdk = join(home, "Library/Android/sdk")
  const java = join(home, "JDK 21")
  const fake = join(home, "stand in")
  const file = (name: string) => join(fake, name)
  mkdirSync(fake, { recursive: true })
  const pythonPath = join(home, "Python 3/python3")
  script(pythonPath, "exec " + quote(python) + ' "$@"')
  // A private Python outside the fixed locations, pinned through a link.
  const pinned = join(home, "Private Python/python3")
  const pin = join(home, "pinned python3")
  script(pinned, "exec " + quote(python) + ' "$@"')
  symlinkSync(pinned, pin)

  // The shared stand-in dispatches on its own file name. Its device state
  // lives beside the private HOME, which only exists once a run has begun.
  for (const name of ["avdmanager", "adb", "emulator"]) copyFileSync(join(root, "test/emulator-sdk.py"), file(name))
  const standIn = (name: string) => "exec " + quote(python) + " -ISB " + quote(file(name)) + ' "$@"'
  writeFileSync(file("case"), "pass")
  writeFileSync(file("events"), "")
  writeFileSync(file("frame.png"), PNG.sync.write(new PNG({ width: 540, height: 1140 })))

  const tools = join(sdk, "cmdline-tools/latest")
  for (const name of ["javac", "jar", "keytool"]) script(join(java, "bin", name), "exit 0")
  writeFileSync(join(java, "release"), 'JAVA_VERSION="21.0.7"\n')
  // SDK paths with spaces must bypass the avdmanager script and use Java.
  script(join(tools, "bin/avdmanager"), "exit 99")
  script(join(tools, "lib/avdmanager-classpath.jar"), "exit 99")
  script(join(java, "bin/java"),
    'test "$1" = ' + quote("-Dcom.android.sdkmanager.toolsdir=" + tools) + " || exit 99",
    'test "$2 $3" = ' + quote("-classpath " + join(tools, "lib/avdmanager-classpath.jar")) + " || exit 99",
    'test "$4" = com.android.sdklib.tool.AvdManagerCli || exit 99',
    "shift 4", 'state=$(dirname "$HOME")',
    "cp " + quote(file("case")) + " " + quote(file("frame.png")) + ' "$state/" || exit 99',
    "ln -s " + quote(file("events")) + ' "$state/events" || exit 99', standIn("avdmanager"))

  const build = join(sdk, "build-tools/35.0.0")
  script(join(build, "aapt2"), 'case "$1" in dump) cat "$3";; link) exit 0;; *) exit 99;; esac')
  script(join(build, "apksigner"), 'case "$1" in verify) grep -q "^signed$" "$2";; sign) exit 0;; *) exit 99;; esac')
  script(join(build, "d8"), "exit 0")
  script(join(sdk, "platform-tools/adb"), 'if test "$*" = help; then echo " --one-device SERIAL"; exit; fi', standIn("adb"))
  script(join(sdk, "emulator/emulator"), 'case "$*" in',
    '-accel-check) printf "accel:\\n0\\nHypervisor.Framework OS X Version 15.5\\naccel\\n"; exit;;',
    '-help-net-socket) echo " -net-socket <fd=N>"; exit;;', "esac", standIn("emulator"))
  for (const path of ["platforms/android-36/android.jar", "system-images/android-36.1/google_apis_playstore/arm64-v8a/system.img"])
    script(join(sdk, path), "exit 99")

  // The verification worker rightly inherits neither Node flags nor unknown
  // settings. Carry the pretend host into that one process.
  const shim = file("host.mjs")
  writeFileSync(shim, `
    import { ChildProcess } from "node:child_process"
    const host = Object.entries(process.env).filter(([name]) => name.startsWith("QA_FAKE_")).map((pair) => pair.join("="))
    await import(${JSON.stringify(pathToFileURL(join(root, "test/android-host-preload.ts")).href)})
    const { spawn } = ChildProcess.prototype
    ChildProcess.prototype.spawn = function (options) {
      if (options.args[1] === ${JSON.stringify(join(root, "src/verify/worker.ts"))}) {
        options.args.splice(1, 0, "--import", import.meta.url)
        options.envPairs.push(...host)
      }
      return spawn.call(this, options)
    }
  `)
  // The first Mac location holds a Python that is too old to run a phone.
  const oldPython = file("old python3")
  script(oldPython, "echo old")
  const trace = file("trace.jsonl")
  writeFileSync(trace, "")
  const lines = (path: string) => readFileSync(path, "utf8").split("\n").filter(Boolean)

  function qa(args: string[], pretend = true, status = 0, extra: Record<string, string> = {}) {
    const child = spawnSync(process.execPath, [
      ...(pretend ? ["--import", pathToFileURL(shim).href] : []), join(root, "src/cli.ts"), ...args,
    ], {
      cwd: home, encoding: "utf8", timeout: 60_000, killSignal: "SIGKILL",
      env: {
        PATH: "/usr/bin:/bin", HOME: home, QA_WORKBENCH_HOME: join(home, "qa data"),
        ...(pretend && {
          // An explicit JDK also keeps a real Android Studio out of this test.
          JAVA_HOME: java, QA_ANDROID_BACKEND: "macos-hvf", ANDROID_SERIAL: "emulator-5554", ANDROID_ADB_SERVER_PORT: "5037",
          // The worker runs from a different directory. Make sure a relative
          // SDK is resolved against the directory that approved this job.
          ANDROID_HOME: "./Library/Android/sdk",
          QA_FAKE_HOST: "darwin/arm64", QA_FAKE_PYTHON: oldPython + ":" + pythonPath, QA_FAKE_TRACE: trace,
        }),
        ...extra,
      },
    })
    assert.equal(child.status, status, args.join(" ") + "\n" + child.stderr + child.stdout.slice(0, 2000))
    return JSON.parse(child.stdout)
  }
  return {
    home, java, oldPython, python: pythonPath, pinned, pin, qa, events: () => lines(file("events")),
    trace: () => lines(trace).map((line): { file?: string; args: string[]; cwd: string; env: Record<string, string>; looked?: string } =>
      JSON.parse(line)),
  }
}

function running(pid: number) {
  try {
    return Boolean(process.kill(pid, 0))
  } catch {
    return false
  }
}

test("a Mac without the signing jars offers the native sample command and starts no emulator", { skip }, () => {
  const host = mac()
  const result = host.qa(["android", "doctor", "--smoke", "--json"], true, 2)
  assert.equal(result.smoke.status, "inconclusive")
  assert.match(result.smoke.reason, /bash examples\/android\/list\/build\.sh sample\.apk --native from the checkout/)
  const build = host.trace().find(({ file }) => file === "/bin/bash")
  assert.equal(build?.args.at(-1), "--native")
  assert.deepEqual(host.events(), [])
})

test("an APK registered on Apple Silicon is planned, verified and reported as macOS arm64, also in the background",
  { skip, timeout: 180_000 }, async () => {
    const host = mac()
    const { home, qa } = host
    writeFileSync(join(home, "my app.apk"), [
      "package: name='example.app' versionCode='7' versionName='1.2'", "launchable-activity: name='example.app.Main'", "signed", "",
    ].join("\n"))
    writeFileSync(join(home, "my journey.json"), JSON.stringify({
      title: "Phone ready", package: "example.app", steps: [{ action: "visible", label: "Ready" }, { action: "visible", id: "main" }],
    }))
    const supervisors = () => host.trace().filter(({ file, args }) => file && args[1]?.endsWith("/emulator.py"))
    // Every Python asked for its version or started since this trace entry.
    const pythons = (from = 0) =>
      [...new Set(host.trace().slice(from).flatMap(({ file, args }) => file && args[0] === "-ISB" ? [file] : []))]

    const app = qa(["android", "add", "phone", "--apk", "my app.apk", "--journey", "my journey.json"])
    assert.deepEqual([app.emulator, app.package, app.version, app.steps.length], ["macos-hvf", "example.app", "1.2", 2])
    const { stamp, subjects } = qa(["verify", "--android", "phone", "--plan", "--json"])
    assert.deepEqual(subjects.map((s: { plan: object }) => s.plan), [{ ...subjects[0].plan, emulator: "macos-hvf", sha256: app.sha256 }])
    assert.deepEqual([supervisors(), host.events()], [[], []], "a preview starts no phone")

    const direct = qa(["verify", "--android", "phone", "--expect", stamp, "--out", "my report.zip", "--include", "evidence", "--json"])
    assert.equal(direct.bundle.intact, true)
    const background = (extra?: Record<string, string>): string => {
      const { id } = qa(["verify", "--android", "phone", "--expect", stamp, "--background", "--json"], true, 0, extra)
      qa(["verify", "--result", id, "--wait", "--json"])
      return id
    }
    const ids = [direct.id, background()]
    assert.deepEqual(pythons(), [host.oldPython, host.python], "without a pin, the first fixed location that works")
    // The fixed locations still work, so a worker that lost the pin would use them.
    const before = host.trace().length
    ids.push(background({ QA_ANDROID_PYTHON: host.pin }))
    assert.deepEqual(pythons(before), [host.pinned], "a pin replaces the fixed locations")
    assert.equal(new Set(ids).size, 3)
    const worker = join(root, "src/verify/worker.ts")
    assert.deepEqual(host.trace().flatMap(({ file, args, env }) =>
      file === process.execPath && args.includes(worker) ? [env.QA_ANDROID_PYTHON] : []), [undefined, host.pin])

    // The finished evidence no longer depends on the Mac that measured it.
    for (const id of ids) {
      const { verdict, items: [item] } = qa(["verify", "--result", id, "--json"], false)
      assert.deepEqual([verdict, item.issues, item.android.device, item.android.sha256], ["pass", [], device, app.sha256])
      assert.deepEqual(item.rows.map((r: { status: string; screen: { file: string } }) => [r.status, r.screen.file]),
        [["pass", "01.png"], ["pass", "02.png"]])
    }
    const audit = qa(["verify", "--audit", "my report.zip", "--json"], false)
    assert.deepEqual([audit.intact, audit.verdict], [true, "pass"])

    // One private supervisor per run, on the selected Python and SDK.
    const phones = supervisors()
    assert.deepEqual(phones.map(({ file }) => file), [host.python, host.python, host.pinned])
    assert.equal(new Set(phones.map(({ cwd }) => cwd)).size, 3)
    for (const { args, cwd, env } of phones) {
      assert.deepEqual(args.slice(0, 3), ["-ISB", join(root, "src/android/device/emulator.py"), "arm64-v8a"])
      assert.match(cwd, /^(?:\/private)?\/tmp\/qa-phone-\w{6}$/)
      assert.deepEqual([env.HOME, env.JAVA_HOME, env.ANDROID_HOME], [join(cwd, "home"), host.java, join(home, "Library/Android/sdk")])
      for (const name of ["ANDROID_SERIAL", "ANDROID_ADB_SERVER_PORT", "QA_ANDROID_PYTHON"]) assert.equal(env[name], undefined, name)
      assert(!existsSync(cwd))
    }
    const events = host.events()
    assert.deepEqual(events.filter((e) => /^(network|install)\b/.test(e)),
      phones.flatMap(() => ["network", "install signed.apk", "install app.apk"]))
    const pids = events.flatMap((e) => /^(?:adb|emulator) \d+$/.test(e) ? [Number(e.split(" ")[1])] : [])
    assert.equal(pids.length, 6)
    for (let i = 0; i < 50 && pids.some(running); i++) await delay(50)
    assert.deepEqual(pids.filter(running), [])

    // Nothing outside the fixture ran, apart from Node and process identity.
    const system = ["/bin/ps", "/usr/sbin/sysctl", process.execPath]
    assert.deepEqual(host.trace().flatMap(({ file, looked }) =>
      looked ? [looked] : file!.startsWith(home + "/") || system.includes(file!) ? [] : [file]), [])
  })
