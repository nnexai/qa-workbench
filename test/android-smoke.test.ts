import { temp } from "./support.ts"
import assert from "node:assert/strict"
import { spawn, spawnSync } from "node:child_process"
import { once } from "node:events"
import { accessSync, constants, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, writeFileSync } from "node:fs"
import { dirname, join } from "node:path"
import { test } from "node:test"
import { setTimeout as delay } from "node:timers/promises"
import { PNG } from "pngjs"
import { smoke, smokeJourney } from "../src/android/smoke.ts"
import { stepTitle, type Observation } from "../src/android/spec.ts"
import { root } from "../src/local.ts"
import { InputError } from "../src/model.ts"
import { simulatedPhone } from "./phone-suite-fixture.ts"

type Host = NonNullable<Parameters<typeof smoke>[2]>
const png = (blank = false) => {
  const image = new PNG({ width: 540, height: 1140 })
  image.data.fill(255)
  if (!blank) image.data[4000] = 0
  return PNG.sync.write(image)
}
const [screen, empty] = [png(), png(true)]
const steps = smokeJourney.steps
const name = (index: number) => "0" + (index + 1) + ".png"

function fake(change: (seen: Observation[], output: string) => string | void = () => {}, extra: Partial<Host> = {}) {
  const calls: string[] = []
  let folder = ""
  const host: Host = {
    doctor: async () => ({ ok: true, emulator: undefined, issues: [] }),
    async build(dir) {
      calls.push("build")
      folder = dir
      writeFileSync(join(dir, "list.apk"), "apk")
      return join(dir, "list.apk")
    },
    async run({ apk, output, journey }) {
      calls.push("run")
      assert.equal(readFileSync(apk, "utf8"), "apk")
      assert.equal(dirname(output), folder)
      assert.equal(journey, smokeJourney)
      const observations = steps.map((step, index): Observation => {
        // The app window may not have drawn yet right after a reboot.
        writeFileSync(join(output, name(index)), step.action === "relaunch" ? empty : screen)
        return { index, title: stepTitle(step), status: "pass", reason: "Seen.", image: name(index) }
      })
      const error = change(observations, output)
      return { observations, ...(error && { error }) }
    },
    ...extra,
  }
  const run = async (signal = new AbortController().signal) => {
    const result = await smoke(signal, undefined, host)
    assert(!folder || !existsSync(folder), "private files are removed")
    assert(!folder || !JSON.stringify(result).includes(folder), "no private path is shown")
    return result
  }
  return { run, calls }
}

test("the smoke journey matches the bundled sample and checks a label after its reboot", () => {
  const source = readFileSync(join(root, "examples/android/list/MainActivity.java"), "utf8")
  for (const text of ["Parcels", "Nothing opened", "Opened ", "Parcel "]) assert(source.includes('"' + text), text)
  const reboot = steps.findIndex((s) => s.action === "relaunch")
  assert(steps.slice(0, reboot).some((s) => s.action === "tap"))
  assert(steps.slice(reboot).some((s) => s.action === "visible" && s.label === "Parcels"))
})

test("doctor problems build and start nothing", async () => {
  const { run, calls } = fake(undefined, { doctor: async () => ({ ok: false, emulator: undefined, issues: ["Enable KVM."] }) })
  const result = await run()
  assert.equal(result.ok, false)
  assert.equal(result.smoke.status, "not-run")
  assert.deepEqual(result.issues, ["Enable KVM."])
  assert.deepEqual(calls, [])
})

test("only complete, intact evidence for every step passes", async () => {
  const good = await fake().run()
  assert.equal(good.ok, true)
  assert.equal(good.smoke.status, "pass")
  assert.equal(good.smoke.steps?.length, steps.length)
  const cases: [string, RegExp, Parameters<typeof fake>[0]][] = [
    ["inconclusive", /complete evidence/, (seen) => { seen.pop() }],
    ["inconclusive", /complete evidence/, (seen) => { seen.length = 0 }],
    ["inconclusive", /complete evidence/, (seen) => { seen.push(seen[0]!) }],
    ["inconclusive", /complete evidence/, (seen) => { seen[2]!.title = "Other" }],
    ["inconclusive", /complete evidence/, (seen) => { seen[1]!.index = 4 }],
    ["inconclusive", /complete evidence/, (seen) => { delete seen[3]!.image }],
    ["inconclusive", /complete evidence/, (_, output) => writeFileSync(join(output, "07.png"), screen)],
    ["inconclusive", /private smoke files/, (_, output) => writeFileSync(join(output, name(5)), "broken")],
    ["inconclusive", /blank screenshot/, (_, output) => writeFileSync(join(output, name(5)), empty)],
    ["inconclusive", /did not finish starting/, (seen) => { seen.length = 0; return "The emulator did not finish starting." }],
    ["inconclusive", /stopped/, () => "The virtual phone stopped."],
    ["fail", /^Step 5: Not shown\.$/, (seen) => { seen.length = 5; Object.assign(seen[4]!, { status: "fail", reason: "Not shown." }) }],
  ]
  for (const [status, reason, change] of cases) {
    const result = await fake(change).run()
    assert.equal(result.ok, false, String(change))
    assert.equal(result.smoke.status, status, String(change))
    assert.match(result.smoke.reason!, reason)
  }
})

test("a failed build, unexpected error or cancellation never passes or starts a phone", async () => {
  const failed = fake(undefined, { build: async () => { throw new InputError("Could not build.") } })
  assert.equal((await failed.run()).smoke.reason, "Could not build.")
  const broken = fake(undefined, { build: async (dir) => { throw new Error("ENOSPC " + dir) } })
  const { smoke: hidden } = await broken.run()
  assert.equal(hidden.status, "inconclusive")
  assert(!hidden.reason!.includes("ENOSPC"))
  assert.deepEqual([...failed.calls, ...broken.calls], [])

  const early = fake()
  assert.equal((await early.run(AbortSignal.abort())).smoke.status, "cancelled")
  assert.deepEqual(early.calls, [])
  const controller = new AbortController()
  const checking = new AbortController()
  const during = fake(undefined, { doctor: async () => {
    checking.abort()
    return { ok: false, emulator: undefined, issues: ["The Android setup check was cancelled."] }
  } })
  assert.equal((await during.run(checking.signal)).smoke.status, "cancelled")
  assert.deepEqual(during.calls, [])
  const late = await fake(() => controller.abort()).run(controller.signal)
  assert.equal(late.ok, false)
  assert.equal(late.smoke.status, "cancelled")
})

// The real command, build script, namespaces and event protocol run below. Only
// the SDK, the JDK and the phone behind them are small local scripts.
const ready = (() => {
  try {
    accessSync("/dev/kvm", constants.R_OK | constants.W_OK)
    return process.platform === "linux" && process.arch === "x64" &&
      spawnSync("bwrap", ["--unshare-all", "--ro-bind", "/", "/", "true"]).status === 0
  } catch {
    return false
  }
})()

function fakeSdk(signer = "", app = "") {
  simulatedPhone()
  const put = (path: string, body: string) => {
    mkdirSync(dirname(join(temp, path)), { recursive: true })
    writeFileSync(join(temp, path), body, { mode: 0o755 })
  }
  for (const jar of ["d8.jar", "apksigner.jar"]) put("sdk/build-tools/35.0.0/lib/" + jar, "jar")
  put("sdk/build-tools/35.0.0/aapt2", `#!/bin/sh
case "$1" in dump) cat /app.apk ;; compile) : >res.zip ;; *) : >base.apk ;; esac`)
  put("jdk/bin/javac", "#!/bin/sh\n: >build/Main.class\n")
  // The finished APK carries any caller variable that reached the build.
  put("jdk/bin/java", `#!/bin/sh
echo "tool log $PWD" >&2
case "$*" in *D8*) : >classes.dex; exit ;; esac
${signer}
while [ "$1" != --out ]; do shift; done
{ echo "package: name='org.qa.list' versionCode='1' versionName='1.0'"
echo "launchable-activity: name='org.qa.list.MainActivity'"; env | grep LEAK; echo "${app}"; } >"$2"; exit 0`)
  const script = join(temp, "sdk/emulator/phone.py")
  writeFileSync(script, readFileSync(script, "utf8")
    .replace('step["label"] == "Hold"', '"HOLD" in apk')
    .replace("breaks \" + step[\"label\"]", "LEAK\" + \"\"")
    .replace("(b\"\\0\" + color * 540) * 1140", "(b\"\\0\" + color * 539 + b\"abc\") * 1140"))
}

function command() {
  const scratch = mkdtempSync(join(temp, "scratch-"))
  const home = join(scratch, "workspace")
  // Node 22 announces its built-in SQLite module on stderr. Keep the
  // assertion below strict about output from Workbench and the SDK.
  const child = spawn(process.execPath, ["--disable-warning=ExperimentalWarning", join(root, "src/cli.ts"),
    "android", "doctor", "--smoke", "--json"], {
    env: { ...process.env, TMPDIR: scratch, QA_WORKBENCH_HOME: home, QA_ANDROID_BACKEND: "", LEAK_TOKEN: "secret" },
  })
  let [out, err] = ["", ""]
  child.stdout.on("data", (chunk) => { out += chunk })
  child.stderr.on("data", (chunk) => { err += chunk })
  const ended = once(child, "close").then(([code]) => {
    assert.equal(err, "")
    assert.deepEqual(readdirSync(scratch), [], "nothing is left or registered")
    for (const text of [scratch, "tool log", "secret"]) assert(!out.includes(text), text)
    return { code, value: JSON.parse(out) }
  })
  return { child, scratch, ended }
}
const options = { skip: !ready && "KVM or bubblewrap is unavailable", timeout: 60_000 }

test("the command builds the bundled sample, runs it once and leaves nothing behind", options, async () => {
  fakeSdk()
  const { code, value } = await command().ended
  assert.equal(value.smoke.status, "pass", JSON.stringify(value))
  assert.equal(code, 0)
  assert.equal(value.ok, true)
  assert.deepEqual(value.smoke.steps.map((s: { status: string }) => s.status), steps.map(() => "pass"))
})

test("a failing build exits 2 without its tool output", options, async () => {
  fakeSdk("exit 9")
  const { code, value } = await command().ended
  assert.equal(code, 2)
  assert.match(value.smoke.reason, /Could not build the bundled sample/)
  assert.match(value.smoke.reason, /bash examples\/android\/list\/build\.sh sample\.apk from the checkout/)
  assert.equal(value.smoke.steps, undefined)
})

// Wait for the fake signer to start inside the build, or the plan of the
// phone itself. The build's private temporary folder can have any name.
const waitCommand = "sleep 47." + process.pid
for (const [stage, file, ...sdk] of [
  ["build", /\/signer-ready$/, ": > /out/signer-ready\n" + waitCommand],
  ["phone", /qa-phone-\w+\/passwd$/, "", "HOLD"],
] as const)
  test("Ctrl+C during the " + stage + " stops it, cleans up and exits 130", options, async () => {
    fakeSdk(...sdk)
    const { child, scratch, ended } = command()
    const started = () => readdirSync(scratch, { recursive: true }).some((f) => file.test(String(f)))
    while (!started() && child.exitCode === null) await delay(20)
    await delay(300)
    child.kill("SIGINT")
    const { code, value } = await ended
    assert.equal(code, 130)
    assert.equal(value.ok, false)
    assert.equal(value.smoke.status, "cancelled")
    assert.equal(Boolean(value.smoke.steps), stage === "phone")
    assert.notEqual(spawnSync("pgrep", ["-f", "^" + waitCommand + "$|" + scratch]).status, 0, "no process survives")
  })

test("a host that is not enabled exits 2 before any build, and plain doctor has no smoke result", () => {
  const run = (...args: string[]) => {
    const result = spawnSync(process.execPath, [join(root, "src/cli.ts"), "android", "doctor", ...args], {
      encoding: "utf8", env: { ...process.env, QA_ANDROID_BACKEND: "not-this-host" },
    })
    return { code: result.status, value: result.stdout && JSON.parse(result.stdout) }
  }
  const smoked = run("--smoke")
  assert.equal(smoked.code, 2)
  assert.equal(smoked.value.smoke.status, "not-run")
  const plain = run()
  assert.equal(plain.code, 2)
  assert.equal(plain.value.smoke, undefined)
  assert.deepEqual(plain.value.issues, smoked.value.issues)
  assert.equal(run("--smoke", "--apk", "mine.apk").code, 2)
})

test("Android help names the smoke check, both hosts and every phone address", () => {
  const { stdout } = spawnSync(process.execPath, [join(root, "src/cli.ts"), "android", "--help"], { encoding: "utf8" })
  for (const text of ["doctor [--smoke]", "QA_ANDROID_BACKEND=macos-hvf", "KVM", "http://127.0.0.1:18765/qa-data",
    "http://10.0.2.2:18765/qa-data", "http://127.0.0.1:18766", "docs/android-native.md"]) assert(stdout.includes(text), text)
})
