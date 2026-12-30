import { once } from "node:events"
import { createServer } from "node:http"
import type { TestContext } from "node:test"

export type Mode = "shop" | "old" | "down" | "api" | "login" | "blank" | "away" | "bare" | "error"

// A small app-rendered shop. The first HTML is only a shell. The product list
// arrives later, and the old marker disappeared in a redesign.
const shell = (script: string) => `<!doctype html><html lang="en"><title>Shop</title><style>
  body{margin:0;font:16px sans-serif} header,main,aside,footer{padding:12px} .hidden{display:none}
  aside{display:none} @media(min-width:800px){aside{display:block} [data-testid="mobile-cart"]{display:none}}
</style><header data-testid="site-header"><a href="/">Shop</a></header>
<div id="root"></div><div class="page-loader" data-testid="page-loader">Loading</div>
<script>${script}</script></html>`
const content = (extra = "") => `
  <main data-testid="storefront"><h1 id="welcome-jane-doe">Welcome Jane Doe</h1>
  <section data-testid="product-grid"><h2>Lamps</h2>
    <article class="product-card" data-testid="product-item">Desk lamp</article>
    <article class="product-card" data-testid="product-item">Floor lamp</article></section>
  <form name="newsletter"><label>Email <input name="email-address" value="canary@example.test"></label></form>
  <p data-testid="order-48213-row">Order 48213</p><p id="css-1x2y3z">Generated</p>
  <p data-testid="session-token-value">PageCanary</p>
  <div class="private-area"><p data-testid="member-notes">Private</p></div>
  <button data-testid="mobile-cart">Cart</button>
  <p data-testid="hidden-summary" class="hidden">Hidden</p></main>
  <aside data-testid="filter-panel">Filters</aside>
  <div role="alert" data-testid="stock-notice">Low stock</div>${extra}
  <footer class="site-footer">Contact</footer>`
const app = (html: string) => shell(`
  setTimeout(async () => {
    const data = await fetch("/data").then((r) => r.json()).catch(() => ({}))
    document.querySelector("#root").innerHTML = ${JSON.stringify(html)}
    document.querySelector(".page-loader").remove()
  }, 250)`)

export async function shop(t: TestContext) {
  const state = { mode: "shop" as Mode, calls: [] as string[] }
  const server = createServer((req, res) => {
    state.calls.push(req.method + " " + req.url)
    const { mode } = state
    if (req.url === "/data") return res.setHeader("Content-Type", "application/json").end("{}")
    if (mode === "down") return res.writeHead(503, { "Content-Type": "text/html" }).end('<p id="outage-page">Down</p>')
    if (mode === "api") return res.setHeader("Content-Type", "application/json").end('{"status":"ready"}')
    if (mode === "away") return res.writeHead(302, { Location: "http://localhost:9/elsewhere" }).end()
    if (mode === "login" && req.url === "/") return res.writeHead(302, { Location: "/login" }).end()
    res.setHeader("Content-Type", "text/html; charset=utf-8")
    if (mode === "login")
      return res.end('<form id="login-form"><input type="password" aria-label="Password"><button>Sign in</button></form>')
    if (mode === "blank") return res.end('<div id="root"></div>')
    if (mode === "bare") return res.end("<main><h1>Shop</h1><p>Lamps</p></main>")
    if (mode === "error")
      return res.end(app(content()) + "<script>throw new Error('ScriptCanary')</script>")
    res.end(app(content(mode === "old" ? '<div data-testid="product-list">All lamps</div>' : "")))
  })
  server.listen(0, "127.0.0.1")
  await once(server, "listening")
  t.after(() => {
    server.closeAllConnections()
    server.close()
  })
  const addr = server.address()
  if (!addr || typeof addr === "string") throw new Error("No fixture address")
  return Object.assign(state, { url: "http://127.0.0.1:" + addr.port + "/" })
}
