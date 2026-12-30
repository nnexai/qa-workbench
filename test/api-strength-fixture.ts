import { temp } from "./support.ts"
import assert from "node:assert/strict"
import { once } from "node:events"
import { readdirSync, readFileSync } from "node:fs"
import { createServer } from "node:http"
import { join } from "node:path"
import type { TestContext } from "node:test"
import { storeTest } from "../src/collections.ts"
import type { Reading } from "../src/evidence-spec.ts"
import { init, saveConfig } from "../src/local.ts"
import { configSchema } from "../src/model.ts"
import { frozen, plan } from "../src/plan.ts"

export const catalog = () => ({
  items: [
    { id: 1, name: "ValueCanary", price: 5, note: null as string | null },
    { id: 2, name: "SecondCanary", price: 6.5, note: "NoteCanary" },
  ],
  total: 2,
  meta: { page: 1 },
  apiKeyCanary: "SecretCanary",
  balances: { alicecanary: 1, bobcanary: 2 },
})
export const status: Omit<Reading, "source"> = { op: "status", value: 200 }

/** One loopback site whose response can be replaced between reads. */
export async function site(t: TestContext, name: string, format?: "json" | "csv") {
  init()
  const calls: string[] = []
  const reply = {
    status: 200,
    type: "application/json" as string | undefined,
    body: JSON.stringify(catalog()),
    before: async () => {},
  }
  const server = createServer(async (req, res) => {
    calls.push(req.method + " " + req.url)
    await reply.before()
    res.writeHead(reply.status, reply.type ? { "Content-Type": reply.type } : {}).end(reply.body)
  }).listen(0, "127.0.0.1")
  await once(server, "listening")
  t.after(() => {
    server.closeAllConnections()
    server.close()
  })
  const address = server.address()
  assert(address && typeof address !== "string")
  saveConfig(
    configSchema.parse({
      environments: {
        [name]: {
          url: "http://127.0.0.1:" + address.port + "/",
          fixtures: { words: { label: "Data" } },
          fixture: "words",
          sources: {
            feed: { kind: "http", title: "Feed", path: "/feed", format, showValues: true },
            build: { kind: "http", title: "Build", path: "/build" },
          },
        },
      },
    }),
  )
  async function save(test: string, reads: (Omit<Reading, "source"> & { source?: string })[], extra = {}) {
    const p = await plan({
      target: name,
      goal: "Check " + test,
      probes: reads.map((read, i) => ({ id: "check-" + (i + 1), title: "Rule " + (i + 1), read: { source: "feed", ...read } })),
      ...extra,
    })
    storeTest([test, frozen(p), p.revision])
    return p
  }
  return { calls, reply, save }
}

export function stored(dir = temp): string {
  return readdirSync(dir, { withFileTypes: true, recursive: true })
    .filter((f) => f.isFile())
    .map((f) => join(f.parentPath, f.name))
    .sort()
    .map((file) => file + "\n" + readFileSync(file, "utf8"))
    .join("\n")
}
