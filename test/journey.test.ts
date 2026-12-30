import "./support.ts"
import assert from "node:assert/strict"
import { test, type TestContext } from "node:test"
import axe from "axe-core"
import { launch } from "../src/browser.ts"
import { cautions, compile, fromRequest, journeyRequest, problems, type Journey, type Step } from "../src/journey.ts"
import { planJourney, readPage } from "../src/journey-run.ts"
import { config, getRun, hasCase, init, loadCase, saveConfig } from "../src/local.ts"
import { configSchema } from "../src/model.ts"
import { frozen, plan } from "../src/plan.ts"
import { history, start } from "../src/run.ts"
import { privateValue } from "../src/sensitive.ts"
import { serve } from "../src/server.ts"
import { open } from "../src/verify/jobs.ts"
import { shop } from "./journey-fixture.ts"
import { accessible, fits } from "./web-checks.ts"

init()
const search: Step[] = [
  { do: "fill", name: "Search products", text: "lamp" },
  { do: "focus", kind: "field", name: "Search products" },
  { do: "press", key: "Enter", times: 1 },
  { do: "see", text: "Results for lamp" },
]
const draft = (steps: Step[], more: Partial<Journey> = {}): Journey => ({
  site: "shop", goal: "Visitors can find a lamp", widths: [390], screenshots: false, steps, ...more,
})
function register(url: string, more = {}) {
  saveConfig(
    configSchema.parse({
      environments: { shop: { url, screenshots: true, allowModels: true, ...more } },
      models: { executor: { model: "fixture/unused" } },
    }),
  )
}
async function run(journey: Journey) {
  const { plan: p } = await planJourney({ journey })
  const result = await start(p).done
  assert.deepEqual(result.plan.models, {})
  return result
}
const statuses = (r: Awaited<ReturnType<typeof run>>) =>
  r.rows.filter((row) => row.check === "recording" && !row.quality).map((row) => row.id + " " + row.status)

test("every step survives saving and re-opening, and foreign recordings stay out of the editor", async () => {
  register("https://shop.invalid")
  const steps: Step[] = [
    { do: "click", kind: "button", name: "Menu" },
    { do: "click", kind: "text", name: "Help", match: 2 },
    { do: "hover", kind: "link", name: "Orders", match: 1 },
    ...search,
    { do: "choose", name: "Sort by", text: "Newest first" },
    { do: "press", key: "Tab", times: 3 },
    { do: "press", key: "Shift+Tab", times: 1 },
    { do: "reload" },
    { do: "back" },
    { do: "miss", text: "Sold out" },
    { do: "item", kind: "tab", name: "Reviews", state: "active" },
    { do: "value", name: "Search products", text: " lamp " },
    { do: "value", name: "Search products", text: "" },
    { do: "selected", name: "Sort by", text: "Newest first" },
    { do: "fits" },
    { do: "axe" },
  ]
  const journey = draft(steps, { widths: [390, 1280] })
  const { plan: p } = await planJourney({ journey })
  const saved = frozen(p)
  assert.deepEqual(fromRequest(saved), { ...journey, account: undefined })
  assert.equal((await plan(saved)).revision, p.revision)
  const { recording } = saved
  for (const change of [
    { anchors: recording!.actions.map(() => null) },
    { waitMs: undefined },
    { actions: [{ op: "click" as const, selector: "#menu" }, ...recording!.actions] },
    { actions: [{ op: "click" as const, role: "status" as const, name: "Saved" }, ...recording!.actions] },
  ])
    assert.equal(fromRequest({ ...saved, recording: { ...recording!, ...change } }), undefined)
  assert.equal(fromRequest({ ...saved, fixture: "person" }), undefined)
})

test("a journey needs evidence after its last action and refuses risky or private steps", async () => {
  register("https://shop.invalid")
  const click: Step = { do: "click", kind: "button", name: "Menu" }
  const issue = (steps: Step[]) => problems(draft(steps))[0]?.text ?? ""
  assert.match(issue([]), /blank page could pass/)
  assert.match(issue([click, { do: "miss", text: "Error" }]), /blank page could pass/)
  assert.match(issue([click, { do: "fits" }]), /blank page could pass/)
  assert.match(issue([{ do: "see", text: "Shop" }, click]), /after the last action/)
  assert.equal(issue(search), "")
  for (const name of ["Pay now", "Place order", "Delete account", "Send", "Sign out", "Kaufen"])
    assert.match(issue([{ ...click, name }, ...search]), /can't pay/, name)
  assert.match(issue([{ do: "fill", name: "Password", text: "x" }, ...search]), /passwords/)
  for (const text of ["ada@gmail.com", "ada@example.com.evil.co", "4111 1111 1111 1111", "ghp_abcdefghijklmnop1234"])
    assert(privateValue(text), text)
  for (const text of ["ada@example.com", "ada@mail.test", "lamp", "+44 20 7946 0000", "1234567890123"])
    assert.equal(privateValue(text), undefined, text)
  assert.deepEqual(cautions(search), [])
  assert.match(cautions([...search, { do: "miss", text: "Eror" }])[0]!.text, /misspelled/)
  assert.deepEqual(cautions([...search, click, { do: "miss", text: "Results for lamp" }]), [])
  assert.match(cautions([search[0]!, { do: "value", name: "Search products", text: "lamp" }])[0]!.text, /typed/)

  // The server applies the same rules to a request that skips the editor.
  const rejected: unknown[] = [
    draft([click]),
    draft(search, { site: "sample" }),
    draft(search, { site: "https://elsewhere.invalid" }),
    draft(search, { widths: [100] }),
    { ...draft(search), script: "alert(1)" },
    draft([{ do: "click", selector: "#pay" } as unknown as Step, ...search]),
    draft([{ do: "download", name: "Export" } as unknown as Step, ...search]),
    draft([...search, { do: "item", kind: "heading", name: "Shop", state: "checked" }]),
    draft(Array.from({ length: 41 }, () => search[3]!)),
    draft(search, { account: "missing" }),
  ]
  for (const journey of rejected) {
    const label = JSON.stringify(journey).slice(0, 120)
    await assert.rejects(planJourney({ journey }), label)
    // Reading may precede the first check. Every other limit applies, and it
    // must refuse the request itself rather than run into the abort.
    await assert.rejects(readPage({ journey, width: 390 }, AbortSignal.abort()), (e: Error) =>
      journey === rejected[0] ? e.name === "AbortError" : e.name !== "AbortError", label)
  }
})

test("runs wait for late results, read long pages and report real failures", { timeout: 60000 }, async (t) => {
  const { state, url } = await shop(t)
  register(url)
  const late = await run(
    draft([
      ...search,
      { do: "see", text: "Open until nine" },
      { do: "miss", text: "Sold out" },
      { do: "value", name: "Search products", text: "lamp" },
    ]),
  )
  assert.deepEqual(statuses(late), ["check-1 pass", "check-2 pass", "check-3 pass", "check-4 pass"])
  assert.equal(late.coverage.missing.length, 0)

  const wrong = await run(
    draft([
      ...search,
      { do: "miss", text: "Open until nine" },
      { do: "item", kind: "heading", name: "Results for chair", state: "visible" },
    ]),
  )
  assert.deepEqual(statuses(wrong), ["check-1 pass", "check-2 fail", "check-3 fail"])
  assert.equal(wrong.verdict, "fail")

  // Without the wait, the same assertion misses the late result.
  const once = journeyRequest(draft(search))
  const hasty = await start(await plan({ ...once, recording: { ...once.recording, waitMs: undefined } })).done
  assert.equal(hasty.verdict, "fail")

})

test("runs stop at an ambiguous, unsafe or blocked action", { timeout: 60000 }, async (t) => {
  const { state, url } = await shop(t)
  register(url)
  const once = journeyRequest(draft(search))
  const ambiguous = await run(draft([{ do: "click", kind: "button", name: "View" }, { do: "see", text: "Lamp 1" }]))
  assert.equal(ambiguous.verdict, "inconclusive")
  const second = await run(
    draft([{ do: "click", kind: "button", name: "View", match: 2 }, { do: "see", text: "Lamp 2" }]),
  )
  assert.deepEqual(statuses(second), ["check-1 pass"])

  // The builder refuses this name. The live guard refuses it independently.
  const unsafe = compile([{ do: "click", kind: "button", name: "Delete account" }, { do: "see", text: "Corner" }])
  const guarded = await start(
    await plan({ ...once, recording: { actions: unsafe.actions, checkpoints: unsafe.checkpoints } }),
  ).done
  assert.equal(guarded.verdict, "inconclusive")
  assert.match(JSON.stringify(guarded.rows), /sensitive action/)

  const write = await run(draft([{ do: "click", kind: "button", name: "Add to basket" }, { do: "see", text: "Corner shop" }]))
  assert.equal(write.verdict, "inconclusive")
  assert(state.calls.every((c) => c.startsWith("GET ")), "No write may reach the site")
})

test("reading a page tries the draft, offers usable names and explains a stop", { timeout: 60000 }, async (t) => {
  const { state, url } = await shop(t)
  register(url)
  state.tracker = "http://localhost:9/pixel.gif"
  const before = history().length
  const read = (steps: Step[], signal = new AbortController().signal) =>
    readPage({ journey: draft(steps, { goal: "", screenshots: true }), width: 390 }, signal)
  const first = await read([])
  const offered = (kind: string, name: string) => first.items.filter((i) => i.kind === kind && i.name === name)
  assert.equal(offered("field", "Search products").length, 1)
  assert.deepEqual(offered("dropdown", "Sort by")[0]?.options, ["Relevance", "Newest first"])
  assert.deepEqual(offered("button", "View").map((i) => i.match), [1, 2])
  assert.equal(offered("link", "Orders").length, 0)
  assert.equal(first.unnamed, 1)
  assert.match(first.image!, /^data:image\/jpeg;base64,/)
  assert.match(first.blocked.join(), /pixel\.gif/)

  const next = await read([
    { do: "click", kind: "button", name: "Menu" },
    { do: "item", kind: "link", name: "Orders", state: "visible" },
    { do: "see", text: "Corner shop" },
    { do: "see", text: "Gift cards" },
    { do: "click", kind: "button", name: "Missing" },
    { do: "see", text: "Later" },
  ])
  assert.deepEqual(next.steps.map((s) => s.status), ["done", "pass", "pass", "fail", "stopped"])
  assert.equal(next.steps[1]!.already, undefined)
  assert.equal(next.steps[2]!.already, true)
  assert.match(next.steps[4]!.note!, /spelling/)
  assert(next.items.some((i) => i.kind === "link" && i.name === "Orders"))

  const stop = new AbortController()
  const pending = read(search, stop.signal)
  await assert.rejects(read([]), /being read/)
  stop.abort()
  await assert.rejects(pending)
  assert.equal((await read([])).unnamed, 1, "Stopping releases the reader")
  assert.equal(history().length, before, "Reading keeps no run")
})

async function app(t: TestContext, width = 320) {
  const ui = await serve(0)
  t.after(() => ui.close())
  const browser = await launch()
  t.after(() => browser.close())
  const page = await browser.newPage({ viewport: { width, height: 825 } })
  page.setDefaultTimeout(9000)
  const errors: string[] = []
  page.on("pageerror", (e) => errors.push(e.message))
  const button = (name: string) => page.getByRole("button", { name, exact: true })
  const step = (n: number) => page.getByRole("group", { name: new RegExp("^Step " + n + " ") })
  return { ui, page, errors, button, step, base: ui.url + "/#runs/" }
}

test(
  "a phone user builds, saves, edits and re-runs a journey that catches a changed page",
  { timeout: 90000 },
  async (t) => {
    const { state, url } = await shop(t)
    register(url)
    const { page, errors, button, step, base } = await app(t)
    await page.goto(base + "deployment/shop")
    await page.getByRole("link", { name: "New API test" }).waitFor()
    await button("Test a requirement").waitFor()
    await page.getByRole("link", { name: "Build a journey" }).click()
    await page.getByRole("heading", { name: "Build a journey" }).waitFor()
    await page.evaluate(axe.source)
    await accessible(page)

    await button("Preview journey").click()
    await page.getByText("Say what this journey proves.").waitFor()
    await page.waitForFunction(() => document.activeElement?.getAttribute("name") === "goal")
    await accessible(page)
    await page.getByLabel("What does this journey prove?").fill("Visitors can find a lamp")
    await page.getByText(/blank page could pass/).waitFor()
    await button("Add action").click()
    await step(1).getByLabel("What to do").selectOption("fill")
    await step(1).getByLabel("Field label").fill("Search products")
    await step(1).getByLabel("Text to enter").fill("ada@gmail.com")
    await button("Preview journey").click()
    await step(1).getByText(/made-up address/).waitFor()
    await step(1).getByLabel("Text to enter").fill("lamp")
    await button("Add check").click()
    await step(2).getByLabel("Text", { exact: true }).fill("Results for lamp")
    await button("Add action").click()
    await step(3).getByLabel("What to do").selectOption("press")
    await step(3).getByRole("combobox", { name: "Key", exact: true }).selectOption("Enter")
    await button("Move step 3 up").click()
    await button("Add action").click()
    await step(4).getByLabel("What to do").selectOption("focus")
    await step(4).getByLabel("Type").selectOption("field")
    await step(4).getByLabel("Name on the page").fill("Search products")
    await button("Move step 4 up").click()
    await button("Move step 3 up").click()
    await page.waitForFunction(() => document.activeElement?.getAttribute("aria-label") === "Move step 2 up")
    await button("Preview journey").click()
    const review = page.locator(".journey-review")
    await review.getByRole("heading", { name: "Review journey" }).waitFor()
    assert.deepEqual(await review.locator("ol > li").allInnerTexts(), [
      "Fill “Search products” with “lamp”",
      "Move focus to the field “Search products”",
      "Press Enter",
      "Check The text “Results for lamp” is shown",
    ])
    assert.deepEqual(state.calls, [], "Building and previewing send no traffic")
    await accessible(page)
    await fits(page)
    await page.setViewportSize({ width: 320, height: 825 })

    // Leaving and returning keeps the draft, never the approval.
    await page.getByRole("link", { name: "Back to app" }).click()
    await page.getByRole("link", { name: "Build a journey" }).click()
    await page.getByText("Your unsaved draft is back.").waitFor()
    assert.equal(await button("Save test").count(), 0)
    await button("Preview journey").click()
    await page.getByLabel("Test name").fill("find-lamp")
    await button("Save and run").click()
    await page.waitForURL(/#runs\/[a-f0-9-]{36}$/)
    await page.getByRole("button", { name: "Run again" }).waitFor({ timeout: 20000 })
    const passed = getRun(page.url().split("/").at(-1)!)
    assert.equal(passed.saved, "find-lamp")
    assert.deepEqual(statuses(passed), ["check-1 pass"])
    assert(passed.rows.find((r) => r.id === "check-1")?.evidence, "The check has a screenshot")

    await page.getByRole("link", { name: "Edit journey" }).click()
    await page.getByRole("heading", { name: "Edit journey" }).waitFor()
    assert.equal(await step(1).getByLabel("Text to enter").inputValue(), "lamp")
    await button("Add check").click()
    await step(5).getByLabel("What to check").selectOption("item")
    await step(5).getByLabel("Name on the page").fill("Results for lamp")
    await button("Preview journey").click()
    await button("Update test").click()
    await page.waitForURL(base + "deployment/shop")
    const request = loadCase("find-lamp").request
    assert.equal(request.recording?.checkpoints.length, 2)
    assert.equal(request.usePi, false)

    state.heading = "No matches for"
    await button("Run checks").click()
    await page.waitForURL(/#runs\/report\//)
    const report = await open(page.url().split("/").at(-1)!, true)
    assert.equal(report.verified?.result.ready, false)
    const failed = getRun(report.verified!.result.items[0]!.rows[0]!.run!)
    assert.equal(failed.verdict, "fail")
    assert.deepEqual(statuses(failed), ["check-1 fail", "check-2 fail"])
    assert.match(JSON.stringify(failed.rows), /Did not find/)
    assert.deepEqual(errors, [])
  },
)

test("the page list builds steps by keyboard and a stale edit cannot overwrite", { timeout: 90000 }, async (t) => {
  const { state, url } = await shop(t)
  register(url)
  const { page, errors, button, step, base } = await app(t, 1280)
  await page.goto(base + "journey/shop")
  await page.evaluate(axe.source)
  await page.getByLabel("What does this journey prove?").fill("Visitors can open the menu")
  await page.route("**/api/journey/read", () => {}, { times: 1 })
  await button("Read the page").press("Enter")
  await button("Stop").press("Enter")
  await page.getByRole("status").getByText("Stopped reading the page.").waitFor()
  state.tracker = "http://localhost:9/pixel.gif"
  await button("Read the page").press("Enter")
  await button("Review requests").press("Enter")
  await page.getByRole("dialog").getByText(/pixel\.gif/).waitFor()
  await button("Cancel").press("Enter")
  state.tracker = ""
  await page.getByRole("button", { name: "Click button “Menu”" }).press("Enter")
  await step(1).waitFor()
  assert.equal(await page.getByRole("button", { name: "Click button “Delete account”" }).count(), 0)
  await button("Try steps and read page").press("Enter")
  await step(1).getByText("Worked").waitFor()
  await page.getByRole("button", { name: "Check link “Orders”" }).press("Space")
  await page.getByRole("button", { name: "Check heading “Corner shop”" }).press("Space")
  await button("Try steps and read page").press("Enter")
  await step(3).getByText(/Also true before/).waitFor()
  await accessible(page)
  await fits(page)
  await step(1).getByLabel("Name on the page").fill("Menus")
  assert.equal(await page.getByText("Worked").count(), 0, "An edit clears results that no longer apply")
  await step(1).getByLabel("Name on the page").fill("Menu")
  await button("Remove step 3").press("Enter")
  assert.equal(await page.evaluate(() => document.activeElement?.closest("[data-step]")?.getAttribute("data-step")), "1")
  await button("Preview journey").press("Enter")
  await button("Save test").waitFor()
  assert.equal(await page.getByLabel("Test name").inputValue(), "visitors-can-open-the-menu")
  await button("Save test").press("Enter")
  await page.waitForURL(base + "deployment/shop")

  await page.getByRole("link", { name: "Edit journey visitors-can-open-the-menu" }).press("Enter")
  await button("Preview journey").press("Enter")
  await button("Update test").waitFor()
  // Another window saves first.
  const { storeTest } = await import("../src/collections.ts")
  const saved = loadCase("visitors-can-open-the-menu")
  storeTest([saved.name, saved.request, saved.revision], undefined, undefined, saved.updated)
  const newer = loadCase(saved.name).updated
  assert.notEqual(newer, saved.updated)
  await button("Update test").press("Enter")
  await page.getByRole("alert").getByText(/changed/).waitFor()
  assert.equal(loadCase(saved.name).updated, newer)
  assert.equal(await button("Update test").count(), 0)

  // An address change invalidates the preview, too.
  await page.goto(base + "deployment/shop")
  await page.reload()
  await page.getByRole("link", { name: "Edit journey " + saved.name, exact: true }).click()
  await button("Preview journey").click()
  await page.getByLabel("Test name").fill("menu-copy")
  const cfg = config()
  cfg.environments.shop!.url += "?changed"
  saveConfig(cfg)
  await button("Save test").click()
  await page.getByRole("alert").getByText(/setup changed/i).waitFor()
  assert(!hasCase("menu-copy"))

  state.broken = true
  await button("Preview journey").click()
  await button("Run once without saving").click()
  await page.waitForURL(/#runs\/[a-f0-9-]{36}$/)
  await page.getByRole("button", { name: "Run again" }).waitFor({ timeout: 20000 })
  const run = getRun(page.url().split("/").at(-1)!)
  assert.equal(run.verdict, "fail")
  assert.equal(run.saved, undefined)
  // The one-off run came from a saved test, so its correction goes back there.
  await page.getByRole("link", { name: "Edit journey at step 2" }).click()
  await page.getByRole("heading", { name: "Edit journey" }).waitFor()
  await page.getByRole("heading", { name: "What the run found" }).waitFor()

  for (const [path, text] of [
    ["journey/sample", /saved website/],
    ["journey/shop/not-here", /no longer available/],
  ] as const) {
    await page.goto(base + path)
    await page.getByRole("alert").getByText(text).waitFor()
    assert.equal(await button("Preview journey").count(), 0)
  }
  assert.deepEqual(errors, [])
})
