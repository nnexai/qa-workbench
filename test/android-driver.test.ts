import { temp } from "./support.ts"
import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import {
  linkSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  statSync,
  symlinkSync,
  truncateSync,
  writeFileSync,
} from "node:fs"
import { join } from "node:path"
import { test } from "node:test"
import { inspectApk, runJourney, snapshotApk } from "../src/android/driver.ts"
import { journeySchema, stepTitle } from "../src/android/spec.ts"
import { root } from "../src/local.ts"
import { InputError } from "../src/model.ts"

const example = journeySchema.parse(
  JSON.parse(readFileSync(join(root, "examples/android/timekeeper.json"), "utf8")),
)
const final = { action: "visible", label: "Welcome" }
const journey = (step: unknown) => ({ ...example, steps: [step, final] })

test("Android journeys end with an assertion and have no device, command or file fields", () => {
  for (const value of [
    { ...example, package: "com.example;exit" },
    { ...example, package: "qa.workbench.inspect" },
    { ...example, apk: "custom.apk" },
    { ...example, serial: "emulator-5554" },
    { ...example, steps: [] },
    { ...example, steps: [{ action: "tap", label: "Save" }] },
    { ...example, steps: Array(25).fill(final) },
    journey({ action: "shell", command: "true" }),
    journey({ action: "tap", label: "OK", x: 123 }),
    journey({ action: "tap", label: "OK", id: "ok" }),
    journey({ action: "tap", id: "other.app:id/no" }),
    journey({ action: "visible", label: "  " }),
    journey({ action: "visible", label: "a\nb" }),
    journey({ action: "visible", id: "title", timeoutMs: 30001 }),
    journey({ action: "visible", id: "title", timeoutMs: 0 }),
    journey({ action: "type", text: "ok; exit" }),
    journey({ action: "type", text: "test%sunsafe" }),
    journey({ action: "type", text: "x".repeat(65) }),
    journey({ action: "permission", choice: "all" }),
  ])
    assert.equal(journeySchema.safeParse(value).success, false, JSON.stringify(value))
  for (const step of [
    { action: "type", text: "Example 2.3" },
    { action: "permission", choice: "deny" },
    { action: "back" },
    { action: "visible", id: "saved_item", timeoutMs: 500 },
    { action: "tap", label: "Öffnen" },
  ])
    assert.ok(journeySchema.safeParse(journey(step)).success)
  assert.equal(stepTitle({ action: "type", text: "SomeText" }), "Enter synthetic text")
})

test("APK input rejects links, empty files, special files and oversized builds before starting the SDK", async () => {
  const dir = mkdtempSync(join(temp, "invalid-apk-"))
  const file = join(dir, "private-name.apk")
  writeFileSync(file, "")
  const invalid = async (path: string) => {
    await assert.rejects(inspectApk(path), (error: unknown) => {
      assert.ok(error instanceof InputError)
      assert.doesNotMatch(error.message, /private-name/)
      return true
    })
  }
  await invalid(file)
  await invalid(dir)
  if (process.platform !== "linux") return
  await invalid("/dev/null")
  truncateSync(file, 160 * 1024 ** 2 + 1)
  await invalid(file)
  truncateSync(file, 128)
  symlinkSync(file, file + ".link")
  await invalid(file + ".link")
  linkSync(file, file + ".hard")
  await invalid(file)
})

test("APK registration snapshots the actual bytes privately and never replaces an existing destination", async () => {
  const dir = mkdtempSync(join(temp, "snapshot-"))
  const source = join(dir, "source.apk")
  const dest = join(dir, "private.apk")
  writeFileSync(source, "abc")
  assert.deepEqual(await snapshotApk(source, dest), {
    size: 3,
    sha256: "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad",
  })
  writeFileSync(source, "different")
  await assert.rejects(snapshotApk(source, dest), InputError)
  assert.equal(readFileSync(dest, "utf8"), "abc")
  if (process.platform === "linux") assert.equal(statSync(dest).mode & 0o777, 0o600)
})

test("Cancellation and invalid setup produce no observations and cannot overwrite earlier proof", async () => {
  const output = mkdtempSync(join(temp, "android-output-"))
  const options = { output, apk: join(temp, "not-present.apk"), journey: example }
  const stopped = await runJourney({ ...options, signal: AbortSignal.abort() })
  assert.match(stopped.error!, /cancelled/i)
  assert.deepEqual(stopped.observations, [])
  const bad = await runJourney({ ...options, journey: { ...example, steps: [] } })
  assert.match(bad.error!, /journey/i)
  assert.deepEqual(bad.observations, [])
  writeFileSync(join(output, "01.png"), "original")
  const result = await runJourney(options)
  assert.match(result.error!, /empty/)
  assert.deepEqual(result.observations, [])
  assert.deepEqual(readdirSync(output), ["01.png"])
  assert.equal(readFileSync(join(output, "01.png"), "utf8"), "original")
})

test(
  "Only a complete foreground app can support a measurement or tap",
  { skip: process.platform !== "linux" },
  () => {
    const script = String.raw`
import runpy, subprocess, types, shlex
d = runpy.run_path("src/android/device/check.py")
g = d["run"].__globals__
app, other = "example.app", "other.app"
node = dict(pkg=app, text="", desc="Example\nCount 1", id=app+":id/title",
            enabled=True, focused=False, editable=False, bounds=[20, 40, 100, 120])
step = dict(action="tap", label="Example", timeoutMs=500)
assert d["matches"](node,step,app)
assert d["matches"](node,dict(id="title"),app)
assert not d["matches"](node,dict(id="title"),other)
assert not d["matches"](node,dict(label="Count"),app)

times = iter(range(0,100000,100))
commands = []
g.update(time=types.SimpleNamespace(monotonic=lambda: next(times)/1000, sleep=lambda _: None),
         shell=lambda *args: commands.append(args), inspect=lambda: (app,[node]))
perform = lambda s: d["perform"](app,s)
def rejects(category,s):
    count = len(commands)
    try: perform(s)
    except d[category]: pass
    else: raise AssertionError("Unexpected success")
    assert len(commands) == count

perform(step)
assert commands == [("input","tap","60","80")]
g["inspect"] = lambda: (app, [node,node])
rejects("Unavailable", step)
g["inspect"] = lambda: (app, [dict(node,enabled=False)])
rejects("Mismatch", step)
g["inspect"] = lambda: (app, [dict(node,bounds=[0,10,700,25])])
rejects("Unavailable", step)
g["inspect"] = lambda: (other, [node])
rejects("Mismatch", step)
g["inspect"] = lambda: (None, [])
rejects("Unavailable", step)
g["inspect"] = lambda: (app,[node])
rejects("Unavailable", dict(action="type", text="BenchClock"))
rejects("Mismatch", dict(action="visible",label="missing",timeoutMs=500))
g["inspect"] = lambda: (app,[dict(node,focused=True,editable=True)])
rejects("Unavailable", dict(action="type",text="unsafe; command"))
g["inspect"] = lambda: ("com.google.android.permissioncontroller", [node])
rejects("Unavailable", step)
assert len(commands) == 1

# Test the real shell wrapper without launching a device or host ADB.
captured = []
g["adb"] = lambda *args,**kw: captured.append(args)
d["shell"]("am","start","-n","test.app/test.app.Main$Nested")
assert captured[0][0] == "shell"
assert shlex.split(captured[0][1]) == ["am","start","-n","test.app/test.app.Main$Nested"]
assert "'test.app/test.app.Main$Nested'" in captured[0][1]
`
    const p = spawnSync("python3", ["-ISB", "-c", script], { cwd: root, encoding: "utf8", timeout: 5000 })
    assert.equal(p.status, 0, p.stderr)
  },
)

test(
  "Permission prompts are tied to the app's task and service restarts invalidate a result",
  { skip: process.platform !== "linux" },
  () => {
    const script = String.raw`
import runpy, subprocess, types
d = runpy.run_path("src/android/device/check.py")
g = d["run"].__globals__
controller = "com.google.android.permissioncontroller"
app = "org.example.notes"
button = dict(id="com.android.permissioncontroller:id/permission_allow_button", enabled=True,
              bounds=[1, 2, 45, 80])
request = dict(action="permission",choice="allow",optional=True)
events, sent = [], []
stack = "* Hist  #1: ActivityRecord{123 u0 "+controller+"/.Dialog t5}\n"
def shell(*args):
    if args[0] == "dumpsys": return stack
    sent.append(args)
g.update(shell=shell, inspect=lambda: (controller,[button]), time=types.SimpleNamespace(
         monotonic=lambda: 0,sleep=lambda _: None))
for suffix in ["", "* Hist  #0: ActivityRecord{124 u0 org.other.app/.Main t5}",
               "* Hist  #0: ActivityRecord{125 u0 "+app+"/.Main t9}"]:
    stack = stack.splitlines()[0]+"\n"+suffix
    try: d["perform"](app,request)
    except d["Unavailable"]: pass
    else: raise AssertionError("Unrelated permission accepted")
assert not sent
stack = stack.splitlines()[0]+"\n* Hist  #0: ActivityRecord{126 u0 "+app+"/.Main t5}"
d["perform"](app,request)
assert sent == [("input","tap","23","41")]

# The controller can be visible for several seconds before its buttons
# are accessible. Only a stable, unobstructed app can skip a prompt.
clock = [0]
def advance(seconds):
    clock[0]+=seconds
g["time"]=types.SimpleNamespace(monotonic=lambda:clock[0], sleep=advance)
g["inspect"]=lambda: (controller, [button] if clock[0] >= 4 else [])
d["perform"](app,request)
assert len(sent)==2 and clock[0]>=4
g["inspect"]=lambda: (app,[button])
d["perform"](app,request)
assert len(sent)==2

# The launcher's internal wait can end on a debug splash. A timeout by
# itself proves nothing, so require a readable app before accepting it.
g["shell"]=lambda *args,**kw: "Status: timeout"
g["inspect"]=lambda: ("other.app",[button])
try: d["launch"](app,app+".Main")
except d["Unavailable"]: pass
else: raise AssertionError("A different foreground app was accepted")
g["inspect"]=lambda: (app,[dict(text="Home",desc="",id="")])
d["launch"](app,app+".Main")

# A stale getprop or an unchanged boot ID is never evidence of a relaunch.
g["shell"]=lambda *args,**kw: "1" if args[0]=="getprop" else "1a15bc00-1e4d-45cd-aa65-a47f4f41150b"
g["adb"]=lambda *args: None
try: d["restart"]()
except d["Unavailable"]: pass
else: raise AssertionError("A stale boot was accepted")

# The phone may report "boot completed" before user storage is ready.
# Check for a single new, stable boot both before and after the unlock.
boot1, boot2 = "a"*36, "b"*36
for fail_unlock in [True,False]:
    boots = iter([boot1,boot1,boot2,boot2,boot2,boot2])
    locks = iter(["RUNNING_LOCKED","RUNNING_UNLOCKED","RUNNING_UNLOCKED"])
    displays = iter(["5 6", "5 6", "7 8" if fail_unlock else "5 6"])
    def starting(*args, **kw):
        if args[0]=="getprop": return "1"
        if args[0]=="cat": return next(boots)
        if args==("am","get-started-user-state","0"): return next(locks)
        if args[0]=="pidof": return next(displays)
        assert args==("input","keyevent","82") and next(locks,None) is None
    g["shell"]=starting
    try: assert d["restart"]()==["5","6"] and not fail_unlock
    except d["Unavailable"] as exc: assert fail_unlock and "unlocking" in str(exc)

def fail(*args):
    raise d["Mismatch"]("Missing control")
plan = dict(package=app,activity=app+".Main",steps=[dict(action="tap"),dict(action="visible")])
old = ["100","101"]
for last in [old, ["100","102"]]:
    services = iter([old,old,last])
    g.update(services=lambda:next(services), perform=fail, launch=lambda *args:None,
             report=lambda **kw:events.append(kw),snapshot=lambda:"proof")
    events.clear()
    d["run"](plan)
    assert len(events)==3 and events[0]==dict(index=0,started=True) and events[-1]==dict(done=True)
    assert events[1]["status"] == ("fail" if old==last else "inconclusive")
    assert events[1]["png"]=="proof"

# A failed deliberate reboot already invalidates the run. Comparing
# pre-reboot PIDs again must not erase the more useful diagnosis.
def incomplete():
    raise d["Unavailable"]("Could not confirm the new boot.")
events.clear()
services=iter([old,old])
g.update(restart=incomplete,target=lambda *args:None)
d["run"](dict(plan, steps=[dict(action="relaunch")]))
assert events[1]["status"]=="inconclusive" and events[1]["reason"]=="Could not confirm the new boot."
`
    const p = spawnSync("python3", ["-ISB", "-c", script], { cwd: root, encoding: "utf8", timeout: 5000 })
    assert.equal(p.status, 0, p.stderr)
  },
)

// Opt in with an absolute path to the standalone test build. The standard
// test suite uses fixture data only and never boots an emulator.
const installed = process.env.QA_TEST_TIMEKEEPER_APK
if (installed)
  test(
    "The Timekeeper APK retains a running project across a fresh boot",
    { timeout: 660_000 },
    async (t) => {
      const output = mkdtempSync(join(temp, "phone-"))
      const info = await inspectApk(installed)
      assert.equal(info.package, example.package)
      const options = { apk: installed, journey: example, output, signal: t.signal }
      const stale = await runJourney({ ...options, sha256: "0".repeat(64) })
      assert.match(stale.error!, /changed/)
      assert.deepEqual(stale.observations, [])
      const wrong = await runJourney({ ...options, journey: { ...example, package: "org.example.other" } })
      assert.match(wrong.error!, /application ID/)
      assert.deepEqual(wrong.observations, [])
      const result = await runJourney({ ...options, sha256: info.sha256 })
      assert.equal(result.error, undefined)
      assert.equal(
        result.observations.length,
        example.steps.length,
        JSON.stringify(result.observations.at(-1)),
      )
      for (const [index, o] of result.observations.entries()) {
        assert.equal(o.status, "pass", o.reason)
        assert.equal(o.index, index)
        assert.equal(o.image, String(index + 1).padStart(2, "0") + ".png")
        const screen = readFileSync(join(output, o.image))
        assert.equal(screen.readUInt32BE(16), 540)
        assert.equal(screen.readUInt32BE(20), 1140)
      }
      assert.equal(readdirSync(output).length, example.steps.length)
    },
  )
