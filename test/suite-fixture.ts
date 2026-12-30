import "./support.ts"
import assert from "node:assert/strict"
import { once } from "node:events"
import { createServer } from "node:http"
import type { TestContext } from "node:test"
import { storeTest } from "../src/collections.ts"
import { init, saveConfig } from "../src/local.ts"
import { configSchema } from "../src/model.ts"
import { frozen, plan } from "../src/plan.ts"

type Site = { url: string; build: string; healthy: boolean; hold?: (path: string) => Promise<void> | void }

// Real loopback sites with separate origins. Each records its own requests,
// so a test can prove which target was, or was not, contacted.
export async function sites(t: TestContext, ...names: string[]) {
  init()
  const calls: string[] = []
  const state: Record<string, Site> = {}
  for (const name of names) {
    const site: Site = (state[name] = { url: "", build: "rc-2", healthy: true })
    const server = createServer(async (req, res) => {
      calls.push(name + " " + req.url)
      await site.hold?.(req.url!)
      res.setHeader("Content-Type", "application/json")
      res.end(JSON.stringify(req.url === "/build" ? { version: site.build } : { healthy: site.healthy, note: "PrivateCanary" }))
    }).listen(0, "127.0.0.1")
    await once(server, "listening")
    t.after(() => { server.closeAllConnections(); server.close() })
    const address = server.address()
    assert(address && typeof address !== "string")
    site.url = "http://127.0.0.1:" + address.port + "/health"
  }
  const build = { kind: "http", path: "/build", title: "Build id", format: "json" }
  saveConfig(configSchema.parse({
    environments: Object.fromEntries(names.map((name) => [name, { url: state[name]!.url, sources: { build } }])),
  }))
  for (const name of names) await saveCheck(name, name + "-health")
  return { calls, state }
}

export async function saveCheck(target: string, name: string, title = "Healthy") {
  const p = await plan({
    target, goal: "Check " + target + " health", usePi: false, environmentData: false,
    probes: [{ id: "health", title, read: { source: "entry", path: "/healthy", op: "equals", value: true } }],
  })
  storeTest([name, frozen(p), p.revision])
}

export const suite = (...deployments: unknown[]) => ({ format: "qa.verify/v1", deployments })
export const release = { source: "build", path: "/version", expected: "rc-2" }
