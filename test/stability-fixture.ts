import { temp } from "./support.ts"
import assert from "node:assert/strict"
import { spawn } from "node:child_process"
import { once } from "node:events"
import { createServer } from "node:http"
import { join } from "node:path"
import type { TestContext } from "node:test"
import { storeTest } from "../src/collections.ts"
import { init, root, saveConfig } from "../src/local.ts"
import { configSchema } from "../src/model.ts"
import { frozen, plan } from "../src/plan.ts"

type Reply = { status?: number; body?: unknown; html?: string; hold?: Promise<unknown> }

// Each path answers from its own queue and then repeats its last reply.
export async function deploy(t: TestContext, name: string, replies: Record<string, Reply[]>) {
  init()
  const calls: string[] = []
  const site = createServer(async (req, res) => {
    const path = req.url!.split("?")[0]!
    if (path === "/favicon.ico") return res.writeHead(204).end()
    calls.push(path)
    const queue = replies[path] ?? [{ status: 404, body: {} }]
    const reply = queue.length > 1 ? queue.shift()! : queue[0]!
    await reply.hold
    res.writeHead(reply.status ?? 200, { "Content-Type": reply.html ? "text/html" : "application/json" })
    res.end(reply.html ?? JSON.stringify(reply.body))
  }).listen(0, "127.0.0.1")
  await once(site, "listening")
  t.after(() => {
    site.closeAllConnections()
    site.close()
  })
  const addr = site.address()
  assert(addr && typeof addr !== "string")
  saveConfig(
    configSchema.parse({
      environments: {
        [name]: {
          url: "http://127.0.0.1:" + addr.port + "/",
          sources: {
            health: { kind: "http", path: "/health", title: "Service health", format: "json" },
            build: { kind: "http", path: "/build", title: "Build", format: "json" },
          },
        },
      },
    }),
  )
  // Returns a synchronous save so that a test can edit at an exact moment.
  async function draft(test: string, value: unknown = true) {
    const p = await plan({
      target: name,
      goal: "Check " + test,
      usePi: false,
      environmentData: false,
      probes: [
        { id: "status", title: "Service answers", read: { source: "health", op: "status", value: 200 } },
        { id: "ready", title: "Service is ready", read: { source: "health", path: "/ready", op: "equals", value } },
      ],
    })
    return () => storeTest([test, frozen(p), p.revision])
  }
  const api = async (test: string, value?: unknown) => void (await draft(test, value))()
  async function page(test: string, goal: string, widths = [390]) {
    const p = await plan({ target: name, goal, usePi: false, environmentData: false, widths })
    storeTest([test, frozen(p), p.revision])
  }
  return { calls, api, draft, page }
}

export function cli(args: string[], started?: (line: string, stop: (signal?: NodeJS.Signals) => void) => void) {
  const child = spawn(process.execPath, [join(root, "src/cli.ts"), "stability", ...args], {
    cwd: temp,
    timeout: 60000,
  })
  let stdout = ""
  let stderr = ""
  child.stdout.on("data", (b) => (stdout += b))
  child.stderr.on("data", (b) => {
    stderr += b
    started?.(String(b), (signal = "SIGINT") => child.kill(signal))
  })
  return once(child, "close").then(([code]) => ({
    code: code as number,
    stdout,
    stderr,
    json: () => JSON.parse(stdout),
  }))
}
