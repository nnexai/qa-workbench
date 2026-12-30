import "./support.ts"
import assert from "node:assert/strict"
import { execFile } from "node:child_process"
import { readFileSync } from "node:fs"
import { createServer, type Server } from "node:http"
import { connect, type AddressInfo, type Socket } from "node:net"
import { join } from "node:path"
import type { Duplex } from "node:stream"
import { after, before, test } from "node:test"
import { chromium, type Browser, type Page } from "playwright-core"
import { chrome } from "../src/browser.ts"
import { root } from "../src/local.ts"

// The real device scripts above a pretend adb. A scenario either lists screens
// and runs on a fake clock, or has a port whose WebView is a real browser page.
const fixture = String.raw`
import base64, json, runpy, shlex, subprocess, sys, types, urllib.request
APP, root = "org.example.app", sys.argv[2]
s = json.loads(sys.argv[1])
port = s.get("port")
g = runpy.run_path(root + "/src/android/device/check.py")["run"].__globals__
forward = runpy.run_path(root + "/test/fake-forward.py")["forward"]
explore = runpy.run_path(root + "/src/android/device/explore.py")["explore"]
explore.__globals__["PATIENCE"] = s.get("patience", 30)
clock, here, offered = 0, "home", []

def note(*what):
    print(json.dumps(what), file=sys.stderr, flush=True)

def sleep(seconds):
    global clock
    clock += seconds

def go(place):
    global here
    here = place or here

def ask(path):
    with urllib.request.urlopen("http://127.0.0.1:%d/fake/%s" % (port, path), timeout=10) as reply:
        return json.loads(reply.read())

def screen(kind=""):
    raw = ask("screen" + kind) if port else s["screens"][here]
    nodes = []
    for i, n in enumerate(raw["nodes"]):
        n = {"text": n} if isinstance(n, str) else dict(n)
        if clock >= n.pop("after", 0):
            n = {"text": "", "desc": "", "id": "", "pkg": APP, "depth": 1, "enabled": True, "editable": False,
                 "focused": False, "clickable": True, "bounds": [10, 60 + i * 50, 500, 100 + i * 50], **n, "n": i + 2}
            nodes.append(n)
    return dict(owner=raw.get("owner", APP), covers=raw.get("covers", []), webs=raw.get("webs", []), nodes=[
        dict(n=1, depth=0, text="", desc="", id="", pkg=APP, enabled=True, editable=False, focused=False,
             bounds=[0, 0, 540, 1140])] + nodes)

def adb(*args, **_):
    if args[0] == "reverse":
        note("reverse", *args[2:])
        return ""
    if args[0] == "forward":
        note("removed" if args[1] == "--remove" else "forward", args[2])
        return forward(port, *args[1:])
    command = shlex.split(args[1])
    if command[0] == "pidof":
        return "4321" if command[1] == APP else "100 101"
    if command[0] in ("run-as", "stat"):
        return "10190"
    if command[:2] == ["am", "start"]:
        note("start")
        return "Status: ok"
    if command[:2] == ["input", "tap"]:
        note("touch", *map(int, command[2:]))
        ask("tap?x=%s&y=%s" % tuple(command[2:]))
        return ""
    assert command[:2] == ["am", "instrument"], command
    extra = {command[i + 1]: command[i + 2] for i, a in enumerate(command) if a == "-e"}
    now = screen("?webs" if "webs" in extra else "")
    if not now["owner"]:
        return "INSTRUMENTATION_CODE: 0"
    if "act" in extra:
        node = next(n for n in now["nodes"] if n["n"] == int(extra["node"]))
        assert extra["act"] == "click" and extra["bounds"] == " ".join(map(str, node["bounds"]))
        assert extra.get("native") == "yes"
        note("click", node["text"] or node["desc"])
        ask("click") if port else go(node.get("to"))
        fields = {"acted": s.get("answer", "yes")}
    else:
        fields = {k: v if k == "owner" else json.dumps(v) for k, v in now.items()
                  if k == "owner" or k in extra or k == "nodes" and "webs" not in extra}
    return "\n".join(["INSTRUMENTATION_STATUS: " + k + "=" + base64.b64encode(v.encode()).decode()
                      for k, v in fields.items()] + ["INSTRUMENTATION_CODE: -1"])

def discover(phone, package, origins, pages, labels, view):
    web = s["screens"][here].get("web")
    if not web or clock < web.get("after", 0):
        return None
    found = {k: v and (dict(action="webTap", id=v, label=k, origin=0, path="/a"), tuple(web.get("at", [270, 900])))
             for k, v in web["labels"].items() if k in labels}
    return ("T1", 0, "/a"), found

def press(phone, package, origins, choice):
    note("press", choice["id"])
    how = s["press"].pop(0) if s.get("press") else "tapped"
    if how == "raise":
        raise phone.Unavailable("private detail")
    go(s["screens"][here]["web"].get("to") if how == "tapped" else s.get("shift"))
    return how

def report(**record):
    global offered
    offered = record.get("choices", offered)
    print(json.dumps(record), flush=True)

class Picks:
    def readline(self, size):
        assert size == 10
        go(s.get("jump"))
        if port:
            ask("picked")
        if not s["picks"]:
            return "-1\n"
        pick = s["picks"].pop(0)
        return next((str(i) for i, c in enumerate(offered) if c["label"] == pick), "-1") + "\n"

sys.stdin = Picks()
g.update(adb=adb, report=report, snapshot=lambda: note("snapshot"))
if not port:
    g["time"] = types.SimpleNamespace(monotonic=lambda: clock, sleep=sleep)
    phone = g["webview"]()[1]
    g["webview"] = lambda: (dict(discover=discover, press=press), phone)
explore(dict(package=APP, activity=APP + ".Main", **s["plan"]), g)
`

type Choice = { action: string; label: string; id?: string; origin?: number; path?: string }
type Record_ = { choices?: Choice[]; acted?: number; found?: true; stopped?: string }
type Scenario = Record<string, unknown> & { picks?: string[]; mayTap?: unknown; plan?: object }
const goal = { action: "visible", label: "Goal" }
const planned = (mayTap: unknown = ["Open", "Send", "Next"], more = {}) => ({
  steps: [goal], staging: { first: 18766, count: 1, screenshots: true },
  explore: { limit: 6, mayTap, pages: [{ origin: 0, path: "/a" }] }, ...more,
})
async function run({ mayTap, plan = {}, ...scenario }: Scenario) {
  const input = { picks: [], plan: planned(mayTap, plan), ...scenario }
  const out = await new Promise<{ stdout: string; stderr: string }>((resolve, reject) =>
    execFile("python3", ["-ISBc", fixture, JSON.stringify(input), root], { timeout: 90_000 },
      (e, stdout, stderr) => e ? reject(new Error(stderr)) : resolve({ stdout, stderr })))
  const lines = (text: string) => text.split("\n").filter(Boolean).map((line) => JSON.parse(line))
  const frames = lines(out.stdout) as Record_[], notes = lines(out.stderr) as unknown[][]
  const count = (name: string) => notes.filter(([n]) => n === name).length
  const forwards = (name: string) => notes.filter(([n]) => n === name).map(([, local]) => local)
  assert.deepEqual(forwards("forward"), forwards("removed"), "Every forward is removed")
  assert.equal(count("snapshot"), 0)
  assert.equal(frames.filter((f) => f.found || f.stopped).length, 1)
  return { frames, end: frames.at(-1), offers: frames.flatMap((f) => f.choices ? [f.choices.map((c) => c.label)] : []),
    notes, did: notes.filter(([n]) => ["click", "press", "touch"].includes(String(n))).map((n) => n.slice(0, 2)), count }
}
type Screens = Record<string, { nodes: unknown[]; [key: string]: unknown }>
const home = (...nodes: unknown[]) => ({ home: { nodes } })
const text = (text: string, more = {}) => ({ text, clickable: false, ...more })
const stopped = (code: string) => ({ stopped: code })
const box = [0, 500, 540, 1140]
const web = { text: "", clickable: false, bounds: box }
const page = (labels: object, more = {}) => ({ webs: [box], web: { labels, ...more } })

test("only an exact, complete and unique reviewed label on an enabled native control is offered", async () => {
  const cases: [unknown[], string[]][] = [
    [["Open", "Other", "Send"], ["Open", "Send"]],
    [[{ desc: "Open" }, text("Next")], ["Open"]],
    [["open", "Open now", "Open\nDetail", { text: "Send", desc: "Delete all" }], []],
    [["Open", "Open", "Next"], ["Next"]],
    [["Open", text("Open"), "Next"], ["Next"]],
    [[{ text: "Open", enabled: false }, { text: "Send", editable: true }, { text: "Next", private: true }], []],
    [[{ text: "Open", bounds: [500, 10, 600, 40] }], []],
    // A row that also says something the user did not review.
    [[{ bounds: [0, 100, 540, 200] }, text("Open", { depth: 2, bounds: [9, 110, 99, 140] }),
      text("Delete", { depth: 2, bounds: [9, 150, 99, 190] })], []],
    // A list row without its own click action would need a touch by position.
    [[{ class: "android.widget.ListView", ways: [], rows: 1, columns: 1, clickable: false, bounds: [0, 40, 540, 640] },
      text("Open", { depth: 2, bounds: [0, 50, 540, 90] })], []],
  ]
  await Promise.all(cases.map(async ([nodes, want]) => {
    const { offers, end } = await run({ screens: home(...nodes) })
    assert.deepEqual([offers[0] ?? [], end], [want, stopped(want.length ? "declined" : "no-route")], JSON.stringify(nodes))
  }))
  const under = await run({ screens: { home: { nodes: ["Open"], covers: [[0, 0, 540, 300]] } } })
  assert.deepEqual(under.end, stopped("no-route"))
})

test("a label works once, an unused one waits for its screen and the goal must be native", async () => {
  const screens: Screens = {
    home: { nodes: [{ text: "Allow and continue", to: "next" }] },
    next: { nodes: ["Allow and continue", { text: "Send", after: 15, to: "end" }] }, end: { nodes: [text("Goal", { after: 32 })] },
  }
  const mayTap = ["Send", "Allow and continue"]
  const result = await run({ screens, mayTap, picks: ["Allow and continue", "Send"], plan: {
    explore: { limit: 2, mayTap, pages: [{ origin: 0, path: "/a" }] } } })
  assert.deepEqual(result.frames, [{ choices: [{ action: "tap", label: "Allow and continue" }] }, { acted: 0 },
    { choices: [{ action: "tap", label: "Send" }] }, { acted: 0 }, { found: true }])
  assert.deepEqual(result.did, [["click", "Allow and continue"], ["click", "Send"]])
  assert.deepEqual(result.notes.filter(([n]) => n === "reverse" || n === "start"),
    [["reverse", "tcp:18766", "localfilesystem:/bench/stage/0"], ["start"]])
  const inWeb = text("Goal", { depth: 2, bounds: [0, 600, 540, 700] })
  const shown = await run({ screens: { home: { nodes: [web, inWeb], ...page({}) } } })
  assert.deepEqual(shown.frames, [stopped("no-route")])
  const beside = await run({ screens: { home: { nodes: [text("Goal"), web, inWeb], ...page({}) } } })
  assert.deepEqual(beside.frames, [{ found: true }])
})

test("web content is never clicked natively, and a label on both sides or an unreadable page gives no action", async () => {
  const inside = { text: "Open", depth: 2, bounds: [10, 880, 530, 920] }
  const look = async (nodes: unknown[], more: object, picks: string[] = []) => run({ screens: { home: { nodes, ...more }, end: { nodes: [text("Goal")] } }, picks })
  const tapped = await look([web, inside], page({ Open: "go" }, { to: "end" }), ["Open"])
  assert.deepEqual(tapped.frames, [
    { choices: [{ action: "webTap", id: "go", label: "Open", origin: 0, path: "/a" }] }, { acted: 0 }, { found: true }])
  assert.deepEqual(tapped.did, [["press", "go"]])
  const none: [unknown[], object, string][] = [
    [[web, inside], page({}), "no-route"],
    [[web, inside], page({ Open: null }), "no-route"],
    [[web, inside], { webs: [box] }, "blocked"],
    [["Open", web], page({ Open: "go" }), "no-route"],
    [["Open", web], page({ Open: null }), "no-route"],
    [["Open", web, inside], { webs: [box] }, "blocked"],
    // A native view drawn over the page would receive the touch.
    [[web, text("Banner", { bounds: [0, 850, 540, 950] })], page({ Open: "go" }), "no-route"],
    [[web, { text: "Open", bounds: [10, 880, 530, 920] }], page({}), "no-route"],
    // The WebView is not where the other reading saw it.
    [[inside], page({ Open: "go" }), "blocked"],
  ]
  await Promise.all(none.map(async ([nodes, more, code]) => {
    const { frames, did } = await look(nodes, more)
    assert.deepEqual([frames, did], [[stopped(code)], []], JSON.stringify([nodes, more]))
  }))
  const late = await look(["Next", web], page({ Open: "go" }, { after: 12 }))
  assert.deepEqual(late.offers, [["Open", "Next"]])
})

test("a changed control, an unconfirmed touch, a prompt or another app ends the run without another action", async () => {
  const screens: Screens = { home: { nodes: ["Next", web], ...page({ Open: "go" }) }, later: { nodes: ["Send"] },
    moved: { nodes: ["Next", web], ...page({ Open: "go" }, { at: [270, 800] }) },
    prompt: { nodes: ["Open"], owner: "com.android.permissioncontroller" }, other: { nodes: ["Open"], owner: "org.example.other" } }
  const ends = async (more: object, code: string, did: unknown[], picks = ["Open", "Next"]) => {
    const result = await run({ screens, picks, ...more })
    assert.deepEqual([result.end, result.did, result.frames.length], [stopped(code), did, 2], JSON.stringify(more))
  }
  await Promise.all([
    ends({ jump: "later" }, "stale", []), ends({ jump: "moved" }, "stale", []),
    ends({ jump: "prompt" }, "blocked", []), ends({ jump: "other" }, "blocked", []),
    ...["webview", "elsewhere", "loading", "duplicate", "changed", "covered", "moved", "left", "lost", "unproven"].map((code) => ends({ press: [code] }, code, [["press", "go"]])),
    ends({ press: ["raise"] }, "unproven", [["press", "go"]]),
    ends({ press: ["unread", "unread", "unread"] }, "unread", Array(3).fill(["press", "go"])),
    // A control that changed after an unread look-up is not pressed again.
    ends({ press: ["unread"], shift: "moved" }, "stale", [["press", "go"]]),
    ends({ press: ["unread"], shift: "later" }, "stale", [["press", "go"]]),
    ends({ press: ["unread"], shift: "other" }, "blocked", [["press", "go"]]),
    ends({ press: ["unread", "unproven"] }, "unproven", Array(2).fill(["press", "go"])),
    ends({ answer: "no" }, "stale", [["click", "Next"]], ["Next", "Open"]), ends({}, "declined", [], ["Other"]),
  ])
})

test("an incomplete, mixed or malformed grant touches nothing, and staging never reaches offline exploration", async () => {
  const explore = planned().explore, staging = planned().staging
  const bad: object[] = [
    { staging: undefined }, { staging: null }, { staging: {} }, { staging: { ...staging, count: 0 } }, { staging: { ...staging, first: "18766" } },
    { staging: { ...staging, more: 1 } }, { guest: true }, { explore: { limit: 6 } }, { explore: { ...explore, limit: 13 } },
    { explore: { ...explore, limit: true } }, { explore: { ...explore, script: "1" } },
    ...[[], ["Open", "Open"], [""], [" Open"], ["Open  it"], ["a\nb"], ["x".repeat(65)], [1], "Open", Array.from({ length: 13 }, (_, i) => "L" + i)]
      .map((mayTap) => ({ explore: { ...explore, mayTap } })),
    ...[[], [{ origin: 1, path: "/a" }], [{ origin: 0 }], [{ origin: true, path: "/a" }], [{ origin: 0, path: "/a?b" }], [{ origin: 0, path: "//a" }],
      [{ origin: 0, path: "/a/../b" }], [{ origin: 0, path: "a" }], [{ origin: 0, path: "/a", id: "x" }], ["/a"],
      Array.from({ length: 41 }, (_, i) => ({ origin: 0, path: "/" + i }))].map((pages) => ({ explore: { ...explore, pages } })),
    { steps: [] }, { steps: [goal, goal] }, { steps: [{ action: "webVisible", id: "a", path: "/a" }] }, { steps: [{ action: "tap", label: "Goal" }] },
  ]
  const queue = [...bad]
  await Promise.all(Array.from({ length: 6 }, async () => {
    for (let plan; (plan = queue.shift());) {
      const { frames, notes } = await run({ screens: home("Goal", "Open"), plan })
      assert.deepEqual([frames, notes], [[stopped("blocked")], []], JSON.stringify(plan))
    }
  }))
})

// From here on the WebView is a real page and every web action uses the real protocol.
let browser: Browser, engine: number
const servers: Server[] = [], sockets = new Set<Socket>()
async function listen(server: Server) {
  server.on("connection", (s) => { sockets.add(s); s.on("close", () => sockets.delete(s)); s.on("error", () => {}) })
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve))
  servers.push(server)
  return (server.address() as AddressInfo).port
}
before(async () => {
  const spare = createServer()
  engine = await listen(spare)
  await new Promise((done) => spare.close(done))
  browser = await chromium.launch({
    executablePath: chrome(), headless: true, chromiumSandbox: true, args: ["--remote-debugging-port=" + engine],
  })
})
after(async () => {
  await browser?.close()
  for (const s of sockets) s.destroy()
  for (const s of servers) s.close()
})

const frame = [0, 60, 540, 1059]
type Phone = { page: Page; native?: unknown[]; click?: () => unknown; touch?: (tap: () => Promise<void>, cut: () => void) => Promise<unknown>
  // Runs before each answer after a choice, with how often that kind was asked. The first
  // two of each kind belong to the settled reading. "cut" gives no answer, an owner replaces the app,
  // "hidden" hides the WebView and "narrow" gives it a width that does not fit the page.
  asked?: (kind: string, count: number) => unknown }
// Adds Android's own facts to the browser's debugging port. The page's buttons
// also appear as accessibility nodes, as they do on a phone.
async function device(phone: Phone) {
  const session = await phone.page.context().newCDPSession(phone.page)
  const { targetInfo } = await session.send("Target.getTargetInfo")
  const live = new Set<Duplex>()
  let counts: Record<string, number> | undefined
  const asked = async (kind: string) => counts && phone.asked?.(kind, counts[kind] = (counts[kind] ?? 0) + 1)
  const buttons = () => phone.page.evaluate(() => [...document.querySelectorAll("button")].filter((b) => b.checkVisibility()).map((b) => {
    const r = b.getBoundingClientRect()
    return { text: b.innerText, depth: 2, bounds: [r.left, r.top + 40, r.right, r.bottom + 40].map((n) => Math.round(n * 1.5)) }
  })).catch(() => [])
  const server = createServer(async (req, res) => {
    const url = new URL(req.url!, "http://127.0.0.1")
    let body: unknown = {}
    if (url.pathname === "/fake/picked") counts = {}
    const event = url.pathname.startsWith("/json/") || url.search === "?webs" ? await asked(url.pathname + url.search) : undefined
    if (event === "cut" && url.pathname.startsWith("/json/")) return req.socket.destroy()
    if (url.pathname === "/json/version") body = { "Android-Package": "org.example.app" }
    if (url.pathname === "/json/list") {
      const all = await (await fetch(`http://127.0.0.1:${engine}/json/list`)).json() as { id: string }[]
      const description = JSON.stringify({ attached: true, visible: event !== "hidden", empty: false, screenX: 0, screenY: 60,
        width: event === "narrow" ? 500 : 540, height: 999 })
      body = all.filter((t) => t.id === targetInfo.targetId).map((t) => ({ ...t, description }))
    }
    if (url.pathname === "/fake/screen") body = phone.native ? { nodes: phone.native } : { webs: [frame], nodes: [
      text("Quiet Hours", { bounds: [0, 0, 540, 60] }), text("", { bounds: frame }), ...await buttons()] }
    if (url.search === "?webs" && typeof event === "string") Object.assign(body as object, { owner: event === "cut" ? "" : event })
    if (url.pathname === "/fake/click") await phone.click!()
    if (url.pathname === "/fake/tap") {
      const tap = () => phone.page.touchscreen.tap(Number(url.searchParams.get("x")) / 1.5, (Number(url.searchParams.get("y")) - 60) / 1.5)
      await (phone.touch ? phone.touch(tap, () => { for (const s of live) s.end() }) : tap())
    }
    res.end(JSON.stringify(body))
  })
  server.on("upgrade", async (req, socket, head) => {
    if (await asked("connect") === "cut") return socket.destroy()
    live.add(socket)
    const up = connect(engine, "127.0.0.1", () => {
      up.write(`GET ${req.url} HTTP/1.1\r\n` + req.rawHeaders.map((v, i) => i % 2 ? v + "\r\n" : v + ": ").join("") + "\r\n")
      up.write(head)
      up.pipe(socket).pipe(up)
    })
    up.on("error", () => socket.destroy())
    socket.on("error", () => up.destroy())
    socket.on("close", () => { live.delete(socket); up.destroy() })
  })
  return listen(server)
}
async function tab(address = "about:blank") {
  const context = await browser.newContext({ viewport: { width: 360, height: 666 }, deviceScaleFactor: 1.5, isMobile: true, hasTouch: true })
  const page = await context.newPage()
  await page.goto(address)
  return page
}

test("the hybrid sample is discovered from its native start to its native confirmation", { timeout: 90_000 }, async () => {
  const asset = (name: string) => readFileSync(join(root, "examples/android/hybrid/web", name), "utf8")
  const html = (name: string) => asset(name + ".html").replace("{{style}}", () => asset("style.css")).replace("{{script}}", () => asset("catalog.js"))
  const calls: string[] = []
  const service = createServer((req, res) => {
    const url = new URL(req.url!, "http://127.0.0.1"), call = req.method + " " + url.pathname
    calls.push(call)
    res.setHeader("Content-Type", "text/html")
    if (call === "POST /authorize") res.writeHead(303, { Location: "/callback?code=private-code" }).end()
    else if (call === "POST /reserve") res.setHeader("Content-Type", "application/json").end('{"reservation":"private-item"}')
    else res.end(html(url.pathname.slice(1)))
  })
  const first = await listen(service), origin = "http://127.0.0.1:" + first
  const page = await tab()
  const phone: Phone = { page, native: [text("Find a quiet place"), "Browse spaces"], click: () => void catalog("guest") }
  const later = (work: () => unknown) => setTimeout(() => void work(), 700)
  // Stands in for MainActivity.java, which answers the page's messages after a while.
  async function catalog(who: string) {
    await page.goto(origin + "/catalog")
    phone.native = undefined
    later(() => page.evaluate((data) => {
      const { port1, port2 } = new MessageChannel()
      port1.onmessage = (event) => {
        const { type } = JSON.parse(event.data)
        if (type === "reserve") port1.postMessage("private-token")
        else (window as any).app_(type)
      }
      window.dispatchEvent(new MessageEvent("message", { data, ports: [port2] }))
    }, who))
  }
  await page.exposeFunction("app_", (type: string) => later(() => {
    if (type === "sign-in") return page.goto(origin + "/authorize?state=private-state")
    phone.native = [text("Reservation confirmed"), "Done"]
  }))
  page.on("load", () => { if (page.url().includes("/callback")) later(() => catalog("member")) })
  const mayTap = ["Reserve this desk", "Allow and continue", "Browse spaces", "Sign in to reserve"]
  const { frames, count, did } = await run({ port: await device(phone), picks: ["Browse spaces", "Sign in to reserve", "Allow and continue", "Reserve this desk"],
    plan: { steps: [{ action: "visible", label: "Reservation confirmed" }], staging: { first, count: 1, screenshots: true },
      explore: { limit: 4, mayTap, pages: ["/catalog", "/authorize", "/callback"].map((path) => ({ origin: 0, path })) } } })
  const webTap = (id: string, label: string, path: string) => ({ choices: [{ action: "webTap", id, label, origin: 0, path }] })
  const acted = { acted: 0 }
  assert.deepEqual(frames, [{ choices: [{ action: "tap", label: "Browse spaces" }] }, acted,
    webTap("sign-in", "Sign in to reserve", "/catalog"), acted, webTap("allow", "Allow and continue", "/authorize"), acted,
    webTap("reserve", "Reserve this desk", "/catalog"), acted, { found: true }])
  assert.deepEqual([did[0], count("click"), count("touch")], [["click", "Browse spaces"], 1, 3])
  assert.deepEqual(calls.filter((c) => c !== "GET /favicon.ico"),
    ["GET /catalog", "GET /authorize", "POST /authorize", "GET /callback", "GET /catalog", "POST /reserve"])
  await page.context().close()
})

test("a page offers only reachable, unique and usable controls, and one lost touch ends the run", { timeout: 90_000 }, async () => {
  const button = (id: string, label: string, more = "") => `<button id="${id}" ${more} onclick="window.hits=(window.hits??0)+1">${label}</button>`
  const service = createServer((req, res) => {
    res.setHeader("Content-Type", "text/html")
    res.end("<!doctype html><meta name=viewport content='width=device-width'><style>button,a,input{display:block;margin:4px;height:30px}</style>"
      + decodeURIComponent(new URL(req.url!, "http://127.0.0.1").searchParams.get("body") ?? ""))
  })
  const first = await listen(service)
  const visit = async (body: string, picks: string[] = [], more: Partial<Phone> & { path?: string } = {}) => {
    const page = await tab(`http://127.0.0.1:${first}${more.path ?? "/a"}?body=${encodeURIComponent(encodeURIComponent(body))}`)
    const result = await run({ port: await device({ page, ...more }), picks, patience: 4, plan: { staging: { first, count: 1, screenshots: false } } })
    const state = page.isClosed() ? undefined : await page.evaluate(() => [(window as any).hits ?? 0, scrollY])
    await page.context().close()
    return { ...result, state }
  }
  const good = button("next", "Next")
  const hidden: string[] = [
    button("a", "Open") + button("b", "Open"), button("a", "Open") + "<i id=a></i>", button("", "Open"), button("a:b", "Open"), button("a", "Open", "disabled"),
    button("a", "Open it"), "<div style='height:900px'></div>" + button("a", "Open"), "<a id=a href='https://elsewhere.example/'>Open</a>",
    "<a id=a href='intent://x'>Open</a>", "<input id=a value=Open>", "<p id=a>Open</p>",
    button("a", "Open") + "<div style='position:fixed;inset:40px 0 auto;height:40px;background:red'></div>",
  ]
  const queue = hidden.map((body) => async () => {
    const { offers, count, state } = await visit(good + body)
    assert.deepEqual([offers, count("touch"), state], [[["Next"]], 0, [0, 0]], body)
  })
  queue.push(async () => {
    const { offers } = await visit(good + button("a", "Open") + button("b", "Open", "style='display:none'") + "<input type=submit id=s value=Send>")
    assert.deepEqual(offers, [["Open", "Send", "Next"]])
  }, async () => {
    const { frames, count } = await visit(good, [], { path: "/unlisted" })
    assert.deepEqual([frames, count("touch"), count("click")], [[stopped("blocked")], 0, 0])
  })
  // The touch is lost, lands elsewhere, or the connection goes before a report. All could look like success.
  const lost: NonNullable<Phone["touch"]>[] = [async () => {}, async (_, cut) => cut()]
  for (const touch of lost) queue.push(async () => {
    const { frames, count } = await visit(good + button("a", "Open"), ["Open", "Next"], { touch })
    assert.deepEqual([frames.length, frames.at(-1), count("touch")], [2, stopped("unproven"), 1])
  })
  queue.push(async () => {
    const { frames, count, state } = await visit(good, ["Next"])
    assert.deepEqual([frames.slice(1), count("touch"), state], [[{ acted: 0 }, stopped("no-route")], 1, [1, 0]])
  })
  await Promise.all(Array.from({ length: 4 }, async () => { for (let work; (work = queue.shift());) await work() }))
})

test("only a look-up without any reading is repeated before a tap, and a tap is never repeated", { timeout: 90_000 }, async () => {
  const service = createServer((req, res) => {
    res.setHeader("Content-Type", "text/html")
    res.end("<!doctype html><meta name=viewport content='width=device-width'><button id=go onclick='window.hits=(window.hits??0)+1'>Open</button>")
  })
  const first = await listen(service)
  const visit = async (event: (page: Page) => Partial<Phone>) => {
    const page = await tab(`http://127.0.0.1:${first}/a`)
    const { frames, count } = await run({ port: await device({ page, ...event(page) }), picks: ["Open"], patience: 6,
      plan: { staging: { first, count: 1, screenshots: false } } })
    const hits = await page.evaluate(() => (window as any).hits ?? 0)
    await page.context().close()
    return { frames: frames.slice(1), touches: count("touch"), hits }
  }
  const at = (kind: string, count: number, work: (page: Page) => unknown) => (page: Page) => ({
    asked: (k: string, n: number) => k === kind && n === count ? work(page) : undefined })
  const android = "/fake/screen?webs", list = "/json/list", version = "/json/version"
  const cut = () => "cut"
  // Each count is a request of the tap's own check, first at its start and then just before the touch.
  const passes: [string, number][] = [[android, 3], [android, 4], [version, 3], [list, 3], [list, 4], ["connect", 3]]
  const ends: [string, (page: Page) => Partial<Phone>, number][] = [
    ["moved", at(list, 4, (page) => page.evaluate(() => { document.querySelector("button")!.style.marginTop = "90px" })), 0],
    ["moved", at(list, 3, () => "narrow"), 0],
    ["webview", at(list, 4, () => "hidden"), 0],
    ["elsewhere", at(list, 4, (page) => page.evaluate(() => history.pushState(null, "", "/b"))), 0],
    ["loading", at(list, 3, (page) => page.evaluate(() => { document.open(); document.write("<button id=go>Open</button>") })), 0],
    ["duplicate", at(list, 3, (page) => page.evaluate(() => { document.body.append(document.querySelector("button")!.cloneNode(true)) })), 0],
    // The same label on a second control, whose own ID is different.
    ["duplicate", at(list, 3, (page) => page.evaluate(() => { document.body.insertAdjacentHTML("beforeend", "<button id=other>Open</button>") })), 0],
    ["changed", at(list, 3, (page) => page.evaluate(() => document.querySelector("button")!.remove())), 0],
    ["changed", at(android, 4, (page) => page.evaluate(() => { document.querySelector("button")!.textContent = "Close" })), 0],
    ["changed", at(list, 4, (page) => page.evaluate(() => { document.querySelector("button")!.disabled = true })), 0],
    ["covered", at(list, 4, (page) => page.evaluate(() => { document.body.insertAdjacentHTML("beforeend", "<div style='position:fixed;inset:0'></div>") })), 0],
    ["lost", at(list, 4, async (page) => { await page.reload() }), 0],
    ["left", at(android, 4, () => "org.example.other"), 0],
    ["left", at(android, 3, () => "com.android.permissioncontroller"), 0],
    // Once a touch may be out, even a lost connection is not looked up again.
    ["unproven", () => ({ touch: async (_, cut) => cut() }), 1],
  ]
  const queue = [...passes.map(([kind, count]) => async () => {
    const result = await visit(at(kind, count, cut))
    assert.deepEqual(result, { frames: [{ acted: 0 }, stopped("no-route")], touches: 1, hits: 1 }, kind + count)
  }), ...ends.map(([code, event, touches], i) => async () => {
    assert.deepEqual(await visit(event), { frames: [stopped(code)], touches, hits: 0 }, code + i)
  })]
  await Promise.all(Array.from({ length: 4 }, async () => { for (let work; (work = queue.shift());) await work() }))
})
