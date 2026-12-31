import { temp } from "./support.ts"
import assert from "node:assert/strict"
import { spawn, spawnSync } from "node:child_process"
import { once } from "node:events"
import {
  chmodSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, realpathSync, rmSync, symlinkSync, writeFileSync,
} from "node:fs"
import { dirname, join } from "node:path"
import { createInterface } from "node:readline"
import { Readable } from "node:stream"
import { test } from "node:test"
import { privateTools, missingSdk } from "../src/android/emulator/layout.ts"
import { emulatorId, type EmulatorId } from "../src/android/emulator/profile.ts"
import { backends, sdkTools } from "../src/android/emulator/tools.ts"
import type { EmulatorBackend } from "../src/android/emulator/types.ts"
import { confirmSdkDownload, installMissing, operatorBackend, setupPlan } from "../src/android/setup.ts"
import { root } from "../src/local.ts"
import { launch } from "../src/browser.ts"
import { python } from "./python-fixture.ts"

const noop = () => {}
const file = (path: string, text = "#!/bin/sh\nexit 77") => {
  mkdirSync(dirname(path), { mode: 0o700, recursive: true })
  writeFileSync(path, text, { mode: 0o700 })
}
function fixture(host: EmulatorId) {
  const home = realpathSync(mkdtempSync(join(temp, "new user ")))
  const apple = host === "macos-hvf"
  const backend: EmulatorBackend = {
    ...backends[host],
    javaHomes: () => [],
    pythons: (env) => apple ? env?.QA_ANDROID_PYTHON ? [env.QA_ANDROID_PYTHON] : [] : ["python3"],
    check: async ({ pythons }) => ({ python: pythons[0] ?? "", issues: [] }),
  }
  const dirs = privateTools(home, backend.profile)
  const { sdk, java } = dirs
  const calls: string[] = []
  const controller = new AbortController()
  const { signal } = controller
  const install: NonNullable<Parameters<typeof installMissing>[5]> = {
    async confirmSdkDownload() {},
    async bootstrap(id, part, path) {
      assert.equal(id, host)
      assert(!existsSync(path))
      calls.push(part)
      if (part === "java") {
        assert.equal(path, dirs.jdk)
        for (const name of ["java", "javac", "jar", "keytool"]) file(join(java, "bin", name))
        file(join(java, "release"), 'JAVA_VERSION="21.0.13"')
      } else if (part === "tools") {
        assert.equal(path, dirs.tools)
        for (const name of ["android", "avdmanager", "sdkmanager"]) file(join(path, "bin", name))
      } else if (part === "flutterEmulator") {
        assert(!apple)
        assert.equal(path, dirs.flutter)
        file(join(path, "emulator/emulator"))
        file(join(path, "emulator/qemu/linux-x86_64/qemu-system-x86_64-headless"))
      } else {
        assert(apple)
        assert.equal(path, dirs.python)
        file(dirs.interpreter)
      }
    },
    async installPackages(path, jdk, manager, packages) {
      assert.deepEqual([path, jdk, manager], [sdk, java, join(dirs.tools, "bin/android")])
      calls.push(...packages)
      for (const name of missingSdk(backend.profile, sdk).files) file(join(sdk, name))
    },
  }
  const run = (env: NodeJS.ProcessEnv = {}) => installMissing(backend, signal, noop, env, home, install)
  const plan = (env: NodeJS.ProcessEnv = {}) => setupPlan(backend, signal, env, home)
  return { home, dirs, backend, run, plan, calls, install, controller }
}

for (const host of ["macos-hvf", "linux-kvm"] as const) {
  test("private Android setup on " + host + " is repeatable and uses only the matching image", async () => {
    const { home, dirs, backend, plan, run, calls } = fixture(host)
    const preview = await plan()
    assert.deepEqual(readdirSync(home), [], "a preview writes nothing")
    assert.equal(preview.host, host)
    assert.equal(preview.abi, host === "macos-hvf" ? "arm64-v8a" : "x86_64")
    assert.deepEqual(preview.downloads, host === "macos-hvf" ? ["python", "java", "tools"] : ["java", "tools"])
    assert.deepEqual(preview.packages, [
      "emulator", "platform-tools", "build-tools;35.0.0", "platforms;android-36",
      "system-images;android-36.1;google_apis_playstore;" + preview.abi,
    ])
    await run()
    assert.deepEqual(calls, [...preview.downloads, ...preview.packages])
    for (const path of [dirs.base, dirs.dir, dirs.sdk]) assert.equal(lstatSync(path).mode & 0o777, 0o700)
    assert.deepEqual(sdkTools(backend, {}, home), {
      java: dirs.java, sdk: dirs.sdk, pythons: host === "macos-hvf" ? [dirs.interpreter] : ["python3"],
    })
    calls.length = 0
    await run()
    assert.deepEqual(calls, [])
    rmSync(join(dirs.sdk, "platform-tools/adb"))
    await run()
    assert.deepEqual(calls, ["platform-tools"], "resume only the missing package")
    assert(!existsSync(join(dirs.dir, ".installing")))
  })
}

test("Linux setup only adds a separate Flutter emulator for a known affected SDK", async () => {
  const { backend, dirs, plan, run, calls, home, install } = fixture("linux-kvm")
  const source = join(dirs.sdk, "emulator/source.properties")
  const packages = install.installPackages
  install.installPackages = async (...args) => {
    await packages(...args)
    file(source, "Pkg.Revision=37.3.10\n")
  }
  assert.deepEqual((await plan()).flutterEmulator, { version: "36.5.11", onlyIfNeeded: true })
  await run()
  assert.equal(calls.at(-1), "flutterEmulator")
  const programs = () => sdkTools(backend, {}, home)
  const runtime = join(dirs.flutter, "emulator")
  for (const v of ["36.6.11", "37.2.13", "37.3.10"]) {
    file(source, "Pkg.Revision=" + v + "\r\n")
    assert.equal(programs().flutterEmulator, runtime)
    assert.equal((await plan()).terms, undefined)
    await run()
  }
  assert.equal(calls.filter((part) => part === "flutterEmulator").length, 1)
  const folder = mkdtempSync(join(home, "phone-"))
  const { args } = backend.launch({ ...programs(), python: "python3" }, { directory: folder })
  const mount = args.indexOf(runtime)
  assert.deepEqual(args.slice(mount - 1, mount + 2), ["--ro-bind", runtime, "/bench/flutter-emulator"])
  for (const v of ["36.5.11", "37.3.11", "37.3.10-experimental", ""]) {
    file(source, "Pkg.Revision=" + v)
    assert.equal(programs().flutterEmulator, undefined)
    assert.equal((await plan()).flutterEmulator, undefined)
  }
  file(source, "Pkg.Revision=37.3.10")
  chmodSync(dirs.flutter, 0o755)
  assert.equal(programs().flutterEmulator, undefined, "a shared directory cannot provide a runtime")
})

test("adding just the Flutter runtime still requires SDK confirmation and leaves the SDK intact", async () => {
  const { dirs, plan, run, install, calls } = fixture("linux-kvm")
  await run()
  calls.length = 0
  file(join(dirs.sdk, "emulator/source.properties"), "Pkg.Revision=36.6.11\n")
  const env = { ANDROID_HOME: dirs.sdk }
  const preview = await plan(env)
  assert.deepEqual([preview.downloads, preview.packages], [[], []])
  assert.equal(preview.terms, "https://developer.android.com/studio/terms")
  install.confirmSdkDownload = async () => { throw new Error("declined") }
  await assert.rejects(run(env), /declined/)
  assert.deepEqual(calls, [])
  assert(!existsSync(dirs.flutter))
  install.confirmSdkDownload = async () => {}
  await run(env)
  assert.deepEqual(calls, ["flutterEmulator"])
  assert.equal((await plan(env)).flutterEmulator, undefined)
})

test("the Linux worker selects a compatible engine only for a Flutter APK and before starting", { skip: !python }, () => {
  const probe = String.raw`
import io, os, runpy, sys, zipfile
from unittest.mock import patch
g = runpy.run_path(sys.argv[1])
def choose(entry):
    data = io.BytesIO()
    with zipfile.ZipFile(data, "w") as archive:
        archive.writestr(entry, "no code")
    return g["emulator_for"](data)
with patch.dict(os.environ, {"QA_PHONE_NAMESPACE": "1"}), patch("os.path.isfile", return_value=True):
    for abi in ["x86_64", "arm64-v8a"]:
        assert choose("lib/"+abi+"/libflutter.so") == "/bench/flutter-emulator/emulator"
    assert choose("assets/libflutter.so") == "emulator"
    assert choose("lib/x86_64/libdartjni.so") == "emulator"
    assert g["emulator_for"](io.BytesIO(b"bad")) == "emulator"
    os.environ.pop("QA_PHONE_NAMESPACE")
    assert choose("lib/x86_64/libflutter.so") == "emulator"
`
  const check = spawnSync(python, ["-ISBc", probe, join(root, "src/android/device/emulator.py")], { encoding: "utf8" })
  assert.equal(check.status, 0, check.stderr)
})

test("declining before SDK downloads leaves an untouched home, including on a Mac missing Python", async () => {
  const { install, plan, run, calls, home } = fixture("macos-hvf")
  const notes: string[] = []
  assert.equal((await plan()).terms, "https://developer.android.com/studio/terms")
  const terminal = (reply: string[], isTTY = true) => Object.assign(Readable.from(reply), { isTTY })
  for (const reply of [["n\n"], ["\n"], [], ["maybe\n", "yes\n"]]) {
    install.confirmSdkDownload = (env, signal) => confirmSdkDownload(env, signal, (s) => notes.push(s), terminal(reply))
    await assert.rejects(run(), /declined/)
    assert.deepEqual(calls, [])
    assert.deepEqual(readdirSync(home), [])
  }
  assert(notes[0]?.includes("developer.android.com/studio/terms"))
  install.confirmSdkDownload = (env, signal) => confirmSdkDownload(env, signal, noop, terminal(["yes\n"], false))
  await assert.rejects(run(), /unattended/)
  assert.deepEqual(calls, [])
  await run({ QA_ANDROID_SDK_TERMS: "accepted" })
  assert.equal((await plan()).terms, undefined)
  install.confirmSdkDownload = async () => { throw new Error("Unnecessary prompt") }
  await run()
  await confirmSdkDownload({}, new AbortController().signal, noop, terminal(["Yes\n"]))
})

test("an explicit SDK or Python and a missing host prerequisite cannot be silently replaced", async () => {
  const { backend, calls, run, home } = fixture("macos-hvf")
  const sdk = join(home, "studio")
  file(join(sdk, "emulator/emulator"))
  for (const key of ["ANDROID_HOME", "ANDROID_SDK_ROOT"])
    await assert.rejects(run({ [key]: sdk }), /selected SDK/)
  backend.check = async () => ({ python: "", issues: ["Python could not start."] })
  await assert.rejects(run({ QA_ANDROID_PYTHON: "/absent" }), /QA_ANDROID_PYTHON/)
  backend.check = async () => ({ python: "", issues: ["Enable hardware virtualization."] })
  await assert.rejects(run(), /Enable hardware/)
  assert.deepEqual(calls, [])
  assert.deepEqual(readdirSync(home), ["studio"])
  const linux = fixture("linux-kvm")
  linux.backend.pythons = () => []
  await assert.rejects(linux.run(), /usr\/bin\/python3/)
  assert.deepEqual(linux.calls, [])
})

test("private setup refuses links, shared locations, concurrent writes and incomplete installs", async () => {
  const { home, dirs, calls, run, install } = fixture("linux-kvm")
  const elsewhere = mkdtempSync(join(home, "other-"))
  symlinkSync(elsewhere, dirs.base)
  await assert.rejects(run(), /private setup/)
  assert.deepEqual(readdirSync(elsewhere), [])
  rmSync(dirs.base)
  mkdirSync(dirs.base)
  chmodSync(dirs.base, 0o755)
  await assert.rejects(run(), /private setup/)
  chmodSync(dirs.base, 0o700)
  const lock = join(dirs.dir, ".installing")
  mkdirSync(lock, { recursive: true, mode: 0o700 })
  await assert.rejects(run(), /Another setup/)
  assert(existsSync(lock))
  assert.deepEqual(calls, [])
  rmSync(lock, { recursive: true })
  install.installPackages = async () => {}
  await assert.rejects(run(), /SDK is incomplete/)
  assert(!existsSync(lock))
})

test("cancelling an SDK installation releases its lock and skips later downloads", async () => {
  const { install, run, calls, controller, dirs } = fixture("macos-hvf")
  install.bootstrap = async (_id, part) => { calls.push(part); controller.abort() }
  await assert.rejects(run(), /abort/i)
  assert.deepEqual(calls, ["python"])
  assert(!existsSync(join(dirs.dir, ".installing")))
})

test("operator opt-in is scoped to the launch and refuses a conflicting setting", { skip: !emulatorId() }, () => {
  const env: NodeJS.ProcessEnv = {}
  operatorBackend(false, env)
  assert.deepEqual({ ...env }, { QA_ANDROID_BACKEND: emulatorId() })
  operatorBackend(true, env)
  assert.equal(env.QA_WORKBENCH_APK_IMPORT, "1")
  assert.throws(() => operatorBackend(true, { QA_ANDROID_BACKEND: "disabled" }), /conflicting/)
  assert.throws(() => operatorBackend(true, { QA_WORKBENCH_APK_IMPORT: "0" }), /disabled/)
})

test("refuse an invalid launcher before any installation", () => {
  const home = realpathSync(mkdtempSync(join(temp, "invalid-")))
  const env = { HOME: home, PATH: "/usr/bin:/bin", QA_ANDROID_BACKEND: "disabled" }
  for (const [args, problem] of [
    [["--android", "--install", "--port", "65536"], /Invalid port/],
    [["--install"], /--android --install/],
    [["--android", "--install"], /conflicting|unsupported|requires|use.+Linux/i],
  ] as const) {
    const result = spawnSync(process.execPath, [join(root, "src/cli.ts"), "ui", ...args], { env, encoding: "utf8", timeout: 15_000 })
    assert.equal(result.status, 2, result.stderr)
    assert.match(result.stderr, problem)
    assert(!existsSync(join(home, ".qa-workbench-tools")))
  }
})

test("the private launcher works without an SDK, installs nothing and exposes uploads only by request",
  { skip: !emulatorId(), timeout: 45_000 }, async (t) => {
    const browser = await launch()
    t.after(() => browser.close())
    const home = realpathSync(mkdtempSync(join(temp, "operator-")))
    const cli = join(root, "src/cli.ts")
    const env = { HOME: home, PATH: "/usr/bin:/bin", QA_WORKBENCH_HOME: join(home, "qa") }
    for (const args of [["ui", "--install"], ["android", "doctor", "--install"], ["android", "setup", "--apk", "a.apk"]]) {
      const failed = spawnSync(process.execPath, [cli, ...args, "--json"], { env, encoding: "utf8", timeout: 10000 })
      assert.equal(failed.status, 2, failed.stderr)
    }
    for (const mode of [[], ["--android"]]) {
      const child = spawn(process.execPath, [cli, "ui", ...mode, "--port", "0", "--json"], { env })
      const done = once(child, "exit")
      try {
        const input = createInterface({ input: child.stdout })
        const [line] = await once(input, "line", { signal: AbortSignal.timeout(10_000) })
        const { url } = JSON.parse(line)
        assert.equal(new URL(url).hostname, "127.0.0.1")
        const page = await browser.newPage()
        const request = page.waitForResponse((response) => response.url() === url + "/api/android/apps", { timeout: 8000 })
        await page.goto(url + "/#runs/android")
        const response = await request
        assert(response.ok())
        const { host, apkImport } = await response.json() as { host: { enabled: boolean }; apkImport?: boolean }
        await page.close()
        assert.equal(!!apkImport, !!mode.length)
        assert.equal(host.enabled, !!mode.length || emulatorId() === "linux-kvm")
        assert(!existsSync(join(home, ".qa-workbench-tools")))
      } finally {
        child.kill()
        await done
      }
    }
  })
