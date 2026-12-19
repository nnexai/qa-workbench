import "./support.ts"
import { test } from "node:test"
import assert from "node:assert/strict"
import { createServer } from "node:http"
import { once } from "node:events"
import { init, saveConfig } from "../src/local.ts"
import { configSchema, type Recording } from "../src/model.ts"
import { plan, resolve } from "../src/plan.ts"
import { start, replay } from "../src/run.ts"
import { openPage, launch } from "../src/browser.ts"
import { actionSchema } from "../src/actions.ts"
import { httpEvidence } from "../src/http-observations.ts"
import { Observation } from "../src/observation.ts"

init()
const recording: Recording = {
  actions: [
    { op: "click", role: "button", name: "Keep draft" },
    { op: "checkpoint", id: "saved", selector: "h1", state: "text", text: "Draft ready" },
    { op: "guest_tab", tab: "second" },
    { op: "checkpoint", id: "shared", selector: "h1", state: "text", text: "Draft ready" },
    { op: "checkpoint", id: "own", selector: "p", state: "text", text: "New tab" },
    { op: "click", role: "button", name: "Discard draft" },
    { op: "checkpoint", id: "discarded", selector: "h1", state: "text", text: "Empty" },
    { op: "guest_tab", tab: "original" },
    { op: "wait", ms: 180 },
    { op: "checkpoint", id: "updated", selector: "h1", state: "text", text: "Empty" },
    { op: "checkpoint", id: "kept", selector: "p", state: "text", text: "Editor open" },
    { op: "guest_tab", tab: "second" },
    { op: "checkpoint", id: "untouched", selector: "p", state: "text", text: "Closed" },
    { op: "guest_tab", tab: "original" },
    { op: "audit", probe: "same-document", id: "same" },
    { op: "reload" },
    { op: "checkpoint", id: "reloaded", selector: "h1", state: "text", text: "Empty" },
  ],
  checkpoints: [
    "saved",
    "shared",
    "own",
    "discarded",
    "updated",
    "kept",
    "untouched",
    "same",
    "reloaded",
  ].map((id) => ({ id, title: id, expected: "Measured in the requested tab" })),
}
const goal =
  "Discard a draft in a second tab. The first tab should show an empty editor before and after reload."

test("a guest regression catches a stale tab before refresh and measures the fix on rerun", async (t) => {
  let live = false
  const routes: string[] = []
  const server = createServer((req, res) => {
    if (req.url === "/favicon.ico") {
      res.writeHead(204)
      return res.end()
    }
    routes.push(req.url!)
    res.setHeader("Content-Type", "text/html")
    res.end(`<!doctype html><title>Editor</title><h1></h1><p></p>
      <button onclick="remember()">Keep draft</button><button onclick="discard()">Discard draft</button>
      <script>
      function render(){
        document.querySelector("h1").textContent=localStorage.draft && document.cookie.includes("saved=yes")?"Draft ready":"Empty"
        document.querySelector("p").textContent=sessionStorage.editing||"New tab"
      }
      function remember(){
        history.pushState({},"","/edit")
        localStorage.draft="draft"
        document.cookie="saved=yes"
        sessionStorage.editing="Editor open"
        render()
      }
      function discard(){
        localStorage.removeItem("draft")
        sessionStorage.editing="Closed"
        render()
      }
      if(${live})window.addEventListener("storage",render)
      render()
      </script>`)
  })
  server.listen(0, "127.0.0.1")
  await once(server, "listening")
  t.after(() => {
    server.closeAllConnections()
    server.close()
  })
  const address = server.address()
  assert(address && typeof address !== "string")
  const target = "http://127.0.0.1:" + address.port + "/"
  const p = await plan({ target, goal, widths: [390], recording, screenshots: true })
  const stale = await start(p).done
  assert.deepEqual(routes, ["/", "/edit", "/edit"])
  const row = (id: string) => stale.rows.find((r) => r.id === id)!
  for (const item of recording.checkpoints) {
    assert.equal(
      row(item.id)?.status,
      item.id === "updated" ? "fail" : "pass",
      item.id + ": " + JSON.stringify(stale.events),
    )
  }
  assert.match(row("updated").actual, /Draft ready/)
  assert.match(row("discarded").steps!.join(" "), /second guest tab.*Discard draft · Second tab/)
  assert.match(row("updated").steps!.join(" "), /Switch to the original tab.*Original tab/)
  assert(row("updated").evidence && row("discarded").evidence)
  assert.notEqual(row("updated").evidence, row("discarded").evidence)
  assert.equal(stale.coverage.missing.length, 0)
  assert.equal(stale.verdict, "fail")
  live = true
  routes.length = 0
  const repaired = await start(replay(stale.id), { previous: stale.id }).done
  assert.deepEqual(routes, ["/", "/edit", "/edit"])
  assert.equal(repaired.coverage.missing.length, 0)
  assert(
    repaired.rows.filter((r) => !r.quality).every((r) => r.status === "pass"),
    JSON.stringify(repaired.rows),
  )
  assert.equal(repaired.baseline, stale.id)
})

test("only the runner's second tab is retained and both tabs keep the same permissions", async (t) => {
  const writes: string[] = []
  const server = createServer((req, res) => {
    if (req.method === "POST") {
      writes.push(req.url!)
      res.writeHead(204)
      return res.end()
    }
    if (req.url === "/background") {
      res.writeHead(503)
      return res.end()
    }
    res.setHeader("Content-Type", "text/html")
    res.end(`<h1>Drafts</h1><button onclick="window.open('/other')">Preview</button>`)
  })
  server.listen(0, "127.0.0.1")
  await once(server, "listening")
  t.after(() => {
    server.closeAllConnections()
    server.close()
  })
  const address = server.address()
  assert(address && typeof address !== "string")
  const url = "http://127.0.0.1:" + address.port + "/"
  saveConfig(
    configSchema.parse({
      environments: { site: { url, agentWritePaths: ["/draft"], agentCommitPaths: ["/publish"] } },
    }),
  )
  const p = await plan({ target: "site", goal, widths: [390], recording })
  const site = resolve("site")
  const browser = await launch()
  t.after(() => browser.close())
  const { tabs, context, traffic, page } = await openPage(browser, p, site, p.checks[0]!, 390)
  assert(tabs)
  const view = new Observation(page, site, String)
  const ref = (await view.snapshot()).controls.find((c) => c.name === "Preview")!.ref
  const second = await tabs.select("second")
  view.replacePage(second)
  assert.throws(() => view.expand({ ref }))
  assert.equal(second.url(), url)
  assert.notEqual(second, page)
  assert.equal(await tabs.select("original"), page)
  assert.equal(await tabs.select("second"), second)
  await second.evaluate(() => history.replaceState({}, "", "/?session=temporary"))
  await assert.rejects(tabs.select("original"), /plain address/)
  await second.evaluate(() => history.replaceState({}, "", "/"))
  await Promise.all(
    [page, second].map((tab) =>
      tab.evaluate(async () => {
        await fetch("/draft", { method: "POST" })
        await fetch("/publish", { method: "POST" }).catch(() => {})
      }),
    ),
  )
  assert.deepEqual(writes, ["/draft", "/draft"])
  assert.equal(traffic.denied, 2)
  traffic.interaction = { step: 3 }
  await page.evaluate(async () => {
    await fetch("/background")
  })
  await second.evaluate(async () => {
    await fetch("/background")
  })
  assert.deepEqual(
    httpEvidence(traffic)?.map((x) => [x.status, x.step, x.beforeInteraction]),
    [
      [503, undefined, undefined],
      [503, 3, undefined],
    ],
  )
  await second.getByRole("button").click()
  await new Promise((resolve) => setTimeout(resolve, 200))
  assert.deepEqual(
    context.pages().map((p) => p.url()),
    [url, url],
  )
  assert(!actionSchema.safeParse({ op: "guest_tab", tab: "other" }).success)
  assert(!actionSchema.safeParse({ op: "guest_tab", tab: "second", url }).success)
  await assert.rejects(plan({ target: "sample", goal, widths: [390], recording }), /Guest tabs/)
  const inspect = await openPage(browser, p, site, { ...p.checks[0]!, effect: "inspect" }, 390)
  assert.equal(inspect.tabs, undefined)
  await inspect.context.close()
  const submit = await openPage(browser, p, site, { ...p.checks[0]!, effect: "commit" }, 390)
  assert.equal(submit.tabs, undefined)
  await submit.context.close()
})
