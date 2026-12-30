import "./support.ts"
import assert from "node:assert/strict"
import { once } from "node:events"
import { readdirSync, readFileSync } from "node:fs"
import { createServer } from "node:http"
import { join } from "node:path"
import type { TestContext } from "node:test"
import { storeTest } from "../src/collections.ts"
import { journeyRequest, type Step } from "../src/journey.ts"
import { caseDir, configPath, init, saveConfig } from "../src/local.ts"
import { configSchema } from "../src/model.ts"
import { frozen, plan } from "../src/plan.ts"

init()
const products = ["Amber lamp", "Birch desk", "Cedar shelf"]

// Two deployments of one shop. Each records its own requests, so a test can
// prove which website was, or was not, contacted.
export async function shops(t: TestContext) {
  const calls: string[] = []
  const state = { broken: "" }
  const urls: Record<string, string> = {}
  for (const name of ["staging", "production"]) {
    const server = createServer((req, res) => {
      calls.push(name + " " + req.method + " " + req.url)
      if (req.headers.cookie || req.headers.authorization) return res.writeHead(403).end()
      const list = state.broken === name ? products.slice(1) : products
      if (req.url === "/api/items" || req.url === "/api/health") {
        res.setHeader("Content-Type", "application/json")
        return res.end(JSON.stringify(req.url === "/api/items" ? { items: products.map((name) => ({ name })) } : { status: "ok" }))
      }
      if (req.url !== "/shop") return res.writeHead(404).end()
      res.setHeader("Content-Type", "text/html; charset=utf-8")
      res.end(
        `<!doctype html><html lang="en"><title>Shop</title><meta name="viewport" content="width=device-width">
        <main><h1>Shop</h1><label>Find a product <input id="q" style="min-height:44px"></label>
        <button type="button" style="min-height:44px" onclick="document.querySelector('#found').textContent=[...document.querySelectorAll('li')].filter(e=>e.textContent.includes(q.value)).length+' found'">Find</button>
        <p id="found" role="status"></p><ul>${list.map((n) => "<li>" + n + "</li>").join("")}</ul></main></html>`,
      )
    }).listen(0, "127.0.0.1")
    await once(server, "listening")
    t.after(() => { server.closeAllConnections(); server.close() })
    urls[name] = "http://127.0.0.1:" + (server.address() as { port: number }).port + "/shop"
  }
  return { calls, state, urls }
}
export const endpoint = (path: string, extra: object = {}) => ({ kind: "http", title: "Endpoint " + path, path, format: "json", ...extra })
export const shared = { items: endpoint("/api/items"), health: endpoint("/api/health") }
export function configure(urls: Record<string, string>, staging: object = {}, production: object = {}) {
  const common = { widths: [390], sources: shared }
  saveConfig(configSchema.parse({
    environments: {
      staging: { url: urls.staging, ...common, ...staging },
      production: { url: urls.production, ...common, ...production },
    },
  }))
}
export async function save(name: string, request: object) {
  const p = await plan({ target: "staging", usePi: false, environmentData: false, ...request })
  return storeTest([name, frozen(p), p.revision])
}
export const search: Step[] = [
  { do: "fill", name: "Find a product", text: "desk" },
  { do: "click", kind: "button", name: "Find" },
  { do: "see", text: "1 found" },
]
export const journey = (steps: Step[] = search, extra: object = {}) =>
  journeyRequest({ site: "staging", goal: "Visitors can find a product", widths: [390], screenshots: true, steps, ...extra })
export const health = (extra: object = {}) => ({
  goal: "The shop is healthy",
  probes: [{ id: "status", title: "Status", read: { source: "health", path: "/status", op: "equals", value: "ok", ...extra } }],
})
export const compare = {
  goal: "The page lists every product",
  widths: [390],
  recording: {
    actions: [{ op: "match_api", id: "list", selector: "main li" }],
    checkpoints: [{ id: "list", title: "Products", expected: "Same list", api: { source: "items", path: "/items", itemPath: "/name", order: "same" } }],
  },
}
export async function guestTests() {
  await save("staging-smoke", { goal: "Page smoke test", checks: ["smoke"], widths: [320] })
  await save("find-product", journey())
  await save("product-list", compare)
  await save("staging-health", health())
}
export const guests = ["staging-smoke", "find-product", "product-list", "staging-health"]
export const copies = ["production-smoke", "production-find-product", "production-product-list", "production-health"]
// Everything that a reuse could touch, byte for byte.
export const workspace = () => [
  readFileSync(configPath, "utf8"),
  ...readdirSync(caseDir).sort().map((f) => f + readFileSync(join(caseDir, f), "utf8")),
]
export function untouched(before: string[]) {
  assert.deepEqual(workspace(), before)
}
