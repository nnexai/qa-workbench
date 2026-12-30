import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { join } from "node:path"
import { test } from "node:test"
import { root } from "../src/local.ts"

// A pretend phone below check.py's adb calls, so its real helpers are used.
// Each screen lists nodes and where a click on a node or Back leads.
const fixture = String.raw`
import base64, json, runpy, shlex, sys, types
APP, root = "org.example.app", sys.argv[2]
s = json.loads(sys.argv[1])
g = runpy.run_path(root + "/src/android/device/check.py")["run"].__globals__
explore = runpy.run_path(root + "/src/android/device/explore.py")["explore"]
clock, here, reads, clicks, offered, log = 0, s.get("start", "home"), 0, 0, None, []

def sleep(seconds):
    global clock
    clock += seconds

def nodes():
    out = []
    for i, n in enumerate(s["screens"][here]["nodes"]):
        n = {"text": n} if isinstance(n, str) else dict(n)
        if clock < n.pop("after", 0) or clock >= n.pop("until", 1e9):
            continue
        n.pop("to", 0)
        if n.pop("moving", 0):
            n["bounds"] = [0, 1000 + reads, 9, 1010 + reads]
        if n.pop("ticking", 0):
            n["text"] = "12:00:%02d" % (reads % 60)
        if n.get("id") and ":" not in n["id"]:
            n["id"] = APP + ":id/" + n["id"]
        n = {"text": "", "desc": "", "id": "", "pkg": APP, "depth": 1, "enabled": True, "editable": False,
             "focused": False, "clickable": "depth" not in n, "bounds": [10, 50 + i * 40, 500, 85 + i * 40], **n, "n": i + 2}
        out.append(n)
    return [dict(n=1, depth=0, text="", desc="", id="", pkg=APP, enabled=True, editable=False, focused=False,
                 bounds=[0, 0, 540, 1140])] + out

def go(place):
    global here
    here = place or here

def adb(*args, **_):
    global reads, clicks
    command = shlex.split(args[1])
    if command[0] == "pidof":
        return "100 102" if clicks >= s.get("crash", 99) else "100 101"
    if command[:2] == ["am", "start"]:
        return "Status: ok"
    if command == ["input", "keyevent", "KEYCODE_BACK"]:
        log.append("back")
        go(s["screens"][here].get("back", "outside"))
        return ""
    if command[:2] == ["input", "tap"]:
        assert command[2:] == ["255", "107"]
        log.append("Parcel 02")
        go("parcel")
        return ""
    assert command[:2] == ["am", "instrument"], command
    extra = {command[i + 1]: command[i + 2] for i, a in enumerate(command) if a == "-e"}
    if "act" in extra:
        assert extra["act"] == "click" and extra["pkg"] == APP
        node = next(n for n in nodes() if n["n"] == int(extra["node"]))
        assert base64.b64decode(extra["is"]).decode() == "\n".join((node["id"], node["text"], node["desc"]))
        assert extra["bounds"] == " ".join(map(str, node["bounds"]))
        if s.get("refuse"):
            fields = {"acted": s["refuse"]}
        else:
            clicks += 1
            log.append(node["text"] or node["desc"] or node["id"].split("/")[-1])
            spec = s["screens"][here]["nodes"][node["n"] - 2]
            go(spec.get("to") if isinstance(spec, dict) else None)
            fields = {"acted": "yes"}
    else:
        reads += 1
        owner = s["screens"].get(here, {}).get("owner", APP) if here != "outside" else "org.example.other"
        fields = {"owner": owner, "nodes": json.dumps(nodes() if here != "outside" else [])}
        if "covers" in extra:
            fields["covers"] = json.dumps(s.get("covers", []))
    return "\n".join(["INSTRUMENTATION_STATUS: " + k + "=" + base64.b64encode(v.encode()).decode()
                      for k, v in fields.items()] + ["INSTRUMENTATION_CODE: -1"])

def report(**record):
    global offered
    offered = record.get("choices", offered)
    print(json.dumps(record), flush=True)

class Picks:
    def readline(self, size):
        assert size == 10
        go(s.get("jump"))
        sleep(s.get("thinking", 0))
        if not s["picks"]:
            return "-1\n"
        pick = s["picks"].pop(0)
        if pick == "first":
            return "0\n"
        return str(next(i for i, c in enumerate(offered)
                        if pick in (c.get("label"), c.get("id"), c["action"]))) + "\n"

g.update(adb=adb, report=report, time=types.SimpleNamespace(monotonic=lambda: clock, sleep=sleep))
if "picks" in s:
    sys.stdin = Picks()
plan = dict(package=APP, activity=APP + ".Main", title="Find", explore=dict(limit=s.get("limit", 8)),
            steps=[dict(action="visible", **s.get("goal", {"label": "Goal"}))])
explore({**plan, **s.get("plan", {})}, g)
print(json.dumps(log), file=sys.stderr)
`

type Node = string | Record<string, unknown>
type Screens = Record<string, { nodes: Node[]; back?: string; owner?: string }>
type Choice = { action: string; label?: string; id?: string }
function run(screens: Screens, picks: string[] | undefined, more: Record<string, unknown> = {}, input = "") {
  const p = spawnSync("python3", ["-ISBc", fixture, JSON.stringify({ screens, picks, ...more }), root], {
    cwd: root, encoding: "utf8", timeout: 20_000, input,
  })
  assert.equal(p.status, 0, p.stderr)
  const frames: Record<string, unknown>[] = p.stdout.split("\n").filter(Boolean).map((line) => JSON.parse(line))
  const offers = frames.filter((f) => f.choices).map((f) => (f.choices as Choice[]).map((c) => c.label ?? c.id ?? c.action))
  return { frames, offers, end: frames.at(-1), log: JSON.parse(p.stderr) as string[], out: p.stdout }
}
const offer = (nodes: Node[], more = {}) => run({ home: { nodes } }, [], more).offers[0] ?? []
const found = { found: true }
const stopped = (code: string) => ({ stopped: code })

test("a named leaf in an enabled native list can be tapped without a per-row click action", () => {
  const list = { class: "android.widget.ListView", bounds: [0, 40, 540, 640], depth: 1 }
  const row = { text: "Parcel 02", depth: 2 }
  const check = run({ home: { nodes: [list, row] }, parcel: { nodes: ["Goal"] } }, ["first"])
  assert.deepEqual(check.end, found)
  assert.deepEqual(check.log, ["Parcel 02"])
  for (const nodes of [[list, { ...row, enabled: false }], [list, { ...row, text: "Delete" }],
    [list, row, { text: "Private", depth: 3, editable: true }],
    [{ ...list, enabled: false }, row], [{ ...list, class: "android.widget.FrameLayout" }, row]])
    assert.deepEqual(offer(nodes), [])
  assert.deepEqual(offer([list, row], { covers: [[0, 0, 540, 300]] }), [])
})

test("exploration backs out of a dead end, does not repeat a tap and stops at the goal", () => {
  const screens: Screens = {
    home: { nodes: ["Welcome text", { text: "About", to: "about" }, { text: "Library", to: "library" }] },
    about: { nodes: [{ text: "Version one", depth: 1, clickable: false }], back: "home" },
    library: { nodes: [{ desc: "Open shelf", id: "shelf", to: "shelf" }], back: "home" },
    shelf: { nodes: [{ text: "Goal", clickable: false }], back: "library" },
  }
  const { frames, offers, end, log } = run(screens, ["About", "back", "Library", "Open shelf"])
  assert.deepEqual(offers, [["Welcome text", "About", "Library"], ["back"], ["Welcome text", "Library"], ["Open shelf", "back"]])
  assert.deepEqual(log, ["About", "back", "Library", "Open shelf"])
  assert.deepEqual(frames[0], { choices: [
    { label: "Welcome text", action: "tap" }, { label: "About", action: "tap" }, { label: "Library", action: "tap" }] })
  assert.deepEqual(frames.filter((f) => "acted" in f).map((f) => f.acted), [1, 0, 1, 0])
  assert.deepEqual(end, found)
  assert.equal(frames.filter((f) => f.found || f.stopped).length, 1)
})

test("the goal is exact, can be a resource ID and needs no tap when already open", () => {
  assert.deepEqual(run({ home: { nodes: ["Goal"] } }, []).frames, [found])
  assert.deepEqual(run({ home: { nodes: [{ id: "goal_view" }] } }, [], { goal: { id: "goal_view" } }).frames, [found])
  assert.deepEqual(run({ home: { nodes: ["goal", "Goal line"] } }, []).end, stopped("declined"))
  // It is checked again after the last allowed action, and content can load late.
  const screens = { home: { nodes: [{ text: "Open", to: "next" }] }, next: { nodes: [{ text: "Goal", after: 4 }] } }
  assert.deepEqual(run(screens, ["Open"], { limit: 1 }).end, found)
  assert.deepEqual(run({ ...screens, next: { nodes: ["Other"] } }, ["Open"], { limit: 1 }).end, stopped("limit"))
})

test("only unique, enabled, reachable and non-secret controls are offered", () => {
  assert.deepEqual(offer([
    "Open", "Twin", "Twin", { text: "Twin", id: "third_twin" }, { text: "Off", enabled: false },
    { text: "Typed value", editable: true }, { id: "hidden_code", private: true }, { text: "Just text", clickable: false },
    { text: "Outside", bounds: [500, 10, 600, 40] }, { text: "Under a bar", bounds: [0, 1100, 540, 1130] },
    { text: "Whole page", bounds: [0, 0, 540, 1140] },
  ], { covers: [[0, 1095, 540, 1140]] }), [])
  assert.deepEqual(offer([
    "Open", "Twin", "Twin", { text: "Twin", id: "third_twin" }, { text: "Off", enabled: false },
    { text: "Typed value", editable: true }, { id: "hidden_code", private: true }, { text: "Just text", clickable: false },
    { text: "Outside", bounds: [500, 10, 600, 40] }, { text: "Under a bar", bounds: [0, 1100, 540, 1130] },
  ], { covers: [[0, 1095, 540, 1140]] }), ["Open", "third_twin"])
  // Something else at the same point would receive the tap.
  assert.deepEqual(offer([{ text: "Below", bounds: [0, 50, 180, 90] }, { text: "Above", bounds: [80, 60, 300, 80] }]), ["Above"])
})

test("a label inside a clickable row is offered once and its nested button stays separate", () => {
  assert.deepEqual(offer([
    { id: "row", clickable: true, depth: 1, bounds: [0, 100, 540, 200] },
    { text: "Rivers", depth: 2, clickable: false, bounds: [10, 110, 300, 140] },
    { text: "Long and short", depth: 2, clickable: false, bounds: [10, 150, 300, 190] },
    { text: "Details", depth: 2, clickable: true, bounds: [400, 110, 530, 190] },
  ]), ["Rivers", "Details"])
})

test("names stay short and public, with a resource ID as the fallback", () => {
  assert.deepEqual(offer([
    "Écran d’été", "Größe", "x".repeat(65), { text: "y".repeat(65), id: "long_text" }, { text: "anna@example.org", id: "person" },
    { text: "Ref 12345678", id: "ref" }, { text: "Heading\nDetail" }, { id: "android:id/button1" }, { text: "→", id: "forward" },
  ]), ["Écran d’été", "Größe", "long_text", "person", "ref", "Heading", "forward"])
})

test("risky controls are withheld by label, description or resource ID in several languages", () => {
  const risky = ["Delete", "Remove item", "De\u00adlete", "Clear all", "Log in", "Sign up", "Allow", "Pay now", "Buy", "Submit",
    "Send", "Save", "Share", "Confirm", "Enable alerts", "Löschen", "Anmelden", "Bezahlen", "Supprimer", "Envoyer", "Contraseña",
    "Eliminar", "Удалить"]
  assert.deepEqual(offer([...risky, { id: "btnDeleteAll" }, { text: "Go", id: "sign_in_button" }, { text: "Go on", desc: "Payment" }]), [])
  const plain = ["Saved items", "Settings", "Posts", "Authors", "Log", "Design", "Continue", "OK"]
  assert.deepEqual(offer(plain), plain)
  const asks = { text: "Delete this list?", clickable: false }
  assert.deepEqual(offer([asks, "OK", "Yes", "Cancel"]), ["Cancel"])
  assert.deepEqual(offer([{ private: true }, "Continue", "Help"]), ["Help"])
})

test("at most 18 choices are offered, with Back last and never on the starting screen", () => {
  const many = (word: string) => Array.from({ length: 24 }, (_, i) => ({
    text: word + " " + i, to: "next", bounds: [0, 50 + i * 40, 500, 85 + i * 40] }))
  const { offers } = run({ home: { nodes: many("Item") }, next: { nodes: many("Part"), back: "home" } }, ["Item 0", "back"])
  assert.deepEqual(offers.map((o) => [o.length, o.at(-1)]), [[18, "Item 17"], [18, "back"], [18, "Item 18"]])
  // A counter changes the starting screen but does not leave it.
  const counter = run({ home: { nodes: [{ text: "Count 0", clickable: false }, { text: "More", to: "one" }] },
    one: { nodes: [{ text: "Count 1", clickable: false }, { text: "More", to: "one" }] } }, ["More", "More"])
  assert.deepEqual(counter.offers, [["More"], ["More"]])
  assert.deepEqual(counter.end, stopped("no-route"))
})

test("a running clock is not a new screen, but a moving screen is unstable", () => {
  const nodes = [{ ticking: true, clickable: false }, { text: "Stay" }]
  assert.deepEqual(run({ home: { nodes } }, ["Stay"]).end, stopped("no-route"))
  assert.deepEqual(run({ home: { nodes: ["Open", { moving: true, clickable: false }] } }, []).frames, [stopped("unstable")])
})

test("a control that changed, moved or was refused is not clicked", () => {
  const home = { nodes: ["Open"] }
  for (const nodes of [["Close"], [{ text: "Open", bounds: [10, 300, 500, 340] }], [{ text: "Open", enabled: false }], ["Open", "Open"]]) {
    const { end, log, frames } = run({ home, later: { nodes } }, ["Open"], { jump: "later" })
    assert.deepEqual([end, log], [stopped("stale"), []])
    assert(!frames.some((f) => "acted" in f))
  }
  for (const refuse of ["no", "stale"])
    assert.deepEqual(run({ home }, ["Open"], { refuse }).frames.slice(1), [stopped("stale")])
  // The goal can load while the selector is choosing. Then nothing is tapped.
  const late = run({ home: { nodes: ["Open", { text: "Goal", after: 20 }] } }, ["Open"], { thinking: 30 })
  assert.deepEqual([late.end, late.log], [found, []])
})

test("other apps, permission prompts, restarts and unsupported plans stop without details", () => {
  const home = { nodes: [{ text: "Open", to: "outside" }] }
  assert.deepEqual(run({ home }, ["Open"]).frames.slice(1), [{ acted: 0 }, stopped("blocked")])
  const prompt = { nodes: ["Allow"], owner: "com.android.permissioncontroller" }
  assert.deepEqual(run({ home: { nodes: [{ text: "Open", to: "prompt" }] }, prompt }, ["Open"]).end, stopped("blocked"))
  assert.deepEqual(run({ home: { nodes: ["Open"] } }, ["Open"], { crash: 1 }).end, stopped("unstable"))
  assert.deepEqual(run({ home: { nodes: [{ text: "Text", clickable: false }] } }, []).frames, [stopped("no-route")])
  for (const plan of [{ explore: { limit: 0 } }, { guest: true }, { staging: { count: 1 } }, { explore: { limit: 13 } },
    { explore: { limit: true } }, { explore: null }, { package: "a b" }, { steps: [] }, { steps: [{ action: "tap", label: "Goal" }] },
    { steps: [{ action: "visible", label: "Goal", id: "goal" }] }, { steps: [{ action: "visible", label: " " }] }])
    assert.deepEqual(run({ home: { nodes: ["Goal"] } }, [], { plan }).frames, [stopped("blocked")], JSON.stringify(plan))
})

test("only one complete index line from the selector causes an action", () => {
  const home = { nodes: ["Open"] }
  for (const input of ["", "0", "-1\n", "1\n", "00\n", "+0\n", " 0\n", "0 \n", "x\n", "٠\n", "0000000000000\n", "{\"i\":0}\n"]) {
    const { end, log } = run({ home }, undefined, {}, input)
    assert.deepEqual([end, log], [stopped("declined"), []], JSON.stringify(input))
  }
  assert.deepEqual(run({ home }, undefined, {}, "0\n").log, ["Open"])
})
