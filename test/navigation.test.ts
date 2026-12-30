import { browserRuns, hours, report } from "./reports-fixture.ts"
import { register } from "./verify-fixture.ts"
import { accessible, fits } from "./web-checks.ts"
import assert from "node:assert/strict"
import { test, type TestContext } from "node:test"
import axe from "axe-core"
import type { Page } from "playwright-core"
import { launch } from "../src/browser.ts"
import { editCollection, getCollection } from "../src/collections.ts"
import { cases, config, saveConfig } from "../src/local.ts"
import { configSchema } from "../src/model.ts"
import { history } from "../src/run.ts"
import { serve } from "../src/server.ts"
import { place, type Place } from "../web/routes.ts"

const id = "11111111-2222-4333-8444-555555555555"
// Every address the app has handed out, and the part of the header it lights.
const routes: Record<Place, string[]> = {
  apps: [
    "", "#", "#apps", "#unknown", "#runs/deployment", "#runs/deployment/shop", "#runs/deployment/shop/a,b",
    "#runs/test-url", "#runs/suite", "#runs/api/shop", "#runs/strength/shop", "#runs/journey/shop/a",
    "#runs/reuse/shop", "#runs/ready/shop", "#runs/page-api/shop", "#runs/android", "#runs/android/notes", "#runs/android-journey",
    "#runs/android-journey/notes", "#runs/stability", "#runs/stability/plan/shop?tests=a&path=/v/1",
  ],
  results: [
    "#runs", "#runs/" + id, "#runs/" + id + "/check%2Fone", "#runs/report/" + id, "#runs/report/" + id + "/android-notes",
    "#runs/site/shop", "#runs/app/com.example.timekeeper", "#runs/history", "#runs/history/environment/shop", "#runs/phone-diff/" + id, "#runs/stability/results/" + id + "/3",
    "#planning/" + id, "#projects/verify/" + id,
  ],
  tests: ["#saved", "#collections", "#collections/release"],
  projects: ["#projects", "#projects/" + id, "#projects/" + id + "/save", "#projects/controls", "#projects/verify"],
  environments: ["#environments", "#environments/shop"],
  models: ["#models"],
}

test("every existing address belongs to one part of the header", () => {
  for (const [expected, all] of Object.entries(routes))
    for (const hash of all) assert.equal(place(hash), expected, hash)
})

async function open(t: TestContext, width: number) {
  const ui = await serve(0)
  t.after(() => ui.close())
  const browser = await launch()
  t.after(() => browser.close())
  const page = await browser.newPage({ viewport: { width, height: 700 } })
  page.setDefaultTimeout(9000)
  const errors: string[] = []
  page.on("pageerror", (e) => errors.push(e.message))
  await page.goto(ui.url)
  await page.locator("main h1").waitFor()
  await page.evaluate(axe.source)
  const main = page.getByRole("navigation", { name: "Main" })
  const menu = page.getByRole("navigation", { name: "Workspace" })
  return {
    ui, page, errors, main, menu,
    trigger: menu.getByRole("button", { name: "Workspace" }),
    items: menu.getByRole("link"),
    current: () => page.locator("header [aria-current]").evaluateAll((all) => all.map((e) => e.textContent!.trim())),
    focused: () => page.evaluate(() => document.activeElement?.textContent?.trim()),
  }
}
// The whole header must be on screen and large enough to tap, in two rows.
async function usable(page: Page, width: number) {
  await page.setViewportSize({ width, height: 700 })
  const { height, boxes, clipped } = await page.evaluate(() => ({
    height: document.querySelector("header")!.getBoundingClientRect().height,
    clipped: [...document.querySelectorAll("header, header *")].filter((e) => e.scrollWidth > e.clientWidth + 1 && getComputedStyle(e).overflowX !== "visible").length,
    boxes: [...document.querySelectorAll("header :is(a, button)")].map((e) => {
      const { left, right, height } = e.getBoundingClientRect()
      return { name: e.textContent!, left, right, height }
    }),
  }))
  assert(height <= 105, `Header is ${height} px high at ${width}`)
  assert.equal(clipped, 0)
  for (const b of boxes) assert(b.left >= 0 && b.right <= width && b.height >= 24, JSON.stringify({ width, ...b }))
}

test("Apps is home for an empty workspace, for Git projects alone and once a site exists", { timeout: 60000 }, async (t) => {
  const { ui, page, main, current, errors, trigger, items } = await open(t, 390)
  const start = page.getByRole("banner").getByRole("button", { name: "Test a requirement" })
  const note = page.getByRole("link", { name: "Open Local projects" })
  const landing = async () => {
    await page.goto("about:blank")
    await page.goto(ui.url)
    await page.getByRole("form", { name: "Test a URL" }).waitFor()
    await page.evaluate(axe.source)
    assert.deepEqual(await current(), ["Apps"])
    assert.equal(await page.locator(".verification-back,.run-actions,.deploy-start").count(), 0)
    assert.equal(await page.locator("form.address-bar button").count(), 1)
    assert.equal(await page.getByRole("link", { name: "Test a URL" }).count(), 0)
    assert.equal(await page.title(), "Apps · QA Workbench")
    for (const width of [320, 390, 1280]) {
      await usable(page, width)
      await accessible(page)
    }
    await fits(page)
    await page.setViewportSize({ width: 390, height: 700 })
  }
  await landing()
  assert.equal(await note.count(), 0)
  // The header does not offer a second, competing way to start.
  assert.equal(await page.locator("header .primary").count(), 0)
  assert.equal(await start.count(), 0)

  register("ledger")
  await landing()
  await note.click()
  await page.getByRole("heading", { name: "Projects", exact: true }).waitFor()
  assert.deepEqual(await current(), ["Workspace"])
  assert.equal(await page.title(), "Local projects · QA Workbench")
  await trigger.click()
  assert.deepEqual(await current(), ["Workspace", "Local projectsCheck Git changes against a request"])
  await items.filter({ hasText: "Model settings" }).click()
  await page.waitForURL(/#models$/)

  saveConfig(configSchema.parse({ ...config(), environments: { shop: { url: "http://127.0.0.1:9/" } } }))
  await landing()
  assert.equal(await note.count(), 0)
  await page.getByRole("link", { name: /^shop/ }).click()
  await page.waitForURL(/#runs\/deployment\/shop$/)
  assert.deepEqual(await current(), ["Apps"])
  // The site on screen is the suggested target, and only a suggestion.
  const create = page.getByRole("button", { name: "Test a requirement" })
  await create.click()
  const dialog = page.getByRole("dialog", { name: "Test a requirement" })
  assert.equal(await dialog.getByLabel("URL or environment").inputValue(), "shop")
  await page.keyboard.press("Escape")
  assert(await create.evaluate((e) => e === document.activeElement))
  await main.getByRole("link", { name: "Results" }).click()
  await page.waitForURL(/#runs$/)
  assert.equal(await start.count(), 0)
  await main.getByRole("link", { name: "Tests" }).click()
  await page.getByRole("button", { name: "Test a requirement", exact: true }).click()
  assert.equal(await dialog.getByLabel("URL or environment").inputValue(), "")
  await page.keyboard.press("Escape")
  assert.deepEqual(errors, [])
})

test("old addresses open their page and Back returns through them", { timeout: 60000 }, async (t) => {
  const [run] = await browserRuns(1, () => ({ goal: "An earlier page", ago: hours }))
  const saved = report({ title: "Release 7", ago: 2 * hours, sites: [{ id: "shop", checks: { cart: "pass" } }] })
  const { ui, page, current, errors } = await open(t, 1280)
  const heading = (name: string) => page.getByRole("heading", { name, exact: true }).first()
  for (const [hash, name, tab] of [
    ["#runs/" + run, "An earlier page", "Results"],
    ["#runs/report/" + saved, "Release 7", "Results"],
    ["#saved", "Saved tests", "Tests"],
    ["#collections", "Collections", "Tests"],
    ["#environments", "Environment setup", "Workspace"],
    ["#runs/android", "Android apps", "Apps"],
  ] as const) {
    await page.goto(ui.url + "/" + hash)
    await heading(name).waitFor()
    assert.deepEqual(await current(), [tab], hash)
  }
  await page.goBack()
  await heading("Environment setup").waitFor()
  await page.goBack()
  await heading("Collections").waitFor()
  assert.deepEqual(await current(), ["Tests"])
  // The alias and the new address are the same page.
  const text = async (hash: string) => {
    await page.goto(ui.url + "/" + hash)
    await page.getByRole("form", { name: "Test a URL" }).waitFor()
    return page.locator("main h1").innerText()
  }
  assert.equal(await text("#runs/deployment"), await text("#apps"))
  assert.deepEqual(errors, [])
})

test("the Workspace menu works by keyboard, touch and pointer without losing the reader's place", { timeout: 60000 }, async (t) => {
  const { page, main, trigger, items, focused, errors } = await open(t, 1280)
  const expanded = () => trigger.getAttribute("aria-expanded")
  await main.getByRole("link", { name: "Tests" }).focus()
  await page.keyboard.press("Tab")
  assert.equal(await focused(), "Workspace")
  // Enter opens it and Tab moves in. Escape gives the focus back.
  await page.keyboard.press("Enter")
  assert.equal(await expanded(), "true")
  await accessible(page)
  await page.keyboard.press("Tab")
  assert.match((await focused())!, /^Local projects/)
  await page.keyboard.press("Escape")
  assert.deepEqual([await expanded(), await focused(), await items.count()], ["false", "Workspace", 0])
  // The arrow keys open it at either end and wrap.
  await page.keyboard.press("ArrowDown")
  assert.match((await focused())!, /^Local projects/)
  await page.keyboard.press("ArrowUp")
  assert.match((await focused())!, /^Model settings/)
  await page.keyboard.press("Home")
  await page.keyboard.press("ArrowDown")
  assert.match((await focused())!, /^Environment setup/)
  await page.keyboard.press("Enter")
  await page.waitForURL(/#environments$/)
  assert.deepEqual([await expanded(), await focused()], ["false", "Workspace"])
  // Leaving with Tab closes it without pulling the focus back.
  await page.keyboard.press("ArrowUp")
  await page.keyboard.press("Tab")
  assert.equal(await expanded(), "false")
  assert.notEqual(await focused(), "Workspace")
  // Choosing the open page still closes the menu.
  await trigger.click()
  await items.filter({ hasText: "Environment setup" }).click()
  assert.equal(await expanded(), "false")

  for (const width of [320, 390]) {
    await usable(page, width)
    await trigger.click()
    await accessible(page)
    for (const box of await items.evaluateAll((all) => all.map((e) => e.getBoundingClientRect().toJSON())))
      assert(box.left >= 0 && box.right <= width && box.height >= 44, JSON.stringify(box))
    await page.locator("main").click({ position: { x: 5, y: 500 } })
    assert.equal(await expanded(), "false")
  }
  assert.deepEqual(errors, [])
})

test("the header stays in place while a run or plan is active", { timeout: 60000 }, async (t) => {
  const [run] = await browserRuns(1, () => ({ goal: "Still open", ago: hours }))
  const { page, errors } = await open(t, 1280)
  const workspace = page.getByRole("button", { name: "Workspace" })
  let state: object = {}
  await page.route("**/api/catalog", async (route) => {
    // The page already holds this catalog. Ask for a full one to change.
    const { "if-none-match": _, ...headers } = route.request().headers()
    const response = await route.fetch({ headers })
    await route.fulfill({ response, json: { ...(await response.json()), ...state } })
  })
  const refresh = () => page.evaluate(() => window.dispatchEvent(new Event("focus")))
  const x = (await workspace.boundingBox())!.x
  for (const [label, value, href] of [
    ["Running", { active: run }, "#runs/" + run],
    ["Planning", { planning: { id, stage: "planning" } }, "#planning/" + id],
    ["Plan ready", { planning: { id, stage: "review" } }, "#planning/" + id],
  ] as const) {
    state = value
    await page.setViewportSize({ width: 1280, height: 700 })
    await refresh()
    const link = page.getByRole("banner").getByRole("link", { name: label, exact: true })
    await link.waitFor()
    assert.equal(await link.getAttribute("href"), href)
    assert(Math.abs((await workspace.boundingBox())!.x - x) < 16, label + " moved Workspace")
    for (const width of [320, 390, 1280]) {
      await usable(page, width)
      await accessible(page)
    }
  }
  assert.deepEqual(errors, [])
})

test("one library entry creates a reusable test and a collection keeps its own", { timeout: 60000 }, async (t) => {
  editCollection({ op: "create", title: "May release" })
  const before = history().length
  const { page, main, errors } = await open(t, 320)
  const button = (name: string) => page.getByRole("button", { name, exact: true })
  const tests = page.getByRole("navigation", { name: "Tests" })
  await main.getByRole("link", { name: "Tests" }).click()
  await page.getByRole("link", { name: "with their app" }).waitFor()
  assert.equal(await tests.getByRole("link", { name: "Saved tests" }).getAttribute("aria-current"), "page")
  await fits(page)
  await accessible(page)
  await page.setViewportSize({ width: 320, height: 640 })
  await button("Test a requirement").click()
  const dialog = page.getByRole("dialog")
  const target = dialog.getByLabel("URL or environment")
  await target.fill("sample")
  await button("Preview plan").click()
  await button("Save as test").click()
  const name = dialog.getByLabel("Test name")
  await name.waitFor()
  await accessible(page)
  await name.fill("draft-smoke")
  await button("Save test").click()
  await dialog.getByText(/Saved as/).waitFor()
  assert.deepEqual([cases().some((c) => c.name === "draft-smoke"), history().length], [true, before])
  await page.keyboard.press("Escape")
  await page.getByText("draft-smoke", { exact: true }).waitFor()

  await tests.getByRole("link", { name: "Collections" }).click()
  await page.getByRole("heading", { name: "Collections" }).waitFor()
  assert.equal(await tests.getByRole("link", { name: "Collections" }).getAttribute("aria-current"), "page")
  await page.getByRole("link", { name: /May release/ }).click()
  await button("Test a requirement here").waitFor()
  await fits(page)
  await page.setViewportSize({ width: 390, height: 700 })
  await button("Test a requirement here").click()
  await target.fill("sample")
  await dialog.getByRole("button", { name: "Run smoke test" }).click()
  await page.waitForURL(/#runs\/[0-9a-f-]{36}$/)
  await button("Run again").waitFor()
  assert.equal(getCollection("may-release").runs.length, 1)
  assert.deepEqual(errors, [])
})
