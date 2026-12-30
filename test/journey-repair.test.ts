import "./support.ts"
import assert from "node:assert/strict"
import { test, type TestContext } from "node:test"
import axe from "axe-core"
import { launch } from "../src/browser.ts"
import { storeTest } from "../src/collections.ts"
import { align, causeOf, changesFrom, closest, replacements } from "../src/journey-repair.ts"
import { fromRequest, type Journey, type Step } from "../src/journey.ts"
import { planJourney, type PageItem } from "../src/journey-run.ts"
import { getRun, init, loadCase, saveConfig } from "../src/local.ts"
import { configSchema } from "../src/model.ts"
import { frozen } from "../src/plan.ts"
import { history, start } from "../src/run.ts"
import { serve } from "../src/server.ts"
import { shop } from "./journey-fixture.ts"
import { accessible, fits } from "./web-checks.ts"

init()
const menu: Step = { do: "click", kind: "button", name: "Menu" }
const orders: Step = { do: "item", kind: "link", name: "Orders", state: "visible" }
const search: Step[] = [
  { do: "fill", name: "Search products", text: "lamp" },
  { do: "focus", kind: "field", name: "Search products" },
  { do: "press", key: "Enter", times: 1 },
  { do: "see", text: "Results for lamp" },
]
const journey = (steps: Step[], more: Partial<Journey> = {}): Journey => ({
  site: "shop", goal: "Visitors can shop", widths: [390], screenshots: true, steps, ...more,
})
function register(url: string) {
  saveConfig(configSchema.parse({ environments: { shop: { url, screenshots: true } } }))
}
async function save(name: string, value: Journey) {
  const { plan } = await planJourney({ journey: value })
  storeTest([name, frozen(plan), plan.revision], undefined, undefined, null)
}
async function run(value: Journey, saved?: string) {
  const { plan } = await planJourney({ journey: value })
  return start(plan, { saved }).done
}
const stepsOf = (name: string) => fromRequest(loadCase(name).request)!.steps

test("an edit is described against the steps it started from", () => {
  const see: Step = { do: "see", text: "Results for lamp" }
  const consent: Step = { do: "click", kind: "button", name: "Accept cookies" }
  const renamed: Step = { ...menu, name: "Open menu" }
  // A step added next to a corrected one must not be taken for it.
  assert.deepEqual(align([menu, orders], [consent, renamed, orders]), [1, 2])
  assert.deepEqual(align([menu, orders, see], [orders, see]), [-1, 0, 1])
  assert.deepEqual(align([], [menu]), [])
  assert.deepEqual(align([menu], []), [-1])

  const same = changesFrom(journey([menu, orders]), journey([menu, orders]))
  assert.equal(same.any, false)
  const reached = changesFrom(journey([menu, orders]), journey([consent, renamed, orders]))
  assert.deepEqual([...reached.was], [[0, null], [1, menu]])
  assert.equal(reached.expectation, false)
  // Adding a check demands more, never less.
  assert.equal(changesFrom(journey([menu, orders]), journey([menu, orders, see])).expectation, false)
  for (const weaker of [
    journey([menu, { ...orders, name: "Help" }]),
    journey([menu, { ...orders, state: "hidden" }]),
    journey([menu, see]),
    journey([orders, menu, see]),
  ])
    assert.equal(changesFrom(journey([menu, orders]), weaker).expectation, true, JSON.stringify(weaker.steps))
  const narrower = changesFrom(journey([menu, orders], { widths: [390, 1280] }), journey([menu, orders]))
  assert.equal(narrower.expectation, true)
  assert.deepEqual(narrower.widths, [1280])
})

test("only a stopped action gets replacements, and never a risky or unrelated one", () => {
  const items: PageItem[] = [
    { kind: "button", name: "Open menu" },
    { kind: "link", name: "Menu" },
    { kind: "button", name: "Menu settings", state: "disabled" },
    { kind: "heading", name: "Menu" },
    { kind: "button", name: "Delete account" },
    { kind: "field", name: "Find products" },
    { kind: "dropdown", name: "Sort by", options: ["Relevance", "Newest"] },
    { kind: "heading", name: "No matches for lamp" },
  ]
  assert.deepEqual(replacements(menu, items), [
    { do: "click", kind: "link", name: "Menu" },
    { do: "click", kind: "button", name: "Open menu" },
  ])
  assert.deepEqual(replacements({ do: "fill", name: "Search products", text: "lamp" }, items), [
    { do: "fill", name: "Find products", text: "lamp" },
  ])
  assert.deepEqual(replacements({ do: "choose", name: "Sort by", text: "Newest first" }, items), [
    { do: "choose", name: "Sort by", text: "Newest" },
  ])
  assert.deepEqual(replacements({ do: "click", kind: "button", name: "Delete my account" }, items), [])
  assert.deepEqual(replacements({ do: "click", kind: "button", name: "Reviews" }, items), [])
  for (const check of [orders, { do: "see", text: "Results for lamp" }] as Step[])
    assert.deepEqual(replacements(check, [...items, { kind: "link", name: "Your orders" }]), [])

  const text = ["All about lamps"]
  assert.match(closest({ do: "see", text: "Results for lamp" }, { items, text })!, /No matches for lamp/)
  assert.equal(closest({ do: "see", text: "Gift cards" }, { items, text }), undefined)
  assert.equal(closest({ do: "miss", text: "Results for lamp" }, { items, text }), undefined)
  assert.equal(closest(menu, { items, text }), undefined)
})

test("a run names the editable step, not the recorded action", { timeout: 60000 }, async (t) => {
  const { state, url } = await shop(t)
  register(url)
  state.menu = "Open menu"
  // Five recorded actions come before the third step.
  const stopped = causeOf(
    await run(journey([{ do: "press", key: "Tab", times: 4 }, { do: "see", text: "Gift cards" }, menu, orders])),
  )!
  assert.deepEqual(stopped.issues.map((i) => [i.step, i.status, i.widths]), [[1, "fail", [390]], [2, "stopped", [390]]])
  assert.match(stopped.issues[1]!.note, /^Nothing with this name is visible/)
  assert.match(stopped.issues[0]!.images[0]!.file, /^shot-\d+\.png$/)

  state.menu = "Menu"
  const passed = await run(journey([menu, orders], { widths: [390, 1280] }))
  assert.deepEqual(causeOf(passed)!.issues, [], "Quality findings are not a problem with a step")
  state.broken = true
  const failed = causeOf(await run(journey([menu, orders], { widths: [390, 1280] })))!
  assert.equal(failed.issues.length, 1, "The same cause at both sizes is one problem")
  assert.deepEqual([failed.issues[0]!.step, failed.issues[0]!.widths], [1, [390, 1280]])
  assert.equal(causeOf({ ...passed, ended: undefined }), undefined)
})

async function app(t: TestContext, width: number, height = 825) {
  const ui = await serve(0)
  t.after(() => ui.close())
  const browser = await launch()
  t.after(() => browser.close())
  const page = await browser.newPage({ viewport: { width, height } })
  // Trying a step that stops takes several seconds, more on a busy machine.
  page.setDefaultTimeout(25000)
  const errors: string[] = []
  page.on("pageerror", (e) => errors.push(e.message))
  const shot = async (name: string) => {
    if (process.env.QA_SHOTS) await page.screenshot({ path: process.env.QA_SHOTS + "/" + name + ".png", fullPage: true })
  }
  return {
    page, errors, shot,
    base: ui.url + "/#runs/",
    button: (name: string | RegExp) => page.getByRole("button", { name, exact: true }),
    step: (n: number) => page.getByRole("group", { name: new RegExp("^Step " + n + " ") }),
    finished: async () => {
      await page.waitForURL(/#runs\/[a-f0-9-]{36}$/)
      await page.getByRole("button", { name: "Run again" }).waitFor({ timeout: 20000 })
      return getRun(page.url().split("/").at(-1)!)
    },
  }
}

test("a renamed control is corrected from the failed run without touching the check", { timeout: 150000 }, async (t) => {
  const { state, url } = await shop(t)
  register(url)
  await save("open-menu", journey([menu, orders]))
  state.menu = "Open menu"
  const failed = await run(journey([menu, orders]), "open-menu")
  assert.equal(failed.verdict, "inconclusive")
  const { page, errors, button, step, base, shot, finished } = await app(t, 320)
  await page.goto(base + failed.id)
  await page.getByRole("link", { name: "Edit journey at step 1" }).click()
  const cause = page.getByRole("region", { name: "What the run found" })
  await cause.getByText(/Click the button “Menu”/).waitFor()
  await page.waitForFunction(() => document.activeElement?.getAttribute("data-step") === "0")
  await step(1).getByText("Stopped in the run at 390 px").waitFor()
  assert.equal(await button(/^Click the button “Open menu”/).count(), 0, "Nothing is suggested before the page is read")
  await page.evaluate(axe.source)
  await accessible(page)
  await fits(page)
  await page.setViewportSize({ width: 320, height: 825 })
  await shot("phone-arrive")

  await button("Try steps and read page").press("Enter")
  const fix = button("Click the button “Open menu”")
  await fix.waitFor()
  await page.getByText("New steps go before step 1, where the journey stopped.").waitFor()
  await button("Show step 1").press("Enter")
  await page.waitForFunction(() => document.activeElement?.getAttribute("data-step") === "0")
  await accessible(page)
  await shot("phone-fix")
  await fix.press("Enter")
  await step(1).getByText(/It was: Click the button “Menu”/).waitFor()
  assert.equal(await step(1).getByLabel("Name on the page").inputValue(), "Open menu")
  await cause.getByText("Go to step 1 · Changed").waitFor()
  await button("Undo change").press("Enter")
  assert.equal(await step(1).getByLabel("Name on the page").inputValue(), "Menu")
  await button("Try steps and read page").click()
  await fix.click()
  await button("Try steps and read page").click()
  await step(2).getByText("Passed").waitFor()
  assert.deepEqual(stepsOf("open-menu"), [menu, orders], "Trying a correction saves nothing")

  await button("Preview journey").click()
  const review = page.locator(".journey-review")
  await review.getByText("Was: Click the button “Menu”").waitFor()
  await review.getByText("Every earlier check is unchanged.").waitFor()
  assert.equal(await review.getByText(/changes what the test expects/).count(), 0)
  await accessible(page)
  await shot("phone-review")
  await button("Update and run").click()
  const repaired = await finished()
  assert.equal(repaired.saved, "open-menu")
  assert.deepEqual(causeOf(repaired)!.issues, [])
  assert.deepEqual(stepsOf("open-menu"), [{ ...menu, name: "Open menu" }, orders])
  assert.equal(await page.getByRole("link", { name: "Edit journey", exact: true }).count(), 1)
  assert.deepEqual(errors, [])
})

test("a failed check is explained and changing it is called out", { timeout: 150000 }, async (t) => {
  const { state, url } = await shop(t)
  register(url)
  await save("find-lamp", journey(search, { widths: [390, 1280] }))
  state.heading = "No matches for"
  const failed = await run(journey(search, { widths: [390, 1280] }), "find-lamp")
  assert.equal(failed.verdict, "fail")
  const { page, errors, button, step, base, shot } = await app(t, 1280, 900)
  // The list opens the same explanation as the result.
  await page.goto(base + "deployment/shop")
  await page.getByRole("link", { name: "Edit journey find-lamp" }).click()
  const cause = page.getByRole("region", { name: "What the run found" })
  await cause.getByText("Not met at 390 and 1280 px").waitFor()
  await cause.getByText(/keep the check and fix the site/).waitFor()
  await shot("desktop-arrive")
  await cause.getByRole("button", { name: "Go to step 4" }).press("Enter")
  await page.waitForFunction(() => document.activeElement?.getAttribute("data-step") === "3")
  await step(4).getByText("Screenshot from the run · 390 px").click()
  await page.waitForFunction(() => document.querySelector<HTMLImageElement>(".journey-shot[open] img")?.naturalWidth)
  await button("Try steps and read page").click()
  await step(4).getByText(/Closest on the page: Heading “No matches for lamp”/).waitFor()
  assert.equal(await step(4).getByText(/Did not find/).count(), 1, "The same cause is said once")
  // An assertion is never offered a replacement.
  assert.equal(await page.getByText("On the page now").count(), 0)
  assert.equal(await step(4).getByLabel("Text", { exact: true }).inputValue(), "Results for lamp")
  await page.evaluate(axe.source)
  await accessible(page)
  await shot("desktop-tried")

  await step(4).getByLabel("Text", { exact: true }).fill("No matches for lamp")
  await step(4).getByText(/It was: The text “Results for lamp” is shown/).waitFor()
  await page.getByRole("checkbox", { name: /Desktop/ }).uncheck()
  await button("Preview journey").click()
  const review = page.locator(".journey-review")
  await review.getByText("This changes what the test expects.").waitFor()
  await review.getByText("Was: The text “Results for lamp” is shown").waitFor()
  await review.getByText("No longer runs at 1280 px").waitFor()
  await accessible(page)
  await shot("desktop-review")
  await fits(page)
  assert.deepEqual(stepsOf("find-lamp"), search)

  // The site is fixed instead. Say that no edit is needed.
  state.heading = "Results for"
  await button("Edit steps").click()
  await button("Undo change").click()
  await page.getByRole("checkbox", { name: /Desktop/ }).check()
  await button("Try steps and read page").click()
  await step(4).getByText("Passed").waitFor()
  assert.equal(await cause.getByText(/work now without a change/).count(), 0, "One size can't speak for both")
  assert.deepEqual(errors, [])
})

test("a step can go in front of a covered control, from the list or by hand", { timeout: 150000 }, async (t) => {
  const { state, url } = await shop(t)
  register(url)
  await save("menu", journey([menu, orders]))
  state.consent = true
  const covered = await run(journey([menu, orders]), "menu")
  const { page, errors, button, step, base, finished } = await app(t, 390)
  await page.goto(base + covered.id)
  await page.getByRole("link", { name: "Edit journey at step 1" }).click()
  await button("Add a step before step 2").click()
  await page.waitForFunction(() => document.activeElement?.closest("[data-step]")?.getAttribute("data-step") === "1")
  await button("Remove step 2").click()
  await button("Try steps and read page").click()
  await button("Click button “Accept cookies”").click()
  assert.equal(await step(1).getByLabel("Name on the page").inputValue(), "Accept cookies")
  // The fresh result no longer applies. What the run measured still does.
  await step(2).getByText("Stopped in the run at 390 px").waitFor()
  assert.equal(await page.getByText("Stopped here").count(), 0)
  await page.getByRole("button", { name: "Go to step 2" }).waitFor()
  await button("Preview journey").click()
  await page.getByText("New step", { exact: true }).waitFor()
  await button("Update and run").click()
  assert.deepEqual(causeOf(await finished())!.issues, [])
  assert.equal(stepsOf("menu").length, 3)

  // The banner is gone and the old result still opens. Nothing needs an edit.
  state.consent = false
  await save("menu-2", journey([menu, orders]))
  await page.goto(base + "journey/shop/menu-2/" + covered.id)
  await page.reload()
  await button("Try steps and read page").click()
  await page.getByText("These steps work now without a change.").waitFor()
  await page.goto(base + "journey/shop/menu-2/not-a-run")
  await page.getByText(/no longer available/).waitFor()
  assert.equal(await step(1).getByLabel("Name on the page").inputValue(), "Menu")
  assert.deepEqual(errors, [])
})

test("a draft survives a one-off failure, a busy browser and someone else's save", { timeout: 150000 }, async (t) => {
  const { state, url } = await shop(t)
  register(url)
  await save("shared", journey([menu, orders]))
  const { page, errors, button, step, base, finished } = await app(t, 1280)
  const name = (n: number) => step(n).getByLabel("Name on the page")
  await page.goto(base + "journey/shop/shared")
  await name(2).fill("Basket")
  await button("Preview journey").click()
  await button("Run once without saving").click()
  const once = await finished()
  assert.equal(once.saved, undefined, "The run is not a result of the saved test")
  await page.getByRole("link", { name: "Edit journey at step 2" }).click()
  await page.getByText("Your unsaved draft is back.").waitFor()
  assert.equal(await name(2).inputValue(), "Basket")
  await name(2).fill("Help")
  await button("Preview journey").click()
  assert.equal(await page.getByLabel("Test name").inputValue(), "shared")

  // The save works and the run can't start. Later edits still belong to it.
  await page.route("**/api/start", (route) =>
    route.fulfill({ status: 400, json: { error: "Another test is running." } }), { times: 1 })
  await button("Update and run").click()
  await page.getByRole("alert").getByText(/Saved as shared, but the run didn't start/).waitFor()
  assert.equal((stepsOf("shared")[1] as { name: string }).name, "Help")
  await button("Edit steps").click()
  await button("Add check").click()
  await step(3).getByLabel("Text", { exact: true }).fill("Corner shop")
  await page.reload()
  await page.getByText("Your unsaved draft is back.").waitFor()
  await button("Preview journey").click()

  // Another window saves the original steps again.
  const saved = loadCase("shared")
  await new Promise((r) => setTimeout(r, 5))
  storeTest([saved.name, saved.request, saved.revision], undefined, undefined, saved.updated)
  await button("Update test").click()
  await page.getByRole("alert").getByText(/changed/).waitFor()
  assert.equal(stepsOf("shared").length, 2, "The other version is kept")
  await page.reload()
  await page.getByText(/saved again after you started a draft/).waitFor()
  assert.equal(await step(3).count(), 0, "The saved version is shown until the draft is chosen")
  await button("Open your draft").click()
  assert.equal(await step(3).getByLabel("Text", { exact: true }).inputValue(), "Corner shop")
  await button("Preview journey").click()
  await page.getByText("New step", { exact: true }).waitFor()
  await button("Update test").click()
  await page.waitForURL(base + "deployment/shop")
  assert.equal(stepsOf("shared").length, 3)

  // An older unsaved result opens beside newer unsaved steps.
  const old = await run(journey([menu, { ...orders, name: "Gone" }]))
  await page.goto(base + "journey/shop")
  await page.getByLabel("What does this journey prove?").fill("Newer idea")
  await page.goto(base + old.id)
  await page.getByRole("link", { name: "Edit journey at step 2" }).click()
  await name(2).waitFor()
  assert.equal(await name(2).inputValue(), "Gone")
  await name(2).fill("Orders")
  await page.goto(base + "journey/shop")
  await page.getByText("Your unsaved draft is back.").waitFor()
  assert.equal(await page.getByLabel("What does this journey prove?").inputValue(), "Newer idea")

  // A new test that saved but didn't run is that test from then on.
  await button("Start over").click()
  await page.getByLabel("What does this journey prove?").fill("Menu opens")
  await button("Add action").click()
  await name(1).fill("Menu")
  await button("Add check").click()
  await step(2).getByLabel("Text", { exact: true }).fill("Orders")
  await button("Preview journey").click()
  await page.route("**/api/start", (route) =>
    route.fulfill({ status: 400, json: { error: "Another test is running." } }), { times: 1 })
  await button("Save and run").click()
  await page.getByRole("alert").getByText(/Saved as menu-opens/).waitFor()
  await button("Edit steps").click()
  await step(2).getByLabel("Text", { exact: true }).fill("Help")
  await button("Preview journey").click()
  await button("Update and run").click()
  const last = await finished()
  assert.equal(last.saved, "menu-opens")
  assert.deepEqual(stepsOf("menu-opens")[1], { do: "see", text: "Help" })
  assert(state.calls.every((c) => c.startsWith("GET ")))
  assert.equal(history().filter((r) => r.saved === "menu-opens").length, 1)
  assert.deepEqual(errors, [])
})
