import assert from "node:assert/strict"
import { once } from "node:events"
import { createServer } from "node:http"
import type { TestContext } from "node:test"
import { saveConfig } from "../src/local.ts"
import { configSchema } from "../src/model.ts"
import { plan } from "../src/plan.ts"
import { start } from "../src/run.ts"

export type Mode = {
  /** Labels rendered by the page. Defaults to the API list. */
  page?: string[]
  api?: unknown
  status?: number
  type?: string
  /** Return a different API list from this read onwards, counting runner reads. */
  changed?: { after: number; list: string[] }
  style?: string
  delay?: number
  body?: string
}
export const names = ["Amber lamp", "Birch desk", "Cedar shelf", "Dune rug"]

// A small shop. The page fetches its own view, so the rendered list and the
// JSON endpoint can disagree the way a stale cache or a mapping bug would.
export async function shop(t: TestContext) {
  const state: { mode: Mode; reads: number; writes: string[]; credentials: number } = {
    mode: {},
    reads: 0,
    writes: [],
    credentials: 0,
  }
  const rows = (list: string[]) =>
    list.map((name, i) => ({ id: "id-" + i, name, note: "ApiOnlyCanary-" + i, stock: i }))
  const server = createServer((req, res) => {
    const { mode } = state
    if (req.method !== "GET") {
      state.writes.push(req.method + " " + req.url)
      return res.writeHead(204).end()
    }
    if (req.url === "/api/items") {
      state.reads++
      if (req.headers.cookie || req.headers.authorization) state.credentials++
      const list = mode.changed && state.reads >= mode.changed.after ? mode.changed.list : undefined
      res.writeHead(mode.status ?? 200, { "Content-Type": mode.type ?? "application/json" })
      return res.end(
        JSON.stringify(list ? { items: rows(list) } : (mode.api ?? { items: rows(names), "a@b.example": ["x"] })),
      )
    }
    if (req.url === "/view.json") {
      res.setHeader("Content-Type", "application/json")
      return setTimeout(() => res.end(JSON.stringify(mode.page ?? names)), mode.delay ?? 0)
    }
    if (req.url !== "/") return res.writeHead(204).end()
    res.setHeader("Content-Type", "text/html")
    res.setHeader("Set-Cookie", "visit=1")
    res.end(
      `<!doctype html><html lang="en"><title>Shop</title><meta name="viewport" content="width=device-width, initial-scale=1">
      <style>body{font:16px sans-serif;margin:16px;color:#222}li{padding:12px;border-bottom:1px solid #ccc}${mode.style ?? ""}</style>
      <main><h1>Shop</h1><nav aria-label="Sections"><a href="#one">Rooms</a> <a href="#two">Sale</a></nav>
      ${mode.body ?? ""}<button type="button" id="more">Show catalog</button>
      <ul class="catalog"></ul></main>
      <script>
        const list = document.querySelector("ul.catalog")
        fetch("/view.json").then((r) => r.json()).then((names) => {
          for (const name of names) {
            const li = document.createElement("li"), title = document.createElement("strong"), tag = document.createElement("small")
            title.textContent = name
            tag.textContent = "In stock"
            li.append(title, " ", tag)
            list.append(li)
          }
        })
        document.querySelector("#more").onclick = () => { list.classList.add("open"); fetch("/track", { method: "POST" }).catch(() => {}) }
      </script></html>`,
    )
  })
  server.listen(0, "127.0.0.1")
  await once(server, "listening")
  t.after(() => {
    server.closeAllConnections()
    server.close()
  })
  const address = server.address()
  assert(address && typeof address !== "string")
  return Object.assign(state, {
    url: "http://127.0.0.1:" + address.port + "/",
    rows,
    set(mode: Mode) {
      state.mode = mode
      state.reads = 0
    },
  })
}

type Site = Awaited<ReturnType<typeof shop>>
export function configure(site: Site, more: object = {}) {
  saveConfig(
    configSchema.parse({
      environments: {
        store: {
          url: site.url,
          screenshots: true,
          widths: [390],
          sources: { items: { kind: "http", title: "Items API", path: "/api/items", showValues: true } },
          ...more,
        },
      },
    }),
  )
}
export const request = (api: object = {}, opens: object[] = [], widths = [390]) => ({
  target: "store",
  goal: "The catalog matches the API",
  widths,
  recording: {
    actions: [...opens, { op: "match_api", id: "catalog", selector: "ul.catalog strong" }],
    checkpoints: [
      {
        id: "catalog",
        title: "Catalog",
        expected: "Same list",
        api: { source: "items", path: "/items", itemPath: "/name", order: "same", ...api },
      },
    ],
  },
})

export type Outcome = [name: string, mode: Mode, api: object, verdict: string, reason: RegExp]
export async function verifyOutcomes(t: TestContext, outcomes: Outcome[]) {
  const site = await shop(t)
  configure(site, { screenshots: false })
  for (const [name, mode, api, verdict, reason] of outcomes) {
    site.set(mode)
    const r = await start(await plan(request(api))).done
    assert.equal(r.verdict, verdict, name + " · " + JSON.stringify(r.rows))
    assert.match(r.rows.find((row) => row.id === "catalog")!.actual, reason, name)
    assert.equal(r.coverage.reached, verdict === "inconclusive" ? 0 : 1, name)
    assert(!JSON.stringify(r).includes("ApiOnlyCanary"), name)
  }
  assert.equal(site.credentials, 0)
}
