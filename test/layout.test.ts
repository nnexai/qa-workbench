import "./support.ts"
import { longHistory, projectWithFaults } from "./layout-fixture.ts"
import { gitOnly } from "./work-fixture.ts"
import { accessible, fits } from "./web-checks.ts"
import assert from "node:assert/strict"
import { test, type TestContext } from "node:test"
import axe from "axe-core"
import type { Locator, Page } from "playwright-core"
import { launch } from "../src/browser.ts"
import { getRun, read, runPath, write } from "../src/local.ts"
import { serve } from "../src/server.ts"
import { randomUUID } from "node:crypto"
import { cpSync } from "node:fs"
import { join } from "node:path"

const widths = [320, 390, 1280, 1600]
const ids = await longHistory(218, 14)

async function open(t: TestContext, path: string, scale = 1) {
  const ui = await serve(0)
  t.after(() => ui.close())
  const browser = await launch()
  t.after(() => browser.close())
  const page = await browser.newPage({ viewport: { width: 1280, height: 900 }, deviceScaleFactor: scale })
  page.setDefaultTimeout(9000)
  const errors: string[] = []
  page.on("pageerror", (e) => errors.push(e.message))
  t.after(() => assert.deepEqual(errors, []))
  await page.goto(ui.url + "/" + path)
  return { page, url: ui.url }
}
const near = (a: number, b: number, what: string, by = 1) =>
  assert(Math.abs(a - b) <= by, `${what} · ${a} and ${b}`)
async function box(target: Locator) {
  const b = (await target.boundingBox())!
  return { ...b, right: b.x + b.width, bottom: b.y + b.height, middle: b.y + b.height / 2 }
}
// An empty inline block sits on the baseline of the line it starts.
const baseline = (target: Locator) =>
  target.evaluate((e) => {
    const probe = document.createElement("i")
    probe.style.cssText = "display:inline-block;width:0;height:0"
    e.prepend(probe)
    const { bottom } = probe.getBoundingClientRect()
    probe.remove()
    return bottom
  })
const overflow = (page: Page) => page.evaluate(() => document.documentElement.scrollWidth - innerWidth)
/** Elements that would scroll by themselves inside the page. */
const nested = (page: Page) =>
  page.evaluate(() =>
    [...document.querySelectorAll<HTMLElement>("main *")]
      .filter(
        (e) => /auto|scroll/.test(getComputedStyle(e).overflowY) && e.scrollHeight > e.clientHeight + 1,
      )
      .map((e) => e.className),
  )

test("project links share the baseline of the intro and keep icons on their first line", gitOnly, async (t) => {
  projectWithFaults("ledger", "Ledger")
  const { page } = await open(t, "#projects")
  const intro = page.locator(".page-intro > p")
  const links = page.locator(".page-links .link")
  await links.nth(1).waitFor()
  assert.deepEqual(await links.allInnerTexts(), [
    "Test reliability · 0 of 2 faults caught",
    "Combined reports",
  ])
  async function check(width: number) {
    await page.setViewportSize({ width, height: 900 })
    assert.equal(await overflow(page), 0, "Overflow at " + width)
    for (const link of await links.all()) {
      const line = await link.locator("span").evaluate((e) => {
        const range = document.createRange()
        range.selectNodeContents(e)
        const first = range.getClientRects()[0]!
        return first.top + first.height / 2
      })
      near((await box(link.locator("svg"))).middle, line, "Icon beside its text at " + width, 1.5)
    }
  }
  for (const width of widths) {
    await check(width)
    if (width < 1000) continue
    const text = await baseline(intro)
    for (const link of await links.all()) near(await baseline(link.locator("span")), text, "Baseline", 0.5)
  }
  await page.evaluate(axe.source)
  await accessible(page)
  await fits(page)
  // Long translations and counts wrap within the page, below the same edge.
  await links.nth(0).locator("span").evaluate((e) => {
    e.textContent = "Zuverlässigkeit der Prüfungen · 1.026 von 1.034 absichtlich eingebauten Fehlern erkannt"
  })
  for (const width of widths) await check(width)
  await page.setViewportSize({ width: 320, height: 900 })
  assert((await box(links.nth(0))).height > 30, "The long label wraps")
  near((await box(links.nth(0))).x, (await box(intro)).x, "Left edge")
  near((await box(links.nth(1))).x, (await box(intro)).x, "Left edge")
  await links.nth(1).focus()
  await page.keyboard.press("Enter")
  await page.getByRole("heading", { name: "Combined reports" }).waitFor()
})

test("an action beside a field lines up with the field and not with its label or help", async (t) => {
  for (const scale of [1, 1.5]) {
    const { page } = await open(t, "#models", scale)
    const field = page.getByLabel("Runner default")
    const action = page.getByRole("button", { name: "Use for all roles" })
    const help = page.locator("#runner-help")
    await field.fill("provider/a-long-model-name")
    // Browser zoom gives the page fewer CSS pixels at a higher scale.
    for (const width of [...widths, 481, 853, 1067]) {
      await page.setViewportSize({ width, height: 900 })
      const at = ` at ${width}, scale ${scale}`
      const [input, button, note] = [await box(field), await box(action), await box(help)]
      assert(note.y >= input.bottom, "Help stays below the field" + at)
      near(note.x, input.x, "Help starts with the field" + at)
      if (width > 480) {
        near(button.y, input.y, "Top edge" + at)
        near(button.bottom, input.bottom, "Bottom edge" + at)
        assert(button.x > input.right)
      } else {
        assert(button.y >= note.bottom, "The stacked action follows the help" + at)
        near(button.x, input.x, "Left edge" + at)
        near(button.right, input.right, "Right edge" + at)
      }
      const role = page.locator(".role").first()
      const [model, level] = [await box(role.locator("input")), await box(role.locator("select"))]
      near(model.height, level.height, "Field heights" + at)
      near(model.height, button.height, "Action height" + at)
      if (width > 800) near(model.y, level.y, "Fields in a role" + at)
      assert.equal(await overflow(page), 0, "Overflow" + at)
    }
    assert.equal(await field.getAttribute("aria-describedby"), "runner-help")
    await field.focus()
    await page.keyboard.press("Tab")
    assert(await action.evaluate((e) => document.activeElement === e && getComputedStyle(e).outlineStyle !== "none"))
    await page.keyboard.press("Enter")
    assert.equal(await page.locator('.role input[name="reviewer"]').inputValue(), "provider/a-long-model-name")
    await page.evaluate(axe.source)
    await fits(page)
    await accessible(page)
  }
})

test("a long history opens at the current run, pages without its own scrollbar and works by keyboard", async (t) => {
  const old = ids[90]!
  const { page, url } = await open(t, "#runs/" + old)
  const items = page.locator(".run-items .item")
  const active = page.locator('.run-items [aria-current="true"]')
  const pages = page.getByLabel("History page", { exact: true })
  const next = page.getByRole("button", { name: "Next page" })
  const back = page.getByRole("button", { name: "Previous page" })
  const reopen = page.getByRole("button", { name: "Show the open run" })
  const focused = () => page.evaluate(() => (document.activeElement as HTMLElement).dataset.run)
  await page.getByRole("button", { name: "Run again" }).waitFor()
  for (const width of [820, 1280, 1600]) {
    await page.setViewportSize({ width, height: 900 })
    assert.deepEqual(await nested(page), [], "One scrollbar at " + width)
    assert.equal(await overflow(page), 0)
  }
  // A deep link opens the page of its run. The options say what each one holds.
  assert.equal(await items.count(), 10)
  assert.equal(await active.getAttribute("data-run"), old)
  assert.equal(await page.locator(".run-history .count").innerText(), "218")
  const options = await pages.locator("option").allInnerTexts()
  assert.equal(options.length, 22)
  assert.match(options[0]!, /^Page 1 · Pinned, \d/)
  assert.match(options[1]!, /^Page 2 · \d/)
  assert.match(options[2]!, /^Page 3 · \d/)
  await page.evaluate(axe.source)
  await accessible(page)
  // Every run appears once, with just two pins before the latest result.
  const seen: string[] = []
  for (let i = 0; i < 22; i++) {
    await pages.selectOption(String(i))
    seen.push(...(await items.evaluateAll((all) => all.map((e) => (e as HTMLElement).dataset.run!))))
  }
  assert.deepEqual(seen, [...ids.slice(-14, -12), ...ids.slice(0, -14), ...ids.slice(-12)])
  assert(await next.isDisabled())
  assert.equal(await page.getByRole("button", { name: /^Next \d+ runs?$/ }).count(), 0)
  // Leaving the page of the open run offers a way back.
  await reopen.click()
  assert.equal(await active.getAttribute("data-run"), old)
  assert.equal(await focused(), old)
  assert.equal(await reopen.count(), 0)
  // Search starts at the best match and clearing it returns to the open run.
  const search = page.getByLabel("Search runs")
  await search.fill("reload")
  assert.equal(await pages.inputValue(), "0")
  await reopen.waitFor()
  await search.fill("no such run")
  assert.equal(await items.count(), 0)
  assert.equal(await pages.count(), 0)
  await reopen.click()
  assert.equal(await search.inputValue(), "")
  assert.equal(await focused(), old)
  // Arrows cross the pages. Modified arrows keep their browser meaning.
  await pages.selectOption("2")
  await items.last().focus()
  const last = await focused()
  await page.keyboard.press("ArrowDown")
  assert.equal(await pages.inputValue(), "3")
  assert.equal(await focused(), ids[ids.indexOf(last!) + 1])
  await page.keyboard.press("ArrowUp")
  assert.equal(await pages.inputValue(), "2")
  assert.equal(await focused(), last)
  await page.keyboard.press("Control+ArrowUp")
  assert.equal(await focused(), last)
  await page.keyboard.press("Enter")
  await page.waitForURL(url + "/#runs/" + last)
  await page.getByRole("heading", { name: getRun(last!).plan.goal }).waitFor()
  assert.equal(await active.getAttribute("data-run"), last)
  assert.equal(await pages.inputValue(), "2")
  await page.goBack()
  await page.waitForURL(url + "/#runs/" + old)
  await active.and(page.locator(`[data-run="${old}"]`)).waitFor()
  await back.click()
  assert.equal(await reopen.count(), 1)
})

test("the history follows a long report and shows what receives focus", async (t) => {
  const { page } = await open(t, "#runs/" + ids[40])
  await page.getByRole("button", { name: "Run again" }).waitFor()
  await page.addStyleTag({ content: ".results { padding-bottom: 4000px }" })
  const history = page.locator(".run-history")
  await page.mouse.move(150, 500)
  await page.mouse.wheel(0, 2600)
  await page.waitForFunction(() => scrollY === 2600)
  // The wheel over the list moved the page. The end of the list stays in view.
  const more = page.getByRole("button", { name: /^Next 10 runs/ })
  near((await box(history)).bottom, 880, "Bottom of the history")
  const top = () => page.evaluate(() => document.activeElement!.getBoundingClientRect().top)
  await more.focus()
  // Ten runs, three paging controls, four filters including Pinned, then the collection.
  for (let i = 0; i < 18; i++) {
    await page.keyboard.press("Shift+Tab")
    await page.waitForFunction(() => document.activeElement!.getBoundingClientRect().top >= 0)
  }
  assert.equal(await page.evaluate(() => document.activeElement?.getAttribute("aria-label")), "Filter by collection")
  await page.mouse.wheel(0, 2600)
  await page.waitForFunction(() => scrollY > 2600)
  await more.click()
  await page.waitForFunction(() => scrollY < 1000)
  assert((await top()) >= 0)
  assert.equal(await page.locator(".run-items .item").first().evaluate((e) => document.activeElement === e), true)
  // A history that fits stays whole beside the report.
  await page.getByLabel("Filter by collection").selectOption("autumn")
  await page.evaluate(() => scrollTo(0, 2600))
  await page.waitForFunction(() => scrollY === 2600)
  near((await box(history)).y, 20, "Top of a short history")
})

test("new runs do not move the page being read and small screens return to the open run", async (t) => {
  const { page, url } = await open(t, "#runs/" + ids[90])
  const active = page.locator('.run-items [aria-current="true"]')
  const pages = page.getByLabel("History page", { exact: true })
  const listed = () =>
    page.locator(".run-items .item").evaluateAll((all) => all.map((e) => (e as HTMLElement).dataset.run))
  await active.waitFor()
  await pages.selectOption("5")
  const first = (await listed())[0]
  const id = randomUUID()
  cpSync(runPath(ids[0]!), runPath(id), { recursive: true })
  const started = new Date(Date.now() + 1000).toISOString()
  write(join(runPath(id), "run.json"), { ...getRun(ids[0]!), id, started })
  write(join(runPath(id), "summary.json"), { ...read(join(runPath(ids[0]!), "summary.json")), id, started })
  await page.evaluate(() => dispatchEvent(new Event("focus")))
  await page.locator(".run-history .count").getByText("219").waitFor()
  assert.equal(await pages.inputValue(), "5")
  assert((await listed()).includes(first))

  for (const width of [320, 390]) {
    await page.setViewportSize({ width, height: 760 })
    await page.goto(url + "/#runs/" + ids[90])
    await page.reload()
    await page.getByRole("button", { name: "Browser history" }).click()
    await active.waitFor()
    await page.waitForFunction(() => {
      const { top, bottom } = document.querySelector(".run-items .active")!.getBoundingClientRect()
      return top >= 0 && bottom <= innerHeight
    })
    assert.equal(await overflow(page), 0)
    assert.deepEqual(await nested(page), [])
    // Ten entries, even when the titles wrap. The unpaged list was 26,000 px high.
    assert((await page.evaluate(() => document.documentElement.scrollHeight)) < 2200)
    await page.getByRole("button", { name: /^Next 10 runs/ }).click()
    const start = page.locator(".run-items .item").first()
    assert(await start.evaluate((e) => document.activeElement === e))
    await page.waitForFunction(() => document.activeElement!.getBoundingClientRect().top >= 0)
    await page.evaluate(axe.source)
    await accessible(page)
    const chosen = await start.getAttribute("data-run")
    await start.click()
    await page.waitForURL(url + "/#runs/" + chosen)
    await page.getByRole("button", { name: "Run again" }).waitFor()
  }
})

test("a tall review beside an editor scrolls with the page and opens at its heading", async (t) => {
  const { page } = await open(t, "#runs/api/storefront")
  await page.setViewportSize({ width: 1100, height: 420 })
  const [endpoint, status] = [
    page.getByRole("combobox", { name: "Endpoint", exact: true }),
    page.getByLabel("Expected status"),
  ]
  await status.waitFor()
  near((await box(endpoint)).y, (await box(status)).y, "Fields in a row")
  near((await box(endpoint)).height, (await box(status)).height, "Fields in a row")
  for (let i = 0; i < 3; i++) await page.getByRole("button", { name: "Add check" }).click()
  for (const field of await page.getByLabel("JSON pointer").all()) await field.fill("/items")
  await page.evaluate(() => scrollTo(0, document.documentElement.scrollHeight))
  await page.getByRole("button", { name: "Preview test" }).click()
  await page.getByRole("button", { name: "Save test" }).waitFor()
  assert.deepEqual(await nested(page), [])
  const review = page.locator("aside")
  assert(await review.evaluate((e) => document.activeElement === e))
  const { y } = await box(review)
  assert(y >= 0 && y < 300, "The review starts in view at " + y)
  await page.evaluate(() => scrollTo(0, document.documentElement.scrollHeight))
  const save = await box(page.getByRole("button", { name: "Save test" }))
  assert(save.bottom <= 420, "Its actions remain in reach")
})
