import { temp } from "./support.ts"
import { test } from "node:test"
import assert from "node:assert/strict"
import { createServer } from "node:http"
import { once } from "node:events"
import { join } from "node:path"
import { init, write, saveConfig } from "../src/local.ts"
import { configSchema, roles } from "../src/model.ts"
import { hasPi } from "../src/pi.ts"
import { plan } from "../src/plan.ts"
import { start } from "../src/run.ts"

test(
  "Pi CLI uses a local test provider for all four roles and cannot change a verdict",
  { skip: !hasPi(), timeout: 60000 },
  async (t) => {
    init()
    const calls: string[] = []
    const server = createServer(async (req, res) => {
      const parts = []
      for await (const part of req) parts.push(part)
      const data = JSON.parse(Buffer.concat(parts).toString("utf8"))
      calls.push(JSON.stringify(data))
      const text =
        data.model === "planner"
          ? { checks: ["validation"], gaps: [] }
          : data.model === "executor"
            ? { check: "layout", reason: "Inspect the layout as well." }
            : { text: "The model suggests a pass." }
      res.writeHead(200, { "Content-Type": "text/event-stream" })
      const chunk = { id: "test", object: "chat.completion.chunk", created: 1, model: data.model }
      const push = (delta: object, finish_reason: string | null) =>
        res.write(
          "data: " + JSON.stringify({ ...chunk, choices: [{ index: 0, delta, finish_reason }] }) + "\n\n",
        )
      push({ role: "assistant", content: JSON.stringify(text) }, null)
      push({}, "stop")
      res.end("data: [DONE]\n\n")
    })
    server.listen(0, "127.0.0.1")
    await once(server, "listening")
    t.after(() => {
      server.closeAllConnections()
      server.close()
    })
    const addr = server.address()
    assert(addr && typeof addr !== "string")
    write(join(temp, "pi", "models.json"), {
      providers: {
        localtest: {
          baseUrl: "http://127.0.0.1:" + addr.port + "/v1",
          api: "openai-completions",
          apiKey: "dummy",
          models: roles.map((id) => ({ id })),
        },
      },
    })
    saveConfig(
      configSchema.parse({
        models: Object.fromEntries(
          roles.map((role) => [role, { model: "localtest/" + role, thinking: "off" }]),
        ),
      }),
    )
    const p = await plan({ target: "sample", goal: "Test the title", widths: [320], usePi: true })
    assert.equal(p.source, "pi")
    assert.deepEqual(
      p.checks.map((c) => c.id),
      ["validation"],
    )
    const r = await start(p).done
    assert.equal(r.verdict, "fail")
    assert(r.rows.some((row) => row.id === "layout"))
    assert.equal(r.notes.reporter, "The model suggests a pass.")
    assert.equal(calls.length, 4)
    for (const payload of calls) {
      assert(!payload.includes("Field notes"))
      assert(!payload.includes("shot-"))
      assert(!payload.includes("storageState"))
      assert(!JSON.parse(payload).tools?.length)
    }
  },
)
