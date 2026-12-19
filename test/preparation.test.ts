import "./support.ts"
import assert from "node:assert/strict"
import { once } from "node:events"
import { createServer } from "node:http"
import { test } from "node:test"
import { init, saveConfig } from "../src/local.ts"
import { configSchema } from "../src/model.ts"
import { active, history } from "../src/run.ts"
import { serve } from "../src/server.ts"

test(
  "live planning can be observed and stopped without losing scope or leaking one-run values",
  { timeout: 20000 },
  async (t) => {
    init()
    saveConfig(configSchema.parse({ models: { planner: { model: "test/planner", thinking: "off" } } }))
    const page = createServer()
    page.listen(0, "127.0.0.1")
    await once(page, "listening")
    t.after(() => {
      page.closeAllConnections()
      page.close()
    })
    const address = page.address()
    assert(address && typeof address !== "string")
    const input = { target: "http://127.0.0.1:" + address.port, goal: "Check the preview", usePi: true }
    const ui = await serve(0)
    t.after(() => ui.close())
    const html = await (await fetch(ui.url)).text()
    const key = html.match(/name="qa-key" content="([^"]+)"/)?.[1]
    assert(key)
    const call = (path: string, data?: unknown) =>
      fetch(ui.url + "/api/" + path, {
        method: data ? "POST" : "GET",
        headers: { origin: ui.url, "X-QA-Key": key, "Content-Type": "application/json" },
        body: data ? JSON.stringify(data) : undefined,
      })
    for (const invalid of [
      { input, allowCommit: true },
      { input: { ...input, usePi: false } },
      { input: { ...input, checks: ["agent"] } },
      { input, values: { "bad field": "X" } },
      { input, collections: ["unknown"] },
    ])
      assert.equal((await call("launch", invalid)).status, 400)
    const visit = once(page, "request")
    const secret = "private-one-time-value"
    const res = await call("launch", { input, values: { draft: secret } })
    assert.equal(res.status, 202)
    const { id } = await res.json()
    await visit
    assert.deepEqual((await (await call("catalog")).json()).planning, { id, stage: "inspecting" })
    const inspect = async () => (await call("preparations/" + id)).json()
    const state = await inspect()
    assert.deepEqual(state.inputKeys, ["draft"])
    assert(!JSON.stringify(state).includes(secret))
    assert.equal((await call("launch", { input })).status, 400)
    assert.equal((await call("stop-planning", { id })).status, 200)
    assert.equal((await inspect()).stage, "cancelled")
    assert.equal((await (await call("catalog")).json()).planning, undefined)
    assert.equal((await call("stop-planning", { id })).status, 400)
    assert.equal(active(), undefined)
    assert.equal(history().length, 0)
  },
)
