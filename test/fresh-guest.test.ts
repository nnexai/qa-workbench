import "./support.ts"
import { test } from "node:test"
import assert from "node:assert/strict"
import { createServer } from "node:http"
import { once } from "node:events"
import { init, saveConfig } from "../src/local.ts"
import { configSchema, type Recording } from "../src/model.ts"
import { plan } from "../src/plan.ts"
import { start } from "../src/run.ts"

init()
test("a fresh guest can revisit original state after checking persistence without inheriting storage or write grants", async (t) => {
  const cookies: string[] = [],
    writes: string[] = []
  const server = createServer((req, res) => {
    if (req.url !== "/") {
      if (req.method === "POST") writes.push(req.url!)
      res.writeHead(204)
      return res.end()
    }
    cookies.push(req.headers.cookie ?? "")
    res.setHeader("Content-Type", "text/html")
    res.end(`<!doctype html><title>Welcome</title>
      <h1>Returning visitor</h1>
      <button onclick="remember()">Remember</button>
      <button onclick="fetch('/activity',{method:'POST'}).catch(()=>{})">Ping</button>
      <p>${"Explanation ".repeat(48)}<b>Required section</b> Always enabled</p>
      <script>
      if(!localStorage.visited&&!sessionStorage.visited&&!document.cookie)document.querySelector("h1").textContent="Welcome"
      function remember(){
        localStorage.visited="yes"
        sessionStorage.visited="yes"
        document.cookie="visit=yes"
      }
      </script>`)
  })
  server.listen(0, "127.0.0.1")
  await once(server, "listening")
  t.after(() => {
    server.closeAllConnections()
    server.close()
  })
  const addr = server.address()
  assert(addr && typeof addr !== "string")
  saveConfig(
    configSchema.parse({
      environments: {
        site: {
          url: "http://127.0.0.1:" + addr.port + "/",
          agentWritePaths: ["/activity"],
          screenshots: true,
        },
      },
    }),
  )
  const recording: Recording = {
    actions: [
      { op: "checkpoint", id: "first", selector: "h1", state: "text", text: "Welcome" },
      { op: "click", role: "button", name: "Remember" },
      { op: "reload" },
      { op: "checkpoint", id: "return", selector: "h1", state: "text", text: "Returning visitor" },
      { op: "fresh_guest" },
      { op: "checkpoint", id: "second", selector: "h1", state: "text", text: "Welcome" },
      { op: "checkpoint", id: "context", selector: "body", state: "contains", text: "Required section" },
      { op: "audit", probe: "same-document", id: "document" },
      { op: "click", role: "button", name: "Ping" },
      { op: "wait", ms: 100 },
      { op: "fresh_guest" },
    ],
    checkpoints: ["first", "return", "second", "context", "document"].map((id) => ({
      id,
      title: id,
      expected: "Recorded state",
    })),
  }
  const p = await plan({ target: "site", goal: "Check the first visit again", widths: [390], recording })
  const r = await start(p).done
  assert.deepEqual(cookies, ["", "visit=yes", ""], JSON.stringify(r.events))
  assert.deepEqual(writes, [])
  const row = (id: string) => r.rows.find((r) => r.id === id)
  for (const key of ["first", "return", "second", "context"])
    assert.equal(row(key)?.status, "pass", row(key)?.actual)
  assert.match(row("context")!.actual, /Required section Always enabled/)
  assert.match(row("document")!.actual, /2 top-level/)
  assert.equal(row("document")!.status, "fail")
  assert(row("restricted")?.blockedDetails?.includes("POST /activity"))
  assert.match(row("unreached")!.actual, /only once/)
  assert(row("second")?.steps?.some((s) => s.includes("fresh guest")))
  assert.notEqual(row("first")?.evidence, row("second")?.evidence)
})
