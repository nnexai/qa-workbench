import { register, timekeeper } from "./android-apps-fixture.ts"
import { saveCheck, sites } from "./suite-fixture.ts"
import { accessible, fits } from "./web-checks.ts"
import assert from "node:assert/strict"
import { test, type TestContext } from "node:test"
import axe from "axe-core"
import { launch } from "../src/browser.ts"
import { cases, config, loadCase } from "../src/local.ts"
import { serve } from "../src/server.ts"
import { open } from "../src/verify/jobs.ts"

async function workbench(t: TestContext) {
  const { calls, state } = await sites(t, "shop")
  await saveCheck("shop", "shop-second", "Still healthy")
  const ui = await serve(0)
  t.after(() => ui.close())
  const browser = await launch()
  t.after(() => browser.close())
  const page = await browser.newPage({ viewport: { width: 320, height: 640 } })
  page.setDefaultTimeout(9000)
  const errors: string[] = []
  page.on("pageerror", (e) => errors.push(e.message))
  await page.goto(ui.url)
  await page.evaluate(axe.source)
  const tab = (name: string) => page.getByRole("navigation", { name: "Main" }).getByRole("link", { name, exact: true })
  // The address changes before the page does. Wait for the header to follow.
  const at = (name: string) => page.locator(".main-tabs a[aria-current=page]").getByText(name, { exact: true }).waitFor()
  const button = (name: string) => page.getByRole("button", { name, exact: true })
  // The report on screen, once its evidence is complete.
  const report = async (previous = "") => {
    await page.waitForURL((url) => /^#runs\/report\/[\da-f-]{36}$/.test(url.hash) && !url.hash.endsWith(previous || "none"))
    const id = page.url().split("/").at(-1)!
    await button("Recheck evidence").waitFor({ timeout: 20000 })
    return { id, result: (await open(id, true)).verified!.result }
  }
  return { page, base: ui.url, calls, state, errors, tab, at, button, report }
}

test("saved checks run from Apps, lead to their evidence and repeat with the same selection", { timeout: 60000 }, async (t) => {
  const { page, base, calls, state, errors, tab, at, button, report } = await workbench(t)
  state.shop!.healthy = false
  await page.getByRole("link", { name: /^shop/ }).click()
  await page.getByText("2 of 2 ready").waitFor()
  await accessible(page)
  await fits(page)
  await page.setViewportSize({ width: 320, height: 640 })
  assert.deepEqual(calls, [])
  await button("Run checks").click()
  const first = await report()
  assert.equal(first.result.verdict, "fail")
  const rows = first.result.items[0]!.rows
  assert.equal(rows.length, 2)
  assert.deepEqual(calls, ["shop /health", "shop /health"])

  // From the failure to its proof, and back to the report it belongs to.
  await page.locator('main a[href="#runs/' + rows[0]!.run + '"]').first().click()
  await page.waitForURL(base + "/#runs/" + rows[0]!.run)
  await at("Results")
  await page.locator(".result-parent a").click()
  await page.waitForURL(base + "/#runs/report/" + first.id)

  // Repeating is a preview first. The fixed site then passes both checks.
  state.shop!.healthy = true
  await button("Run again").click()
  const dialog = page.getByRole("dialog", { name: "Review selection" })
  await dialog.getByText("2 of 2 saved tests ready").waitFor()
  await accessible(page)
  await fits(page)
  assert.equal(calls.length, 2)
  await dialog.getByRole("button", { name: "Start run" }).click()
  const second = await report(first.id)
  assert.equal(second.result.verdict, "pass")
  assert.deepEqual(second.result.items[0]!.rows.map((r) => r.id), rows.map((r) => r.id))
  assert.equal(calls.length, 4)
  assert.equal((await open(first.id, true)).verified!.result.verdict, "fail")

  await tab("Results").click()
  const results = page.getByRole("region", { name: "Results" })
  await results.locator('a[href="#runs/report/' + second.id + '"]').first().waitFor()
  await results.locator('a[href="#runs/report/' + first.id + '"]').first().waitFor()
  // The rows identify what ran, even when both report titles are the same.
  const scope = results.locator('.result-link[href="#runs/report/' + second.id + '"] .result-scope')
  assert.equal(await scope.innerText(), "Report · " + rows.map((r) => r.id).join(", "))
  assert.deepEqual(errors, [])
})

test("a pasted API is saved with its report, then found under Tests while Android stays with its app", { timeout: 60000 }, async (t) => {
  register("timer")
  const { page, base, calls, state, errors, tab, at, button, report } = await workbench(t)
  const before = cases().map((c) => c.name)
  const address = state.shop!.url.replace("/health", "/build")
  await page.getByRole("textbox", { name: "Page or API address" }).fill(address)
  await page.getByRole("combobox", { name: "Test type" }).selectOption("json")
  await button("Review test").click()
  await page.getByRole("heading", { name: "Review test" }).waitFor()
  await page.getByText(address, { exact: true }).waitFor()
  await accessible(page)
  assert.deepEqual([calls, cases().map((c) => c.name)], [[], before])
  const destination = page.getByRole("radiogroup", { name: "Save as" })
  await destination.getByRole("radio", { name: /^Add to shop / }).waitFor()
  assert.equal(await destination.getByRole("radio", { checked: true }).count(), 0)
  await destination.getByRole("radio", { name: "New app" }).check()
  await page.getByLabel("App name").fill("shop-build")
  await page.getByLabel("Test name").fill("build-api")
  await button("Save and run").click()
  const { result } = await report()
  assert.equal(result.verdict, "pass")
  assert.deepEqual(calls, ["shop /build"])
  // The existing site and its checks are untouched.
  assert.equal(config().environments.shop!.url, state.shop!.url)
  assert.equal(loadCase("build-api").request.target, "shop-build")
  assert.deepEqual(cases().map((c) => c.name).filter((n) => n !== "build-api").sort(), before.sort())

  // Two first checks of one URL share their title. Keep the saved name
  // visible in Results without expanding each report to find the test.
  await tab("Results").click()
  await page.locator('.result-link[href="#runs/report/' + result.id + '"]')
    .getByText("Report · shop-build · build-api", { exact: true }).waitFor()
  await tab("Tests").click()
  const card = page.getByRole("article").filter({ hasText: "build-api" })
  await page.getByRole("region", { name: "shop-build" }).getByRole("article").filter({ hasText: "build-api" }).waitFor()
  assert.equal(await page.getByRole("article").filter({ hasText: "timer" }).count(), 0)
  await fits(page)
  await page.getByRole("link", { name: "with their app" }).click()
  await page.waitForURL(base + "/#runs/android")
  await at("Apps")
  await page.getByRole("link", { name: new RegExp("^" + timekeeper) }).click()
  await page.waitForURL(base + "/#runs/android/timer")
  await page.getByRole("link", { name: "All apps", exact: true }).click()
  await page.getByRole("link", { name: /^shop-build/ }).waitFor()
  await tab("Tests").click()
  await card.waitFor()
  assert.equal(calls.length, 1)
  assert.deepEqual(errors, [])
})

test("a finished check shows at once in Apps and beside its run, and its controls stay apart", { timeout: 60000 }, async (t) => {
  const { page, errors, tab, button, report } = await workbench(t)
  // Only navigation may refresh the catalog here, never the background poll.
  await page.addInitScript(() => {
    const every = window.setInterval
    window.setInterval = ((run: TimerHandler, ms?: number) => (ms === 7000 ? 0 : every(run, ms))) as typeof setInterval
  })
  await page.reload()
  await page.getByRole("link", { name: /^shop/ }).click()
  await page.getByText("2 of 2 ready").waitFor()
  for (const width of [320, 1280]) {
    await page.setViewportSize({ width, height: 720 })
    const links = await page.getByRole("navigation", { name: "Environment" }).getByRole("link")
      .evaluateAll((all) => all.map((a) => a.getBoundingClientRect()).map(({ left, right, top, bottom }) => ({ left, right, top, bottom })))
    assert(links[1]!.left - links[0]!.right >= 8 || links[1]!.top >= links[0]!.bottom, "Links touch at " + width)
  }
  await button("Run checks").click()
  const { result } = await report()
  await button("Run again").click()
  const dialog = page.getByRole("dialog", { name: "Review selection" })
  await dialog.getByText("2 of 2 saved tests ready").waitFor()
  for (const width of [320, 1280]) {
    await page.setViewportSize({ width, height: 720 })
    const inset = await dialog.evaluate((d) => d.querySelector("p")!.getBoundingClientRect().left - d.getBoundingClientRect().left)
    assert(inset >= 12, "Text touches the dialog edge at " + width)
  }
  await dialog.getByRole("button", { name: "Cancel" }).click()
  await page.locator('main a[href="#runs/' + result.items[0]!.rows[0]!.run + '"]').first().click()
  await page.getByRole("complementary", { name: "Recent runs" }).locator('[data-run="' + result.items[0]!.rows[0]!.run + '"]').waitFor()
  await tab("Apps").click()
  await page.getByRole("link", { name: /^shop.*2 of 2 passed/s }).waitFor()
  assert.deepEqual(errors, [])
})
