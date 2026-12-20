import "./support.ts"
import { test } from "node:test"
import assert from "node:assert/strict"
import { once, EventEmitter } from "node:events"
import { createServer } from "node:http"
import type { Page } from "playwright-core"
import { plan } from "../src/plan.ts"
import { start } from "../src/run.ts"
import { init } from "../src/local.ts"
import { replayClick } from "../src/replay-click.ts"

init()
test("a saved test waits for the lazy view before activating its Back button", async (t) => {
  const paths: string[] = []
  const site = createServer((req, res) => {
    paths.push(req.url!)
    if (req.url === "/view.js") {
      res.setHeader("Content-Type", "application/javascript")
      setTimeout(() => res.end('fetch("/data").then(r => r.text()).then(s => { state = s })'), 320)
    } else if (req.url === "/data") {
      setTimeout(() => res.end("Loaded"), 210)
    } else {
      res.setHeader("Content-Type", "text/html")
      res.end(`<!doctype html>
        <main>
          <h1>Home</h1>
          <button onclick="openView()">Next</button>
          <button onclick="document.querySelector('output').textContent = state">Back</button>
          <output></output>
        </main>
        <script>
          let state = "Old view"
          function openView() {
            document.querySelector("h1").textContent = "Details"
            const s = document.createElement("script")
            s.src = "/view.js"
            document.head.append(s)
          }
        </script>`)
    }
  })
  site.listen(0, "127.0.0.1")
  await once(site, "listening")
  t.after(() => {
    site.closeAllConnections()
    site.close()
  })
  const addr = site.address()
  assert(addr && typeof addr !== "string")
  const goal = "Return from the loaded view"
  const p = await plan({
    target: "http://127.0.0.1:" + addr.port,
    widths: [390],
    goal,
    usePi: false,
    recording: {
      actions: [
        { op: "click", role: "button", name: "Next" },
        { op: "click", role: "button", name: "Back" },
        { op: "checkpoint", state: "text", text: "Loaded", selector: "output", id: "return" },
      ],
      checkpoints: [{ id: "return", title: goal, expected: "Loaded", requirement: goal }],
    },
  })
  const run = await start(p).done
  assert.equal(run.rows.find((row) => row.id === "return")?.status, "pass", JSON.stringify(run.rows))
  assert.equal(paths.filter((s) => s === "/data").length, 1)
})
test("a replay never retries, ignores unrelated loads and detaches listeners on errors and cancellation", async () => {
  const event = Object.assign(new EventEmitter(), {
    url: () => "https://test.invalid/",
    isClosed: () => false,
  })
  const page = event as unknown as Page
  const stop = new AbortController()
  let clicks = 0
  const slow = { url: event.url, resourceType: () => "fetch" }
  await replayClick(page, stop.signal, async () => {
    clicks++
    event.emit("request", { ...slow, url: () => "https://different.invalid/" })
    event.emit("request", { ...slow, resourceType: () => "image" })
  })
  assert.equal(clicks, 1)
  await assert.rejects(
    replayClick(page, stop.signal, async () => {
      clicks++
      throw Error("blocked")
    }),
    /blocked/,
  )
  await assert.rejects(
    replayClick(page, stop.signal, async () => {
      clicks++
      event.emit("request", slow)
      stop.abort()
    }),
    { name: "AbortError" },
  )
  assert.equal(clicks, 3)
  assert.deepEqual(event.eventNames(), [])
})
