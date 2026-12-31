import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { test } from "node:test"
import { exploration } from "../src/android/explore-agent.ts"
import { root } from "../src/local.ts"
import { python } from "./python-fixture.ts"

const skip = !python && "needs Python 3.9 or later"
const app = "com.example.timer"

// A pretend phone below check.py's adb calls. Time is simulated.
const fixture = String.raw`
import base64, json, runpy, shlex, subprocess, sys, types
s, app = json.loads(sys.argv[1]), "com.example.timer"
g = runpy.run_path(sys.argv[2] + "/src/android/device/check.py")["run"].__globals__
clock, screen, asked = 0, s["screen"], 0

def sleep(seconds):
    global clock
    clock += seconds

def leave():
    global screen
    screen = None

def restart():
    leave()
    return ["100", "101"]

def adb(*args, timeout=16):
    global asked
    assert args[0] == "shell" and len(args) == 2, args
    command = shlex.split(args[1])
    if command[0] == "pidof":
        return "100 101"
    if command[:2] == ["am", "start"]:
        return "Status: ok"
    if command == ["input", "keyevent", "KEYCODE_BACK"]:
        return leave()
    if command[:2] == ["am", "instrument"]:
        if not screen:
            return "INSTRUMENTATION_CODE: 0"
        node = dict(pkg=screen[0], text=screen[1], desc="", id="", enabled=True, focused=False, editable=False,
                    bounds=[0, 0, 540, 1140])
        fields = dict(owner=screen[0], nodes=json.dumps([node]), covers="[]", webs="[]")
        return "\n".join(["INSTRUMENTATION_STATUS: " + k + "=" + base64.b64encode(v.encode()).decode()
                          for k, v in fields.items()] + ["INSTRUMENTATION_CODE: -1"])
    assert command == ["dumpsys", "activity", "exit-info", app] and timeout <= 5, command
    asked += 1
    problem = s.get("problem")
    if problem == "timeout": raise subprocess.TimeoutExpired("PRIVATE", timeout, output="PRIVATE")
    if problem == "refused": raise subprocess.CalledProcessError(1, "PRIVATE", output="PRIVATE")
    if problem == "stopped": raise OSError("PRIVATE")
    if problem == "encoding": b"\xff".decode("utf-8")
    if problem == "size": raise g["Unavailable"]("PRIVATE")
    return s["exits"]

g.update(adb=adb, restart=restart, snapshot=lambda: "proof",
         time=types.SimpleNamespace(monotonic=lambda: clock, sleep=sleep))
phone = None
if s.get("abi"):
    import io, zipfile
    apk = io.BytesIO()
    if "libs" in s:
        with zipfile.ZipFile(apk, "w") as z:
            for entry in s["libs"]:
                z.writestr("lib/" + entry, b"PRIVATE")
    phone = types.SimpleNamespace(abi=s["abi"], apk=apk, stage=None)
plan = dict(package=app, activity=app + ".Main", steps=s["steps"])
if s.get("discover"):
    plan["explore"] = {"limit": 1}
g["run"](plan, phone)
print(asked, file=sys.stderr)
`

type Scenario = {
  exits?: string
  screen?: [string, string]
  steps?: object[]
  problem?: string
  abi?: string
  libs?: string[]
  discover?: boolean
}

function launch({ exits = "", screen, steps = [{ action: "visible", label: "Home" }], ...extra }: Scenario) {
  const input = JSON.stringify({ exits, screen: screen ?? null, steps, ...extra })
  const p = spawnSync(python, ["-ISBc", fixture, input, root], { encoding: "utf8", timeout: 10_000 })
  assert.equal(p.status, 0, p.stderr)
  assert.doesNotMatch(p.stdout, /PRIVATE|com\.example|other\.app/)
  const frames = p.stdout.trim().split("\n").map((line) => JSON.parse(line))
  assert.deepEqual(frames.at(-1), { done: true })
  return { results: frames.filter((f) => f.status || f.stopped), asked: Number(p.stderr) }
}

const header = `ACTIVITY MANAGER PROCESS EXIT INFO (dumpsys activity exit-info)
Last Timestamp of Persistence Into Persistent Storage: 2026-12-31 09:20:00.000
  package: ${app}
    Historical Process Exit for uid=10038
`
const record = (reason: string, { n = 0, process = app, user = 0, description = "PRIVATE" } = {}) =>
  `        ApplicationExitInfo #${n}:
          timestamp=2026-12-31 09:20:31.770 pid=3707 realUid=10038 packageUid=10038 definingUid=10038 user=${user}
          process=${process} reason=${reason} subreason=0 (UNKNOWN) status=0
          importance=100 pss=0.00 rss=0.00 description=${description} state=empty trace=null
`
const crash = "4 (APP CRASH(EXCEPTION))"
const crashed = "Android reported that the app crashed during launch. Check the build and its native libraries."
const generic = "Android did not confirm that the tested app reached the foreground."
const unreadable = "The app is in the foreground but showed no readable controls. " +
  "It may still be loading or have no accessibility labels."

function explains(scenario: Scenario, reason: string, asked = 1) {
  assert.deepEqual(launch(scenario), {
    results: [{ index: 0, status: "inconclusive", reason, png: "proof" }], asked,
  }, JSON.stringify(scenario))
}

test("A failed first launch gives Android's reason in fixed words and stays inconclusive", { skip }, () => {
  for (const [code, reason] of [
    [crash, crashed],
    ["5 (APP CRASH(NATIVE))", crashed],
    ["6 (ANR)", "Android reported that the app stopped responding during launch."],
    ["3 (LOW_MEMORY)", "Android reported that it closed the app during launch because memory was low."],
  ] as const) explains({ exits: header + record(code) }, reason)
  explains({ exits: header + record(crash), screen: ["other.app", "Home"] }, crashed)
})

test("A mixed Flutter APK points to the missing engine only after a launch crash", { skip }, () => {
  const exits = header + record(crash)
  for (const [abi, other] of [["arm64-v8a", "x86_64"], ["x86_64", "arm64-v8a"]] as const) {
    const libs = [abi + "/libPRIVATE.so", other + "/libflutter.so"]
    const input = { abi, exits, libs }
    explains(input, "Android reported a launch crash. This APK includes " + abi +
      " libraries but no Flutter engine for that architecture. Use a universal Flutter APK or a build with " +
      abi + " libflutter.so.")
    explains({ ...input, libs: [...libs, abi + "/libflutter.so"] }, crashed)
    explains({ ...input, libs: [other + "/libflutter.so"] }, crashed)
    explains({ ...input, libs: [abi + "/libPRIVATE.so"] }, crashed)
    explains({ abi, exits }, crashed)
    explains({ ...input, exits: "" }, generic)
    assert.equal(launch({ ...input, screen: [app, "Home"] }).results[0].status, "pass")
  }
})

test("Discovery explains a launch failure before calling a model or proposing any route", { skip }, () => {
  const exits = header + record(crash)
  for (const [scenario, code, message] of [
    [{ exits }, "crash", /crash/],
    [{ exits: header + record("3 (LOW_MEMORY)") }, "memory", /memory/],
    [{ exits: header + record("6 (ANR)") }, "unresponsive", /responding/],
    [{ exits, screen: [app, ""] }, "unreadable", /readable/],
    [{ exits, abi: "arm64-v8a", libs: ["arm64-v8a/libPRIVATE.so", "x86_64/libflutter.so"] },
      "flutter-arm64-v8a", /arm64-v8a/],
    [{ exits, abi: "x86_64", libs: ["x86_64/libPRIVATE.so", "arm64-v8a/libflutter.so"] },
      "flutter-x86_64", /x86_64/],
  ] as [Scenario, string, RegExp][]) {
    const { results } = launch({ ...scenario, discover: true })
    assert.deepEqual(results, [{ stopped: code }])
    const agent = exploration(1, () => assert.fail())
    agent.receive(results[0], assert.fail, assert.fail)
    assert.equal(agent.path, undefined)
    assert.match(agent.error!, message)
  }
})

test("An app in front without readable controls is not described by an earlier exit", { skip }, () => {
  const scenario: Scenario = { exits: header + record(crash), screen: [app, ""] }
  explains(scenario, unreadable, 0)
  explains({ ...scenario, steps: [{ action: "webVisible", label: "Home" }] }, unreadable, 0)
})

test("Mismatched, older, forged or malformed exit records keep the generic explanation", { skip }, () => {
  const forged = "PRIVATE\n" + record(crash)
  for (const exits of [
    "",
    header,
    "PRIVATE",
    record(crash, { process: app + ":remote" }),
    record(crash, { process: app + "2" }),
    record(crash, { process: "PRIVATE " + app }),
    record(crash, { user: 10 }),
    record(crash, { n: 1 }),
    record("10 (USER REQUESTED)") + record(crash, { n: 1 }),
    record("1 (EXIT_SELF)", { description: forged }),
    record(crash, { process: "other.app", description: forged }),
    record("PRIVATE") + record(crash),
    record("40 (APP CRASH(EXCEPTION))"),
    record("04 (APP CRASH(EXCEPTION))"),
    record("4"),
    record(crash).replace(/timestamp=\S+/, "timestamp=PRIVATE"),
    record(crash).replace("pid=3707 ", ""),
    record(crash).slice(0, 180),
  ]) explains({ exits: header + exits }, generic)
})

test("An unavailable exit report keeps the generic explanation", { skip }, () => {
  for (const problem of ["timeout", "refused", "stopped", "encoding", "size"])
    explains({ exits: header + record(crash), problem }, generic)
})

test("Exit records are never read after a successful launch, a user step or a restart", { skip }, () => {
  const scenario: Scenario = { exits: header + record(crash), screen: [app, "Home"] }
  const home = { action: "visible", label: "Home" }
  const good = launch(scenario)
  assert.deepEqual([good.results.map((r) => r.status), good.asked], [["pass"], 0])
  for (const [steps, reason] of [
    [[{ action: "back" }, home], "Android could not inspect the foreground window."],
    [[home, { action: "relaunch" }, home], generic],
    [[{ action: "relaunch" }, home], generic],
  ] as const) {
    const { results, asked } = launch({ ...scenario, steps: [...steps] })
    assert.equal(asked, 0)
    assert.equal(results.at(-1).status, "inconclusive")
    assert.equal(results.at(-1).reason, reason)
  }
})
