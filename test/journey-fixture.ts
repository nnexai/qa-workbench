import { once } from "node:events"
import { createServer } from "node:http"
import type { TestContext } from "node:test"
import { storeTest } from "../src/collections.ts"
import type { Journey } from "../src/journey.ts"
import { planJourney } from "../src/journey-run.ts"
import { loadCase } from "../src/local.ts"
import { frozen } from "../src/plan.ts"

/** Save a test from another window. Versions differ by their time of saving. */
export function saveElsewhere(name: string, request = loadCase(name).request, revision = loadCase(name).revision) {
  const before = loadCase(name).updated
  while (new Date().toISOString() <= before);
  storeTest([name, request, revision], undefined, undefined, before)
  return loadCase(name).updated
}
export async function saveJourneyElsewhere(name: string, journey: Journey) {
  const { plan } = await planJourney({ journey })
  return saveElsewhere(name, frozen(plan), plan.revision)
}

// A small deployed shop with the awkward parts of real sites. Results arrive
// late, the search box has only a placeholder and the page is long.
export async function shop(t: TestContext) {
  const state = { calls: [] as string[], heading: "Results for", broken: false, tracker: "", menu: "Menu", consent: false }
  const server = createServer((req, res) => {
    state.calls.push(req.method + " " + req.url)
    if (req.url === "/favicon.ico") return res.writeHead(204).end()
    res.setHeader("Content-Type", "text/html; charset=utf-8")
    res.end(`<!doctype html><html lang="en"><title>Shop</title>
<meta name="viewport" content="width=device-width">
<style>body{font:16px sans-serif;margin:16px}nav[hidden]{display:none}button,input,select{min-height:32px}</style>
${state.tracker ? `<img src="${state.tracker}" alt="" width="1" height="1">` : ""}
${state.consent ? `<div id="consent" style="position:fixed;inset:0;background:#fff"><button onclick="this.parentNode.remove()">Accept cookies</button></div>` : ""}
<header><h1>Corner shop</h1>
<button id="menu" aria-expanded="false">${state.menu}</button>
<nav id="nav" hidden><a href="#orders">Orders</a> <a href="#help">Help</a></nav></header>
<main>
<input id="q" type="search" placeholder="Search products">
<label>Sort by <select id="sort"><option>Relevance<option>Newest first</select></label>
<div role="tablist"><button role="tab" aria-selected="true">Details</button><button role="tab" aria-selected="false">Reviews</button></div>
<p id="panel">All about lamps</p>
<section id="results" aria-live="polite"></section>
<div><button class="more">View</button> <button class="more">View</button> <output id="view"></output></div>
<button id="basket">Add to basket</button> <button>Delete account</button> <button><svg width="9" height="9"></svg></button>
<p>${"Everything in this shop is made of recycled glass and brass. ".repeat(110)}</p>
<p id="end">Open until nine</p>
</main>
<script>
const $ = (s) => document.querySelector(s)
$("#menu").onclick = () => {
  if (${state.broken}) return
  $("#nav").hidden = !$("#nav").hidden
  $("#menu").setAttribute("aria-expanded", String(!$("#nav").hidden))
}
$("#q").onkeydown = (e) => {
  if (e.key !== "Enter") return
  const q = $("#q").value
  setTimeout(() => {
    $("#results").innerHTML = "<h2></h2>"
    $("#results h2").textContent = ${JSON.stringify(state.heading)} + " " + q
  }, 900)
}
document.querySelectorAll("[role=tab]").forEach((tab, i, all) => tab.onclick = () => {
  all.forEach((x) => x.setAttribute("aria-selected", String(x === tab)))
  $("#panel").textContent = i ? "Five stars from Ada" : "All about lamps"
})
document.querySelectorAll(".more").forEach((b, i) => b.onclick = () => { $("#view").textContent = "Lamp " + (i + 1) })
$("#basket").onclick = () => fetch("/basket", { method: "POST" }).then(() => { $("#view").textContent = "Added" })
</script></html>`)
  })
  server.listen(0, "127.0.0.1")
  await once(server, "listening")
  t.after(() => {
    server.closeAllConnections()
    server.close()
  })
  const address = server.address()
  if (!address || typeof address === "string") throw new Error("The fixture did not start.")
  return { state, url: "http://127.0.0.1:" + address.port + "/" }
}
