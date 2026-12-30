import { temp } from "./support.ts"
import assert from "node:assert/strict"
import { execFile } from "node:child_process"
import { createHash } from "node:crypto"
import { existsSync, mkdtempSync } from "node:fs"
import { createServer, type Server } from "node:http"
import { connect, type AddressInfo, type Socket } from "node:net"
import { dirname, join } from "node:path"
import type { Duplex } from "node:stream"
import { after, before, test } from "node:test"
import { chromium, type Browser, type Page } from "playwright-core"
import { chrome } from "../src/browser.ts"
import { runJourney } from "../src/android/driver.ts"
import { exactAction } from "../src/android/journey-edit.ts"
import { definition, describe, webProblem } from "../src/android/registry.ts"
import { journeySchema, stepTitle, type Step } from "../src/android/spec.ts"
import { bindStaging } from "../src/android/staging.ts"
import { init, root, saveConfig } from "../src/local.ts"
import { configSchema } from "../src/model.ts"

const app = "org.example.web"
const see = (id: string, more = {}): Step => ({ action: "webVisible", id, path: "/catalog", timeoutMs: 500, ...more })
const tap = (id: string, more = {}): Step => ({ action: "webTap", id, path: "/catalog", timeoutMs: 500, ...more })
const parse = (steps: unknown[]) => journeySchema.safeParse({ title: "Shop", package: app, steps })

const catalog = (outside: string) => `<!doctype html><meta name="viewport" content="width=device-width">
<style>body{margin:0;font:16px sans-serif} button,a,input,label{display:block;margin:4px;height:30px} #bar{position:fixed;
inset:0 0 auto;height:40px;background:#fff;z-index:1} #under{position:absolute;top:0} main{padding-top:44px} html{scroll-behavior:smooth}</style>
<div id="bar">Shop</div><main><div id="under">Under</div><h1 id="title">  Our \n <b>catalog</b> </h1>
<button id="buy" onclick="this.textContent='Bought '+(++n)">Buy</button><button id="off" disabled>Off</button>
<p id="gone" style="display:none">Gone</p><p id="faint" style="opacity:0">Faint</p><p class="x" id="twin">A</p><p id="twin">B</p>
<p id="ghost" style="pointer-events:none">Ghost</p><input id="name" value="synthetic"><input id="secret" type="password">
<label id="wrap">Pick<input type="file" style="display:none"></label><input id="send" type="button" value="Send  it">
<a id="out" href="${outside}/catalog">Out</a><a id="scheme" href="intent://x">App</a><a id="next" href="/done?ref=1#top">Next</a>
<form action="${outside}/steal"><button id="post">Post</button></form><button id="native" onclick="document.title='native'">Finish</button>
<div style="height:2000px"></div><p id="sticky">Under the bar at first</p><button id="far" onclick="this.textContent='Reached'">Far</button><div style="height:900px"></div></main>
<script>var n=0;document.getElementById=()=>null;document.querySelectorAll=()=>[];Element.prototype.checkVisibility=()=>true</script>`

let browser: Browser, engine: number, first: number, outside: string
const servers: Server[] = []
const sockets = new Set<Socket>()
async function listen(server: Server, port = 0) {
  server.on("connection", (s) => { sockets.add(s); s.on("close", () => sockets.delete(s)); s.on("error", () => {}) })
  await new Promise<void>((resolve, reject) => server.once("error", reject).listen(port, "127.0.0.1", resolve))
  servers.push(server)
  return (server.address() as AddressInfo).port
}
const site = () => createServer((req, res) => {
  res.setHeader("Content-Type", "text/html")
  res.end(req.url!.startsWith("/catalog") ? catalog(outside) : '<!doctype html><p id="result">Done</p>')
})

before(async () => {
  outside = "http://127.0.0.1:" + await listen(site())
  // Like the phone, two staging origins on neighboring ports.
  for (let i = 0; ; i++) {
    first = await listen(site())
    try { await listen(site(), first + 1); break } catch (e) { if (i > 9) throw e }
  }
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

type View = {
  package?: string; description?: object; copies?: number
  // What a touch does instead of an ordinary tap at its position.
  touch?: (page: Page, tap: () => Promise<void>, link: Link) => Promise<unknown>
}
type Link = { close(): void; forge(message: object): void }
// Adds what Android's WebView reports about itself. Everything after the
// upgrade is the real browser's own debugging protocol.
async function devtools(page: Page, view: View) {
  const session = await page.context().newCDPSession(page)
  const { targetInfo } = await session.send("Target.getTargetInfo")
  const live = new Set<Duplex>()
  const link: Link = {
    close: () => { for (const s of live) s.end() }, // Whatever the browser already sent still arrives.
    forge: (message) => {
      const data = Buffer.from(JSON.stringify(message)), head = Buffer.from([0x81, 126, 0, 0])
      head.writeUInt16BE(data.length, 2)
      assert(data.length > 125)
      for (const s of live) s.write(Buffer.concat([head, data]))
    },
  }
  const server = createServer(async (req, res) => {
    const url = new URL(req.url!, "http://127.0.0.1")
    let body: unknown = {}
    if (url.pathname === "/json/version") body = { Browser: "Chrome", "Android-Package": view.package ?? app }
    if (url.pathname === "/json/list") {
      const all = await (await fetch(`http://127.0.0.1:${engine}/json/list`)).json() as { id: string }[]
      const shown = { attached: true, visible: true, empty: false, screenX: 0, screenY: 60, width: 540, height: 999 }
      const own = all.filter((t) => t.id === targetInfo.targetId)
        .map((t) => ({ ...t, description: JSON.stringify({ ...shown, ...view.description }) }))
      body = Array.from({ length: view.copies ?? 1 }, () => own).flat()
    }
    if (url.pathname === "/fake/screen") body = { web: await page.title() !== "native" }
    if (url.pathname === "/fake/tap") {
      const tap = () => page.touchscreen.tap(Number(url.searchParams.get("x")) / 1.5, (Number(url.searchParams.get("y")) - 60) / 1.5)
      await (view.touch ? view.touch(page, tap, link) : tap())
    }
    res.end(JSON.stringify(body))
  })
  server.on("upgrade", (req, socket, head) => {
    live.add(socket)
    socket.on("close", () => live.delete(socket))
    const up = connect(engine, "127.0.0.1", () => {
      up.write(`GET ${req.url} HTTP/1.1\r\n` + req.rawHeaders.map((v, i) => i % 2 ? v + "\r\n" : v + ": ").join("") + "\r\n")
      up.write(head)
      up.pipe(socket).pipe(up)
    })
    up.on("error", () => socket.destroy())
    socket.on("error", () => up.destroy())
  })
  return listen(server)
}

type Note = { forward?: string; local?: string; removed?: string; tap?: number[] }
type Frame = { status?: string; reason: string }
async function drive(port: number, steps: Step[], phone = {}) {
  const plan = { steps, staging: { first, count: 2, screenshots: false } }
  const out = await new Promise<{ stdout: string; stderr: string }>((resolve, reject) =>
    execFile("python3", ["-ISB", join(root, "test/fake-webview.py"), JSON.stringify({ port, plan, phone })],
      { timeout: 30_000 }, (e, stdout, stderr) => e ? reject(new Error(stderr)) : resolve({ stdout, stderr })))
  const lines = (text: string) => text.split("\n").filter(Boolean).map((line) => JSON.parse(line))
  const notes: Note[] = lines(out.stderr)
  const results = (lines(out.stdout) as Frame[]).filter((f) => f.status)
  const locals = notes.flatMap((n) => n.local ?? [])
  assert.deepEqual(notes.flatMap((n) => n.removed ?? []), locals, "Every forward is removed, and nothing else")
  assert.equal(new Set(locals).size, locals.length, "Every forward has its own socket")
  for (const local of locals) assert(!existsSync(dirname(local.replace("localfilesystem:", ""))), "No socket is left behind")
  return { results, last: results.at(-1)!, notes, taps: notes.filter((n) => n.tap).length }
}
async function open(path = "/catalog", origin = "http://127.0.0.1:" + first) {
  const context = await browser.newContext({
    viewport: { width: 360, height: 666 }, deviceScaleFactor: 1.5, isMobile: true, hasTouch: true,
  })
  const page = await context.newPage()
  await page.goto(origin + path)
  return page
}
type Case = { step: Step; status: string; reason: RegExp; taps?: number; path?: string; origin?: string; view?: View; phone?: object }
async function check({ step, status, reason, taps = 0, path, origin, view = {}, phone }: Case) {
  const page = await open(path, origin)
  try {
    const result = await drive(await devtools(page, view), [step], phone)
    const about = JSON.stringify([step, view, phone, result.last])
    assert.equal(result.last.status, status, about)
    assert.match(result.last.reason, reason, about)
    assert.equal(result.taps, taps, about)
    return result
  } finally { await page.context().close() }
}
// A few at a time keeps the browser responsive for the short waits.
async function all(cases: Case[]) {
  const queue = [...cases]
  await Promise.all(Array.from({ length: 4 }, async () => { for (let c; (c = queue.shift());) await check(c) }))
}

test("web steps accept only an HTML ID, a literal path, an origin position and exact options", () => {
  for (const more of [{}, { origin: 4 }, { label: "Our catalog", title: "Open it", timeoutMs: 30_000 }, { path: "/" }])
    assert(parse([tap("buy", more), see("title", more)]).success, JSON.stringify(more))
  for (const more of [
    { id: undefined }, { id: "#buy" }, { id: "a b" }, { id: "a:b" }, { id: "1a" }, { id: "x".repeat(129) },
    { path: undefined }, { path: "catalog" }, { path: "/a?b=1" }, { path: "/a#b" }, { path: "//host/a" }, { path: "/../a" },
    { path: "/a%2fb" }, { path: "http://127.0.0.1:18766/a" }, { origin: 5 }, { origin: -1 }, { origin: "https://a.example" },
    { label: "a\nb" }, { timeoutMs: 100 }, { selector: "button" }, { script: "1" }, { text: "typed" },
  ])
    assert(!parse([{ ...see("buy"), ...more }]).success, JSON.stringify(more))
  assert(!parse([tap("buy")]).success, "A tap cannot finish a journey")
  assert.equal(stepTitle(tap("buy")), "Tap ID buy on /catalog")
  assert.equal(exactAction(see("title", { label: "Our catalog", title: "Hidden", origin: 1 })),
    "Check that HTML ID title with label “Our catalog” is visible on WebView page /catalog, staging origin 1")
})

test("a registration ties each web step to a reviewed route and shows it in the review", async () => {
  init()
  saveConfig(configSchema.parse({ environments: { test: { url: "https://demo.example", resources: ["https://cdn.example"] } } }))
  const staging = bindStaging({ environment: "test", staging: { format: "qa.android.staging/v1", routes: [
    { path: "/catalog", method: "GET" }, { origin: "https://cdn.example", path: "/help", method: "GET" },
  ] } })
  const journey = (step: Step) => parse([step]).data!
  assert.equal(webProblem(journey(see("title")), staging), undefined)
  assert.equal(webProblem(journey(see("title", { origin: 1, path: "/help" })), staging), undefined)
  for (const more of [{ path: "/help" }, { origin: 1 }, { origin: 2 }, { path: "/catalog/" }])
    assert.match(webProblem(journey(see("title", more)), staging)!, /Step 1 · List/)
  assert.match(webProblem(journey(see("title")))!, /needs an Android staging policy/)
  const info = { package: app, version: "1", activity: app + ".Main", sha256: "0".repeat(64), size: 1 }
  assert(!definition.safeParse({ name: "shop", info, journey: journey(see("title")) }).success)
  const app1 = definition.parse({ name: "shop", info, journey: journey(see("title")), staging })
  assert.deepEqual(describe(app1).steps, [
    { action: "webVisible", title: "See ID title on /catalog", id: "title", origin: 0, path: "/catalog" }])
  const output = mkdtempSync(join(temp, "webview-"))
  const gateway = { directory: output, ports: 1, screenshots: false }
  for (const options of [{}, { gateway }]) {
    const result = await runJourney({ apk: "missing.apk", output, journey: journey(see("title", { origin: 1 })), ...options })
    assert.match(result.error!, /reviewed Android staging policy/)
  }
})

test("a journey moves from a native control to the web page and back to a native screen", { timeout: 60_000 }, async () => {
  const page = await open()
  const { results, notes } = await drive(await devtools(page, {}), [
    { action: "tap", label: "Open catalog", timeoutMs: 500 },
    see("title", { label: "Our catalog", timeoutMs: 5000 }),
    tap("buy", { label: "Buy" }), see("buy", { label: "Bought 1" }),
    tap("far"), see("far", { label: "Reached" }),
    tap("native"), { action: "visible", label: "Order placed", timeoutMs: 5000 },
  ], { native: true })
  assert.deepEqual(results.map((r) => r.status), Array(8).fill("pass"), JSON.stringify(results))
  const forwards = notes.filter((n) => n.forward)
  assert(forwards.length)
  assert(forwards.every((n) => n.forward === "localabstract:webview_devtools_remote_4321"))
  await page.context().close()
  const moved = await open()
  const next = await drive(await devtools(moved, {}), [tap("next"), see("result", { path: "/done", label: "Done", timeoutMs: 5000 })])
  assert.deepEqual(next.results.map((r) => r.status), ["pass", "pass"], JSON.stringify(next.results))
  assert.equal(next.taps, 1)
  await moved.context().close()
})

test("a readable page that misses the expectation fails, and ambiguity or a hidden page is inconclusive", { timeout: 90_000 }, () => {
  const fail = "fail", unclear = "inconclusive"
  return all([
    { step: see("absent"), status: fail, reason: /did not appear/ },
    { step: see("title", { label: "catalog" }), status: fail, reason: /expected label/ },
    { step: see("name", { label: "synthetic" }), status: fail, reason: /expected label/ },
    { step: see("send", { label: "Send it" }), status: "pass", reason: /Found/ },
    { step: see("ghost"), status: "pass", reason: /Found/ },
    { step: see("gone"), status: fail, reason: /not visible/ },
    { step: see("faint"), status: fail, reason: /not visible/ },
    { step: see("under"), status: fail, reason: /covered/ },
    { step: see("sticky"), path: "/catalog#sticky", status: "pass", reason: /Found/ },
    { step: tap("off"), status: fail, reason: /disabled/ },
    { step: see("title", { path: "/done" }), status: fail, reason: /page path/ },
    { step: see("title", { origin: 1 }), status: fail, reason: /page path/ },
    { step: see("title", { origin: 1 }), origin: "http://127.0.0.1:" + (first + 1), status: "pass", reason: /Found/ },
    { step: see("title"), path: "/catalog?id=1#x", status: "pass", reason: /Found/ },
    { step: see("title"), origin: outside, status: unclear, reason: /approved staging page/ },
    { step: see("twin"), status: unclear, reason: /More than one element/ },
    { step: see("title"), view: { copies: 2 }, status: unclear, reason: /More than one visible/ },
    { step: see("title"), view: { description: { visible: false } }, status: unclear, reason: /no debuggable/ },
    { step: see("title"), view: { description: { attached: false } }, status: unclear, reason: /no debuggable/ },
    { step: see("title"), view: { description: { width: 400 } }, status: unclear, reason: /match the WebView/ },
  ])
})

test("a tap never enters data, leaves the approved origins, reaches another app or repeats", { timeout: 90_000 }, () => {
  const status = "inconclusive"
  return all([
    ...["name", "secret", "wrap"].map((id) => ({ step: tap(id), status, reason: /accepts input/ })),
    ...["out", "scheme", "post"].map((id) => ({ step: tap(id), status, reason: /outside the approved/ })),
    { step: tap("buy"), view: { package: "org.example.other" }, status, reason: /does not belong/ },
    { step: tap("buy"), phone: { debuggable: false }, status, reason: /debuggable APK/ },
    { step: tap("buy"), phone: { uid: "10200" }, status, reason: /complete answer/ },
    { step: tap("buy"), phone: { pid: "4321 4322" }, status, reason: /complete answer/ },
    { step: tap("buy"), phone: { owner: "org.example.other" }, status: "fail", reason: /foreground/ },
    { step: tap("buy"), phone: { owner: "com.android.permissioncontroller" }, status, reason: /permission/ },
    { step: tap("buy"), phone: { covers: [[0, 0, 540, 1140]] }, status, reason: /another window/ },
    { step: tap("buy"), phone: { frames: [[0, 900, 540, 1059]] }, status, reason: /another window/ },
    { step: tap("buy"), phone: { lost: true }, status, reason: /confirm that the tap/, taps: 1 },
    ...["refused", "silent"].map((forward) => ({ step: tap("buy"), phone: { forward }, status, reason: /did not respond/ })),
  ])
})

test("only the page's own report of the touch confirms a tap, whatever happens to the connection", { timeout: 60_000 }, async () => {
  const unclear = { status: "inconclusive", reason: /confirm that the tap/, taps: 1 }
  const hit = { status: "pass", reason: /Tapped/, taps: 1 }
  const leave = (page: Page) => page.goto(`http://127.0.0.1:${first}/done`)
  await all([
    // Lost, left or closed without a touch. Each of these looks like a tap that worked.
    { step: tap("next"), ...unclear, view: { touch: async (_, __, link) => link.close() } },
    { step: tap("next"), ...unclear, view: { touch: leave } },
    { step: tap("next"), ...unclear, view: { touch: (page) => page.close() } },
    { step: tap("next"), ...unclear, view: { touch: async (page, tap) => { await leave(page); await tap() } } },
    // A real touch, but on another element or after the ID became ambiguous.
    { step: tap("buy"), ...unclear, view: { touch: (page) => page.touchscreen.tap(20, 60) } },
    { step: tap("buy"), ...unclear, view: { touch: async (page, tap) => {
      await page.evaluate(() => { document.body.append(Object.assign(document.createElement("i"), { id: "buy" })) })
      await tap()
    } } },
    // A report under another name or from another document.
    { step: tap("buy"), ...unclear, view: { touch: async (_, __, link) => link.forge({
      method: "Runtime.bindingCalled", params: { name: "qa" + "0".repeat(32), payload: "yes", executionContextId: 1, note: "x".repeat(40) },
    }) } },
    // The touch arrived first, then the page left, closed or lost its connection.
    { step: tap("next"), ...hit, view: { touch: async (page, tap, link) => { await tap(); await page.waitForURL("**/done?*"); link.close() } } },
    { step: tap("next"), ...hit, view: { touch: async (page, tap) => { await tap(); await page.waitForURL("**/done?*"); await page.close() } } },
    { step: tap("buy"), ...hit, view: { touch: async (page, tap) => { await tap(); await page.close() } } },
  ])
})

test("the page can neither see nor imitate the confirmation of a tap", { timeout: 30_000 }, async () => {
  for (const real of [false, true]) {
    const page = await open()
    // The page forges touches on the control, calls every function that appears in its window
    // and replaces the one a listener would need.
    await page.evaluate(() => {
      const added: string[] = [], buy = document.querySelector("#buy")!
      Object.assign(window, { added, forged: 0, addEventListener: () => {} })
      const known = new Set(Reflect.ownKeys(window))
      setInterval(() => {
        buy.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, pointerType: "touch", isPrimary: true }))
        ;(window as any).forged++
        for (const key of Reflect.ownKeys(window)) if (!known.has(key)) {
          added.push(String(key))
          try { (window as any)[key]("yes") } catch {}
        }
      }, 5)
    })
    let seen: { added: string[]; forged: number } | undefined
    const { last, taps } = await drive(await devtools(page, { touch: async (page, tap) => {
      const before = await page.evaluate(() => (window as any).forged)
      await page.waitForFunction((n) => (window as any).forged > n + 5, before)
      if (real) await tap()
      seen = await page.evaluate(() => ({ added: (window as any).added, forged: (window as any).forged }))
    } }), [tap("buy")])
    assert.equal(last.status, real ? "pass" : "inconclusive", last.reason)
    assert.equal(taps, 1)
    assert.deepEqual(seen!.added, [])
    await page.context().close()
  }
})

test("broken, silent and oversized debugging answers end within the limits without their contents", { timeout: 60_000 }, async () => {
  const frame = (size: number) => { const b = Buffer.alloc(10); b[0] = 0x81; b[1] = 127; b.writeBigUInt64BE(BigInt(size), 2); return b }
  const replies: Record<string, (socket: { write(b: Buffer): unknown; destroy(): unknown }) => void> = {
    closed: (s) => s.destroy(), silent: () => {}, huge: (s) => s.write(frame(2 ** 40)),
    text: (s) => s.write(Buffer.concat([Buffer.from([0x81, 14]), Buffer.from("private-detail")])),
    masked: (s) => s.write(Buffer.from([0x81, 0x80, 0, 0, 0, 0])),
  }
  await Promise.all(Object.entries(replies).map(async ([name, answer]) => {
    const server = createServer((req, res) => {
      const description = JSON.stringify({ attached: true, visible: true, empty: false, screenX: 0, screenY: 60, width: 540, height: 999 })
      res.end(JSON.stringify(req.url === "/json/version" ? { "Android-Package": app } : req.url === "/json/list"
        ? [{ type: "page", id: "A1", url: `http://127.0.0.1:${first}/catalog`, description }] : { web: true }))
    })
    server.on("upgrade", (req, socket) => {
      const accept = createHash("sha1").update(req.headers["sec-websocket-key"] + "258EAFA5-E914-47DA-95CA-C5AB0DC85B11").digest("base64")
      socket.write("HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: " + accept + "\r\n\r\n")
      answer(socket)
    })
    const { last, taps } = await drive(await listen(server), [tap("buy")])
    assert.equal(last.status, "inconclusive", name)
    assert.equal(last.reason, "The WebView debugging connection did not give a complete answer.", name)
    assert.equal(taps, 0)
  }))
})
