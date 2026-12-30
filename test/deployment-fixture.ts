import assert from "node:assert/strict"
import { once } from "node:events"
import { createServer } from "node:http"
import type { TestContext } from "node:test"
import type { Page } from "playwright-core"
import { launch } from "../src/browser.ts"
import { collections, editCollection, storeTest } from "../src/collections.ts"
import { init, saveConfig } from "../src/local.ts"
import { configSchema } from "../src/model.ts"
import { journeyRequest } from "../src/journey.ts"
import { frozen, plan } from "../src/plan.ts"
import { serve } from "../src/server.ts"

export const crowd = 56

// A working team: a shop with mixed tests, a service with many, a site
// that has none yet and enough other environments to need a search.
export async function team(t: TestContext) {
  init()
  const calls: string[] = []
  const state = { healthy: true, stock: true }
  const site = createServer((req, res) => {
    calls.push(req.method + " " + req.url)
    if (req.url!.startsWith("/api/")) {
      res.setHeader("Content-Type", "application/json")
      return res.end(JSON.stringify({ ...state, version: "2.8.0" }))
    }
    res.setHeader("Content-Type", "text/html")
    res.end('<!doctype html><html lang="en"><title>Shop</title><main><h1>Lamps and lighting</h1><label>Search products <input></label></main></html>')
  }).listen(0, "127.0.0.1")
  await once(site, "listening")
  t.after(() => { site.closeAllConnections(); site.close() })
  const address = site.address()
  assert(address && typeof address !== "string")
  const url = "http://127.0.0.1:" + address.port + "/"
  const sources = { status: { kind: "http", path: "/api/status", title: "Service status", format: "json" } }
  const others = ["checkout-preview", "design-system", "help-centre", "partner-portal", "returns-eu", "status-page"]
  saveConfig(configSchema.parse({
    environments: {
      storefront: { url, sources }, catalog: { url, sources },
      "marketing-site-spring-campaign": { url: "https://spring-campaign.preview.shop.invalid" },
      ...Object.fromEntries(others.map((name) => [name, { url: "https://" + name + ".staging.shop.invalid" }])),
    },
  }))
  async function save(name: string, request: object) {
    const p = await plan({ usePi: false, environmentData: false, ...request })
    storeTest([name, frozen(p), p.revision])
  }
  const api = (target: string, name: string, goal: string, path = "/healthy") => save(name, {
    target, goal,
    probes: [{ id: "status", title: goal, read: { source: "status", op: "equals", path, value: true } }],
  })
  const web = (target: string, name: string, goal: string, widths = [390, 1280]) => save(name, { target, goal, widths })

  await web("storefront", "home-page", 'Acceptance criteria\n- heading "Lamps and lighting"')
  await save("find-a-lamp", journeyRequest({
    site: "storefront", goal: "Visitors can search the catalogue from the home page and keep what they typed",
    widths: [390, 1280], screenshots: true,
    steps: [
      { do: "fill", name: "Search products", text: "lamp" },
      { do: "see", text: "Lamps and lighting" },
    ],
  }))
  await api("storefront", "service-health", "The service reports that it is healthy")
  await api("storefront", "stock-available", "Stock levels are available to guests", "/stock")
  await web("storefront", "returns-policy-is-readable-on-small-screens", 'heading "Lamps and lighting"', [320])
  // This test needs a model, so a deployment check cannot run it.
  storeTest(["gift-card-review", { target: "storefront", goal: "Review the gift card purchase", usePi: true }, "unused"])

  for (let i = 1; i <= crowd; i++) {
    const id = String(i).padStart(2, "0")
    if (i % 4) await web("catalog", "product-page-" + id, 'heading "Lamps and lighting"')
    else await api("catalog", "product-api-" + id, "Product " + id + " is in stock", i === 4 ? "/stock" : "/healthy")
  }
  if (!collections().length) editCollection({ op: "create", title: "Smoke", tests: ["product-page-01", "product-api-04"] })
  return { calls, state, url }
}

export const phones = {
  journeys: [
    { name: "first-launch", title: "First launch", package: "com.example.shop", version: "2.8.0", sha256: "ab".repeat(32), size: 100, identity: "x", steps: [{ action: "tap", title: "Tap Start" }, { action: "visible", title: "See Welcome" }] },
    { name: "offline-basket", title: "Basket survives offline", package: "com.example.shop", version: "2.8.0", sha256: "cd".repeat(32), size: 100, identity: "y", steps: [{ action: "visible", title: "See Basket" }] },
  ],
  unavailable: [],
}

export async function workbench(t: TestContext, width = 320) {
  const ui = await serve(0)
  t.after(() => ui.close())
  const browser = await launch()
  t.after(() => browser.close())
  const page = await browser.newPage({ viewport: { width, height: 825 } })
  page.setDefaultTimeout(9000)
  const errors: string[] = []
  page.on("pageerror", (e) => errors.push(e.message))
  const go = async (path: string) => { await page.goto(ui.url + "/#" + path) }
  return { page, errors, go }
}
export const withPhones = (page: Page) => page.route("**/api/android", (route) => route.fulfill({ json: phones }))
