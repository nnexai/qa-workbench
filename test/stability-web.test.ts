import { temp } from "./support.ts"
import { cli, deploy } from "./stability-fixture.ts"
import { accessible, fits } from "./web-checks.ts"
import assert from "node:assert/strict"
import { join } from "node:path"
import { test } from "node:test"
import { pathToFileURL } from "node:url"
import axe from "axe-core"
import { launch } from "../src/browser.ts"
import { testAdvice } from "../src/stability/advice.ts"
import { serve } from "../src/server.ts"

const shop = (button: string) => ({
  html: `<!doctype html><html lang="en"><meta name="viewport" content="width=device-width"><title>Shop</title>
<main><h1>Orders</h1>${button}</main></html>`,
})
const ready = shop("<button>Checkout</button>")

test("an intermittent page and a steady API produce one accurate, portable report", { timeout: 90000 }, async (t) => {
  const { page, api } = await deploy(t, "shop", {
    // Each run opens 390 px, then 1280 px. Only the second phone visit is broken.
    "/": [ready, ready, shop(""), ready],
    "/health": [{ body: { ready: true } }],
  })
  await page("shop-checkout", 'Acceptance criteria\n- heading "Orders"\n- button "Checkout"', [390, 1280])
  await api("shop-health")
  const base = ["--environment", "shop", "--tests", "shop-checkout,shop-health", "--runs", "3"]
  const preview = await cli([...base, "--plan"])
  assert.equal(preview.code, 0, preview.stderr + preview.stdout)
  const out = join(temp, "shop.html")
  const done = await cli([...base, "--expect", preview.json().stamp, "--out", out])
  assert.equal(done.code, 1, done.stderr + done.stdout)
  const s = done.json()
  assert.equal(s.finding, "unstable")
  assert.equal(s.headline, "1 of 2 tests gave contradictory results.")
  const [checkout, health] = s.tests
  assert.deepEqual(checkout.results.map((r: { status: string }) => r.status), ["pass", "fail", "pass"])
  assert.equal(checkout.checks.length, 1, JSON.stringify(checkout.checks))
  assert.match(checkout.checks[0].title, /Checkout/)
  assert.equal(checkout.checks[0].width, 390)
  assert.match(checkout.next[1], /qa compare [0-9a-f-]{36} [0-9a-f-]{36}$/)
  assert.match(checkout.next.join(" "), /only at 390 px/)
  assert.doesNotMatch(testAdvice(checkout, false, [390]).join(" "), /only at/)
  assert.equal(health.agreement, "same")
  assert.equal(health.outcome, "pass")

  const ui = await serve(0)
  t.after(() => ui.close())
  const browser = await launch()
  t.after(() => browser.close())
  const tab = await browser.newPage({ viewport: { width: 320, height: 760 } })
  const problems: string[] = []
  tab.on("console", (m) => m.type() === "error" && problems.push(m.text()))
  await tab.goto(pathToFileURL(out).href)
  await tab.getByText("1 of 2 tests gave contradictory results.").waitFor()
  await tab.getByRole("heading", { name: "shop-checkout" }).waitFor()
  assert.deepEqual(
    await tab.getByRole("list", { name: "Results in order" }).first().getByRole("listitem").allInnerTexts(),
    ["1 Passed", "2 Failed", "3 Passed"],
  )
  await tab.getByText("Original runs of shop-health").click()
  if (process.env.QA_SHOT) await tab.screenshot({ path: process.env.QA_SHOT, fullPage: true })
  // The page blocks scripts by policy. Load axe through the debugger instead.
  await tab.evaluate(axe.source)
  await accessible(tab)
  await fits(tab)
  assert.deepEqual(problems, [])

  // Every measurement is an ordinary report in the app.
  await tab.goto(ui.url + "/" + s.measurements[1].view)
  await tab.getByText("1 of 2 saved tests passed").first().waitFor({ timeout: 10000 })
})
