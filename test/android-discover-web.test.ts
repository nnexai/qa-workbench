import { simulatedPhoneSuite } from "./phone-suite-fixture.ts"
import { check, clear, register } from "./android-apps-fixture.ts"
import { temp } from "./support.ts"
import { accessible, fits } from "./web-checks.ts"
import assert from "node:assert/strict"
import { randomUUID } from "node:crypto"
import { join } from "node:path"
import { beforeEach, test, type TestContext } from "node:test"
import axe from "axe-core"
import type { Route } from "playwright-core"
import { bindGuest } from "../src/android/backend.ts"
import { androidList, configFile, configured } from "../src/android/registry.ts"
import { bindStaging } from "../src/android/staging.ts"
import { launch } from "../src/browser.ts"
import { saveConfig, write } from "../src/local.ts"
import { configSchema } from "../src/model.ts"
import { serve } from "../src/server.ts"

simulatedPhoneSuite()

const reads = { routes: [{ method: "GET", path: "/catalog" }] }
const changes = {
  routes: [...reads.routes, { method: "POST", path: "/orders", body: "json", fields: ["label"] }],
  cleanup: { path: "/release", verify: { path: "/state", pointer: "/orders", equals: 0 } },
}
function staged(name: string, policy: object) {
  register(name, { steps: 2 })
  const staging = bindStaging({ environment: "demo", staging: { format: "qa.android.staging/v1", ...policy } })
  write(configFile(name), { ...configured(name), staging })
}
const plan = (name: string) => androidList().journeys.find((j) => j.name === name)!
const source = (name: string) => {
  const { sha256, identity } = plan(name)
  return { name, sha256, identity }
}
beforeEach(() => {
  clear()
  saveConfig(configSchema.parse({ environments: { demo: {
    url: "https://demo.example", agentCommitPaths: ["/orders", "/release"],
    sources: { api: { kind: "http", title: "Message", path: "/message", format: "json" } },
  } } }))
})

async function start(t: TestContext) {
  const ui = await serve(0)
  t.after(() => ui.close())
  const browser = await launch()
  t.after(() => browser.close())
  const page = await browser.newPage({ viewport: { width: 1280, height: 850 } })
  page.setDefaultTimeout(9000)
  const errors: string[] = []
  page.on("pageerror", (e) => errors.push(e.message))
  // The discovery API is mocked. Only the host may start a replay, never the page.
  const calls = { plan: [] as any[], start: [] as any[], verify: 0 }
  const answer: { plan?: (route: Route) => unknown; start?: (route: Route) => unknown } = {}
  await page.route("**/api/verify/start", (route) => {
    calls.verify++
    return route.fulfill({ status: 400, json: { error: "Refused by this test." } })
  })
  await page.route("**/api/android/discovery/plan", (route) => {
    const input = route.request().postDataJSON()
    calls.plan.push(input)
    if (answer.plan) return answer.plan(route)
    const p = plan(input.source.name)
    return route.fulfill({ json: {
      // Equal inputs get an equal stamp, as from the real server.
      stamp: "a".repeat(64), source: p.name, package: p.package, sha256: p.sha256, version: p.version,
      title: "Find " + (input.label ?? input.id),
      goal: { action: "visible", ...(input.id ? { id: input.id } : { label: input.label }) },
      mayTap: input.mayTap, limit: input.limit, saveAs: input.name, staging: p.staging, hint: input.hint, replay: input.replay,
      model: input.agent && "fixture/explorer",
      note: "This review started nothing.",
    } })
  })
  await page.route("**/api/android/discovery/start", (route) => {
    calls.start.push(route.request().postDataJSON())
    return answer.start!(route)
  })
  // Set QA_TEST_SHOTS to keep images for a visual review.
  async function look(name: string) {
    await page.evaluate(axe.source)
    await fits(page)
    for (const width of [1280, 320]) {
      await page.setViewportSize({ width, height: 850 })
      await accessible(page)
      // Only the dialog scrolls, and each state has one main action.
      assert.deepEqual(await page.evaluate(() => {
        const dialog = document.querySelector("dialog")
        return dialog && {
          scrollers: [...dialog.querySelectorAll("*")].filter((el) => el.tagName !== "TEXTAREA" && el.scrollHeight > el.clientHeight + 1 &&
            /auto|scroll/.test(getComputedStyle(el).overflowY)).length,
          many: dialog.querySelectorAll(".btn.primary").length > 1,
        }
      }), await page.locator("dialog").count() ? { scrollers: 0, many: false } : null)
      await page.screenshot({ path: join(process.env.QA_TEST_SHOTS ?? temp, name + "-" + width + ".png") })
    }
    await page.setViewportSize({ width: 1280, height: 850 })
  }
  const dialog = page.getByRole("dialog", { name: "Find a route" })
  const button = (name: string) => dialog.getByRole("button", { name, exact: true })
  const heading = async (name: string | RegExp) => {
    const el = dialog.getByRole("heading", { name })
    await el.waitFor()
    assert(await el.evaluate((node) => node === document.activeElement), name + " is not focused.")
  }
  return {
    page, look, dialog, button, heading, calls, answer, errors,
    opener: page.getByRole("button", { name: "Find a route" }),
    allow: dialog.getByRole("checkbox"),
    verify: dialog.getByRole("checkbox", { name: /Verify the route on a fresh phone/ }),
    open: async (name: string) => { await page.goto("about:blank"); await page.goto(ui.url + "/#runs/android/" + name) },
  }
}

test("find and verify is one review that opens the replay's own report", { timeout: 60000 }, async (t) => {
  register("plain")
  const { page, look, dialog, button, heading, calls, answer, errors, opener, allow, verify, open } = await start(t)
  await open("plain")
  await opener.click()
  assert(await verify.isChecked())
  await dialog.getByLabel("Text to reach").fill("Order history")
  await look("discover-offline-form")
  await button("Review search").click()
  await heading("Review before anything starts")
  const input = { source: source("plain"), name: "find-order-history", label: "Order history", limit: 6, replay: true }
  assert.deepEqual(calls.plan, [input])
  const text = (await dialog.innerText()).replace(/\s+/g, " ")
  for (const part of ["Reach “Order history”", plan("plain").sha256, "Up to 6 actions", "unverified until its replay passes",
    "Replay it once on a fresh offline phone", "whether it passes or fails"]) assert(text.includes(part), part + " in " + text)
  assert.equal(await allow.count() + await button("Find and save").count(), 0)
  await look("discover-verify-review")

  // A saved route without a confirmed replay is neither lost nor verified.
  const saved = { status: "saved", saved: true, name: input.name, view: "#runs/android/" + input.name }
  answer.start = (route) => route.fulfill({ json: { ...saved, replay: { error: "The saved journey changed before its replay." } } })
  register(input.name)
  await button("Find and verify").click()
  await heading("Route saved, not verified")
  await dialog.getByText(/No replay was confirmed. The saved journey changed/).waitFor()
  await dialog.getByText(/Your route is kept/).waitFor()
  assert.equal(await dialog.getByText("Replay started").count(), 0)
  await look("discover-replay-refused")
  await dialog.getByRole("link", { name: "Review saved journey" }).click()
  await page.getByRole("heading", { name: "Journey · " + input.name }).waitFor()

  // The report opens on its own, here for a replay that failed.
  const report = check({ [input.name]: 1 })
  assert.equal(report.verdict, "fail")
  answer.start = (route) => route.fulfill({ json: { ...saved, replay: { id: report.id } } })
  await open("plain")
  await opener.click()
  await dialog.getByLabel("Text to reach").fill("Order history")
  await button("Review search").click()
  await button("Find and verify").click()
  await page.getByRole("heading", { name: report.title, level: 1 }).waitFor()
  assert.equal(new URL(page.url()).hash, "#runs/report/" + report.id)
  assert.equal(await dialog.count(), 0)
  assert.deepEqual(calls.start, Array(2).fill({ input, expect: "a".repeat(64) }))
  assert.equal(calls.verify, 0)
  assert.deepEqual(errors, [])
})

test("an offline search can still be saved without a pass or a run", { timeout: 60000 }, async (t) => {
  register("plain")
  register("reader", { guest: bindGuest({ environment: "demo", source: "api" }) })
  const { page, look, dialog, button, heading, calls, answer, errors, opener, allow, verify, open } = await start(t)
  await open("reader")
  await page.getByText(/Guest GET/).waitFor()
  assert.equal(await opener.count(), 0)

  await open("plain")
  await opener.click()
  await page.getByRole("link", { name: "New journey for this app", includeHidden: true }).waitFor({ state: "attached" })
  const goal = dialog.getByLabel("Text to reach")
  assert(await goal.evaluate((el) => el === document.activeElement))
  assert.equal(await dialog.getByLabel("Labels it may tap").count(), 0)
  // Mistakes stay in the form and send nothing.
  await dialog.getByLabel("Action limit").fill("13")
  await dialog.getByLabel("New journey name").fill("plain")
  await button("Review search").click()
  assert(await goal.evaluate((el) => el === document.activeElement))
  assert.equal(await dialog.locator('[aria-invalid="true"]').count(), 3)
  await look("discover-invalid")
  assert.deepEqual(calls.plan, [])
  await goal.fill("Order history")
  await dialog.getByLabel("Action limit").fill("4")
  await dialog.getByLabel("New journey name").fill("order-history")
  await dialog.getByLabel(/^Hint/).fill("  Account ")
  await verify.uncheck()
  await button("Review search").click()
  await heading("Review before anything starts")
  const input = { source: source("plain"), name: "order-history", label: "Order history", hint: "Account", limit: 4 }
  assert.deepEqual(calls.plan, [input])
  const text = (await dialog.innerText()).replace(/\s+/g, " ")
  for (const part of ["Reach “Order history”", "order-history", "com.example.timekeeper · 0.1.0", plan("plain").sha256,
    "Account", "Up to 4 actions", "while offline", "unverified until you run it yourself", "This review started nothing."]) assert(text.includes(part), part + " in " + text)
  assert.equal(await allow.count(), 0)
  await look("discover-offline-review")

  let release = () => {}
  answer.start = async (route) => {
    await new Promise<void>((resolve) => { release = resolve })
    await route.fulfill({ json: { status: "saved", saved: true, name: "order-history", view: "#runs/android/order-history" } })
  }
  await button("Find and save").click()
  await heading(/Looking for “Order history”/)
  await look("discover-searching")
  register("order-history")
  release()
  await heading("Route saved")
  await dialog.getByText(/run the saved journey on a fresh phone to verify it/).waitFor()
  await look("discover-saved")
  assert.deepEqual(calls.start, [{ input, expect: "a".repeat(64) }])
  await dialog.getByRole("link", { name: "Review saved journey" }).click()
  await page.getByRole("heading", { name: "Journey · order-history" }).waitFor()
  await dialog.waitFor({ state: "detached" })
  // Going back does not bring the finished dialog back.
  await page.goBack()
  await page.getByRole("heading", { name: "Journey · plain" }).waitFor()
  assert.equal(await dialog.count(), 0)

  // A resource ID is sent in place of a label.
  await opener.click()
  await dialog.getByLabel("Find by").selectOption("id")
  await dialog.getByLabel("Resource ID to reach").fill("order_list")
  assert.equal(await dialog.getByLabel("New journey name").inputValue(), "find-order-list")
  await button("Review search").click()
  await heading("Review before anything starts")
  assert.deepEqual(calls.plan.at(-1), { source: source("plain"), name: "find-order-list", id: "order_list", limit: 6, replay: true })
  assert.equal(calls.verify, 0)
  assert.deepEqual(errors, [])
})

test("a model is chosen and approved again for each offline review", { timeout: 60000 }, async (t) => {
  register("plain")
  staged("catalog", reads)
  const { page, look, dialog, button, heading, calls, answer, errors, opener, allow, open } = await start(t)
  const model = dialog.getByRole("checkbox", { name: /Let a model choose the controls/ })
  await open("catalog")
  await opener.click()
  await dialog.getByLabel("Labels it may tap").waitFor()
  assert.equal(await model.count(), 0)

  await open("plain")
  await opener.click()
  await dialog.getByLabel("Text to reach").fill("Order history")
  assert(!(await model.isChecked()))
  // On a phone, the whole choice shows above the sticky action without scrolling.
  await page.setViewportSize({ width: 390, height: 840 })
  assert.equal(await dialog.evaluate((el) => el.scrollTop), 0)
  const choice = (await model.locator("..").boundingBox())!
  const actions = (await dialog.locator(".footer").boundingBox())!
  assert(choice.y + choice.height <= actions.y, "The model choice ends at " + (choice.y + choice.height) + " below " + actions.y)
  await dialog.getByText(/No web access or model is used/).waitFor()
  await model.check()
  assert.equal(await dialog.getByText(/No web access or model is used/).count(), 0)
  await look("discover-model-form")
  await button("Review search").click()
  await heading("Review before anything starts")
  const local = { source: source("plain"), name: "find-order-history", label: "Order history", limit: 6, replay: true }
  const input = { ...local, agent: true }
  assert.deepEqual(calls.plan, [input])
  const text = (await dialog.innerText()).replace(/\s+/g, " ")
  for (const part of ["fixture/explorer", "The replay uses no model", "the goal, the hint, up to 18 control labels or IDs",
    "Workbench leaves out screenshots and saved sign-ins", "synthetic data only"]) assert(text.includes(part), part + " in " + text)
  const go = button("Find and verify")
  assert(!(await allow.isChecked()) && await go.isDisabled())
  await look("discover-model-review")

  // Neither the choice nor its approval outlives this review.
  await allow.check()
  await button("Change").click()
  assert(!(await model.isChecked()))
  await model.check()
  // A review starts at its top, even after a scrolled form.
  await page.setViewportSize({ width: 390, height: 600 })
  assert(await dialog.evaluate((el) => { el.scrollTop = el.scrollHeight; return el.scrollTop > 0 }))
  await button("Review search").click()
  await heading("Review before anything starts")
  assert.equal(await dialog.evaluate((el) => el.scrollTop), 0)
  await page.setViewportSize({ width: 1280, height: 850 })
  assert(!(await allow.isChecked()) && await go.isDisabled())
  assert.deepEqual(calls.start, [])
  answer.start = (route) => route.fulfill({ status: 400, json: { error: "The Android discovery plan changed. Review it again." } })
  await allow.check()
  await go.click()
  await dialog.getByRole("alert").getByText(/plan changed/).waitFor()
  assert.deepEqual(calls.start, [{ input, expect: "a".repeat(64), allowModel: true }])

  // An unavailable model leaves the form ready for a local search.
  answer.plan = (route) => route.fulfill({ status: 400, json: { error: "No model is set for this search." } })
  await model.check()
  await button("Review search").click()
  await dialog.getByRole("alert").getByText("No model is set for this search.").waitFor()
  assert(!(await model.isChecked()))
  answer.plan = undefined
  await button("Review search").click()
  await heading("Review before anything starts")
  assert.deepEqual(calls.plan.at(-1), local)
  assert.equal(await allow.count(), 0)
  await go.click()
  await dialog.getByRole("alert").getByText(/plan changed/).waitFor()
  assert.deepEqual(calls.start.at(-1), { input: local, expect: "a".repeat(64) })
  assert.equal(calls.verify, 0)
  assert.deepEqual(errors, [])
})

test("a staging search has its own approval for one start of one review", { timeout: 60000 }, async (t) => {
  staged("orders", changes)
  staged("catalog", reads)
  const { page, look, dialog, button, heading, calls, answer, errors, opener, allow, open } = await start(t)
  await open("orders")
  // The approval of a run expires, and does not become one for a search.
  const run = page.getByRole("checkbox", { name: /for one run/ })
  await run.check()
  await opener.click()
  assert(!(await page.locator(".deploy-summary [data-approval]").isChecked()))
  const taps = dialog.getByLabel("Labels it may tap")
  // No replay is offered or sent. Its run needs a separate approval.
  assert.equal(await allow.count(), 0)
  await dialog.getByLabel("Text to reach").fill("Order placed")
  for (const [value, problem] of [["", /at least one/], ["Pay\nPay", /only once/], ["x".repeat(65), /up to 64/],
    [Array.from({ length: 13 }, (_, i) => "Tab " + i).join("\n"), /at most 12/]] as const) {
    await taps.fill(value)
    await button("Review search").click()
    await dialog.getByText(problem).waitFor()
    assert(await taps.evaluate((el) => el === document.activeElement))
  }
  assert.deepEqual(calls.plan, [])
  await taps.fill(" Sign  in \n\nPlace order\n")
  await look("discover-staging-form")
  await button("Review search").click()
  await heading("Review before anything starts")
  const input = { source: source("orders"), name: "find-order-placed", label: "Order placed", limit: 6, mayTap: ["Sign in", "Place order"] }
  assert.deepEqual(calls.plan, [input])
  await dialog.getByText(/each listed label once, in any order, even if that signs in, buys something/).waitFor()
  await dialog.getByText(/existing cleanup below runs afterward/).waitFor()
  await dialog.getByRole("group", { name: "Staging access on demo" }).getByText("/orders", { exact: true }).waitFor()
  await dialog.getByText(/Off during discovery/).waitFor()
  await dialog.getByText("POST demo.example/orders").waitFor()
  await dialog.getByText("POST demo.example/release · cleanup").waitFor()
  assert.equal(await dialog.getByText("This review started nothing.").count(), 0)
  const go = button("Find and save")
  assert(!(await allow.isChecked()) && await go.isDisabled())
  await dialog.getByText("Approve at the end of this review.").waitFor()
  await look("discover-staging-review")

  // Neither an equal review nor a closed one keeps the approval.
  await allow.check()
  await button("Change").click()
  assert.equal(await taps.inputValue(), " Sign  in \n\nPlace order\n")
  await button("Review search").click()
  await heading("Review before anything starts")
  assert(!(await allow.isChecked()) && await go.isDisabled())
  // A refusal uses it up as well, and needs another review.
  answer.start = (route) => route.fulfill({ status: 400, json: { error: "The build changed after the review." } })
  await allow.check()
  await go.click()
  await dialog.getByRole("alert").getByText("The build changed after the review.").waitFor()
  assert.deepEqual(calls.start, [{ input, expect: "a".repeat(64), allowCommit: true }])
  await look("discover-refused")
  await button("Review search").click()
  await heading("Review before anything starts")
  assert(!(await allow.isChecked()) && await go.isDisabled())

  // Keep the first problem and offer cleanup before retrying the search.
  const staging = {
    ...plan("orders").staging!, run: randomUUID(), traffic: [{ received: 1, delivered: 1 }, { received: 1, delivered: 0 }],
    blocked: 0, errors: 1, problem: { kind: "status", route: 1, status: 500 }, verification: "not run", cleanup: "unconfirmed",
  }
  answer.start = (route) => route.fulfill({ json: { status: "inconclusive", saved: false, reason: "The goal did not appear.", staging } })
  await allow.check()
  await go.click()
  await heading("No route saved")
  for (const part of [/The goal did not appear/, /POST \/orders returned HTTP 500/, /Test data may remain on demo/])
    await dialog.getByText(part).waitFor()
  assert.equal(await button("Change search").count(), 0)
  await look("discover-unconfirmed")
  await dialog.getByRole("link", { name: "Open Apps" }).click()
  await page.getByRole("heading", { name: "Android apps" }).waitFor()

  // A saved route is still offered beside its unconfirmed cleanup.
  await open("orders")
  await opener.click()
  await dialog.getByLabel("Text to reach").fill("Order placed")
  await taps.fill("Place order")
  await button("Review search").click()
  answer.start = (route) => route.fulfill({ json: { status: "saved", saved: true, name: "find-order-placed", staging } })
  await allow.check()
  await go.click()
  await heading("Route saved")
  await dialog.getByRole("link", { name: "Open Apps" }).waitFor()
  assert.equal(await dialog.getByRole("link", { name: "Review the saved journey" }).getAttribute("href"), "#runs/android/find-order-placed")
  await look("discover-saved-unconfirmed")

  // Read-only staging has no commit approval and never sends one.
  await open("catalog")
  await opener.click()
  await dialog.getByLabel("Text to reach").fill("Catalog")
  await taps.fill("Browse")
  await button("Review search").click()
  await heading("Review before anything starts")
  assert.equal(await allow.count(), 0)
  await dialog.getByText(/No cleanup is registered/).waitFor()
  answer.start = (route) => route.fulfill({ json: { status: "cancelled", saved: false } })
  await go.click()
  await heading("Search cancelled")
  assert(!("allowCommit" in calls.start.at(-1)!))
  await button("Change search").click()
  assert.equal(await dialog.getByLabel("Text to reach").inputValue(), "Catalog")
  assert.equal(calls.verify, 0)
  assert.deepEqual(errors, [])
})

test("a failed search can release just its own data without submitting another search", { timeout: 60000 }, async (t) => {
  staged("orders", changes)
  const { page, look, dialog, button, heading, calls, answer, errors, opener, open, allow } = await start(t)
  const run = randomUUID()
  const stamp = "b".repeat(64)
  const sends: unknown[] = []
  await page.route("**/api/android/cleanup/" + run, (r) => r.fulfill({ json: { state: "ready", plan: {
    run, stamp, environment: "demo", origin: "https://demo.example", cleanup: changes.cleanup,
  } } }))
  await page.route("**/api/android/cleanup", (r) => {
    if (r.request().method() !== "POST") return r.continue()
    sends.push(r.request().postDataJSON())
    return r.fulfill({ json: { run, cleanup: "verified", originalReport: "unchanged" } })
  })
  answer.start = (r) => r.fulfill({ json: { status: "inconclusive", saved: false, reason: "The app reached the goal.", staging: {
    ...plan("orders").staging!, run, cleanup: "unconfirmed", blocked: 0, errors: 0, verification: "matched",
    traffic: [{ received: 1, delivered: 1 }, { received: 1, delivered: 1 }],
  } } })
  await open("orders")
  await opener.click()
  await dialog.getByLabel("Text to reach").fill("Order placed")
  await dialog.getByLabel("Labels it may tap").fill("Place order")
  await button("Review search").click()
  await allow.check()
  await button("Find and save").click()
  await heading("No route saved")
  await dialog.getByText("Run ID · " + run).waitFor()
  await dialog.getByText("The app reached the goal.").waitFor()
  const review = page.getByRole("dialog", { name: "Review cleanup" })
  const send = review.getByRole("button", { name: "Send cleanup" })
  for (const cancel of [true, false]) {
    await button("Review cleanup").click()
    await review.getByText(run, { exact: true }).waitFor()
    assert.equal(await page.locator("dialog").count(), 1)
    assert(await send.isDisabled())
    await review.getByRole("checkbox").check()
    assert.deepEqual(sends, [])
    if (cancel) {
      await page.keyboard.press("Escape")
      await heading("No route saved")
      assert.equal(await button("Change search").count(), 0)
    } else await send.click()
  }
  await dialog.getByText(/Cleanup is now confirmed/).waitFor()
  assert.equal(await button("Review cleanup").count(), 0)
  assert.equal(await dialog.getByText(/Test data may remain/).count(), 0)
  assert.deepEqual(sends, [{ run, expect: stamp, allowCommit: true }])
  await look("discover-recovered")
  await button("Change search").click()
  assert.equal(await dialog.getByLabel("Text to reach").inputValue(), "Order placed")
  await button("Review search").click()
  await heading("Review before anything starts")
  assert(!(await allow.isChecked()) && await button("Find and save").isDisabled())
  assert.equal(calls.start.length, 1)
  assert.equal(calls.verify, 0)
  assert.deepEqual(errors, [])
})

test("a dismissed or unanswered search is stopped and never reported as finished", { timeout: 60000 }, async (t) => {
  register("plain")
  const { page, look, dialog, button, heading, calls, answer, errors, opener, open } = await start(t)
  await open("plain")
  async function review() {
    await opener.click()
    await dialog.getByLabel("Text to reach").fill("Done")
    await button("Review search").click()
  }
  // Closing before a start is certain, so it leaves no warning.
  const note = page.getByText(/stopped before its result arrived/)
  let aborted = page.waitForEvent("requestfailed", (r) => r.url().endsWith("/discovery/plan"))
  answer.plan = () => {}
  await review()
  await button("Preparing review…").waitFor()
  await page.keyboard.press("Escape")
  await aborted
  await dialog.waitFor({ state: "detached" })
  assert.equal(await note.count(), 0)
  assert(await opener.evaluate((el) => el === document.activeElement))
  answer.plan = undefined

  answer.start = () => {}
  for (const stop of [() => page.keyboard.press("Escape"), () => button("Stop search").click()]) {
    await review()
    await heading("Review before anything starts")
    aborted = page.waitForEvent("requestfailed", (r) => r.url().endsWith("/discovery/start"))
    await button("Find and verify").click()
    await heading(/Looking for/)
    assert.equal(await note.count(), 0)
    await stop()
    await aborted
    await note.waitFor()
    assert(await page.locator(".phone-moved").evaluate((el) => el === document.activeElement))
  }
  await look("discover-stopped")
  // Leaving the page aborts it too.
  await review()
  await heading("Review before anything starts")
  aborted = page.waitForEvent("requestfailed", (r) => r.url().endsWith("/discovery/start"))
  await button("Find and verify").click()
  await heading(/Looking for/)
  await page.evaluate(() => { location.hash = "#runs/android" })
  await aborted
  await dialog.waitFor({ state: "detached" })

  await open("plain")
  answer.start = (route) => route.abort()
  await review()
  await heading("Review before anything starts")
  await button("Find and verify").click()
  await heading("Result unknown")
  await dialog.getByText(/Check Apps for the journey find-done and Results for its replay/).waitFor()
  await look("discover-unknown")
  await dialog.getByRole("link", { name: "Open Apps" }).waitFor()
  assert.equal(calls.start.length, 4)
  assert.equal(calls.verify, 0)
  assert.deepEqual(errors, [])
})
