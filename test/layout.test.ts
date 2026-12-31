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
  near((await box(history.getByRole("heading"))).y, 20, "Heading of a short history")
})

/** Change the collection and measure before the browser renders a frame. */
const changeCollection = (page: Page, value: string, focus = "") =>
  page.evaluate(
    async ([value, focus]) => {
      const history = document.querySelector(".run-history")!
      const heading = history.querySelector("h2")!
      const select = history.querySelector<HTMLSelectElement>('[aria-label="Filter by collection"]')!
      let frames = 0
      requestAnimationFrame(() => frames++)
      const changed = new Promise<void>((done) =>
        new MutationObserver((_, observer) => {
          observer.disconnect()
          done()
        }).observe(history.querySelector(".run-items")!, { childList: true }),
      )
      select.value = value!
      select.dispatchEvent(new Event("change", { bubbles: true }))
      await changed
      const measure = () => ({
        top: heading.getBoundingClientRect().top,
        bottom: history.getBoundingClientRect().bottom,
        y: scrollY,
      })
      const now = { ...measure(), frames }
      if (focus)
        document.querySelector<HTMLElement>(focus)!.focus({ preventScroll: true, focusVisible: true } as FocusOptions)
      // Two frames, then a task after the second one has been laid out.
      await new Promise<void>((done) =>
        requestAnimationFrame(() => requestAnimationFrame(() => setTimeout(done))),
      )
      return { now, later: measure() }
    },
    [value, focus],
  )

test("a history that changes its length is in place at once and keeps the control in use", async (t) => {
  const { page } = await open(t, "#runs/" + ids[40])
  await page.getByRole("button", { name: "Run again" }).waitFor()
  const history = page.locator(".run-history")
  const heading = history.getByRole("heading")
  const collection = page.getByLabel("Filter by collection")
  const search = page.getByLabel("Search runs")
  const chips = page.locator(".history-filters")
  const detail = page.locator(".detail")
  const scroll = async (y: number) => {
    // Opening the list and moving the focus scroll in the next frame. Go after them.
    await page.evaluate(
      (y) =>
        new Promise<void>((done) =>
          requestAnimationFrame(() => {
            scrollTo(0, y)
            done()
          }),
        ),
      y,
    )
    await page.waitForFunction((y) => scrollY === y, y)
  }
  const visible = async (target: Locator, what: string) => {
    const { y, bottom } = await box(target)
    assert(y >= 0 && bottom <= page.viewportSize()!.height, `${what} is in view · ${y} to ${bottom}`)
    assert(await target.evaluate((e) => document.activeElement === e), what + " keeps the focus")
  }
  await page.setViewportSize({ width: 1440, height: 900 })
  // A short list adds nothing to the page, and its heading survives the end of it.
  await search.fill("no such run")
  near((await box(page.locator(".workspace"))).height, (await box(detail)).height, "Height beside a short history")
  await page.evaluate(() => scrollTo(0, document.documentElement.scrollHeight))
  assert((await box(heading)).y >= 0, "The heading is whole at the end of the page")
  await search.fill("")

  await page.addStyleTag({ content: ".results { padding-bottom: 4000px }" })
  for (const [width, height] of [[1440, 900], [820, 900], [1600, 1700]] as const) {
    const at = ` at ${width} × ${height}`
    await page.setViewportSize({ width, height })
    await page.evaluate(() => (document.activeElement as HTMLElement).blur())
    await scroll(2600)
    const short = await changeCollection(page, "autumn")
    assert.equal(short.now.frames, 0)
    near(short.now.top, 20, "Long to short" + at)
    assert.deepEqual(short.later, { top: short.now.top, bottom: short.now.bottom, y: 2600 })
    // Nothing in the history has the focus, so the report stays where it is.
    const long = await changeCollection(page, "")
    assert.equal(long.now.frames, 0)
    if (height === 900) near(long.now.bottom, height - 20, "Short to long" + at)
    else near(long.now.top, 20, "A long list that fits" + at)
    assert.deepEqual(long.later, { top: long.now.top, bottom: long.now.bottom, y: 2600 })
    // Focus in the same frame uses the new position and does not move the report.
    const moved = await changeCollection(page, "autumn", ".history-filters button")
    assert.equal(moved.later.y, 2600, "Focus after a change" + at)
    assert.deepEqual(await nested(page), [])

    // The list grows by keyboard, by pointer and while typing.
    await collection.focus()
    await scroll(2600)
    // Type the first option's name. Home scrolls the page on macOS.
    await page.keyboard.type("All collections")
    assert.equal(await collection.inputValue(), "")
    await visible(collection, "Collection" + at)
    if (height === 1700) assert.equal(await page.evaluate(() => scrollY), 2600, "No move without a reason")

    // The second page of pinned runs has four entries.
    await chips.getByRole("button", { name: "Pinned" }).click()
    await page.getByRole("button", { name: "Next page" }).click()
    assert.equal(await page.locator(".run-items .item").count(), 4)
    await scroll(2600)
    const all = chips.getByRole("button", { name: "All", exact: true })
    await all.click()
    await visible(all, "All" + at)

    await search.fill("no such run")
    await scroll(2600)
    await page.keyboard.press("ControlOrMeta+a")
    await page.keyboard.press("Backspace")
    assert.equal(await search.inputValue(), "")
    await visible(search, "Search" + at)
    if (height === 1700) assert.equal(await page.evaluate(() => scrollY), 2600, "No move without a reason")
  }

  // Small screens show the list alone. Growing it leaves the field in view.
  await page.setViewportSize({ width: 390, height: 760 })
  await history.waitFor({ state: "hidden" })
  await page.getByRole("button", { name: "Recent runs", exact: true }).click()
  for (const width of [390, 320]) {
    await page.setViewportSize({ width, height: 760 })
    await history.waitFor()
    assert.equal(await detail.isVisible(), false, "The list is alone at " + width)
    await scroll(0)
    await search.fill("no such run")
    await search.fill("")
    await visible(search, "Search at " + width)
    assert.equal(await page.evaluate(() => scrollY), 0, "No move at " + width)
    assert.equal(await overflow(page), 0)
  }
  await page.evaluate(axe.source)
  await accessible(page)
})

test("the history keeps its place through resizing and back navigation", async (t) => {
  const { page, url } = await open(t, "#runs/" + ids[40])
  const history = page.locator(".run-history")
  const detail = page.locator(".detail")
  const search = page.getByLabel("Search runs")
  const pages = page.getByLabel("History page", { exact: true })
  const active = page.locator('.run-items [aria-current="true"]')
  const recent = page.getByRole("button", { name: "Recent runs", exact: true })
  const back = page.getByRole("button", { name: "Back to result", exact: true })
  // Each run has its own goal, so an outgoing report cannot stand in for the next.
  const report = (id: string) => detail.getByRole("heading", { name: getRun(id).plan.goal, exact: true })
  const activeInView = () =>
    page.waitForFunction(() => {
      const item = document.querySelector('.run-items [aria-current="true"]')
      if (!item) return false
      const { top, bottom, height } = item.getBoundingClientRect()
      return height > 0 && top >= 0 && bottom <= innerHeight
    })
  await report(ids[40]!).waitFor()

  for (const width of [390, 320]) {
    // Beside the report there is no switch. On a small screen the report comes first.
    await page.setViewportSize({ width: 1280, height: 760 })
    await history.waitFor()
    assert(await detail.isVisible())
    assert.equal(await recent.count(), 0)
    await page.setViewportSize({ width, height: 760 })
    await history.waitFor({ state: "hidden" })
    assert(await report(ids[40]!).isVisible())

    // The open list survives a wide window and keeps its page.
    await recent.click()
    await activeInView()
    assert.equal(await detail.isVisible(), false)
    await pages.selectOption("2")
    await page.setViewportSize({ width: 1280, height: 760 })
    await detail.waitFor()
    assert(await history.isVisible())
    assert.equal(await pages.inputValue(), "2")
    await page.setViewportSize({ width, height: 760 })
    await detail.waitFor({ state: "hidden" })
    assert.equal(await pages.inputValue(), "2")
    assert.equal(await overflow(page), 0)

    // Choosing a run shows its report. Back shows the earlier report, not the list.
    const item = page.locator(".run-items .item").nth(3)
    const chosen = (await item.getAttribute("data-run"))!
    assert.notEqual(chosen, ids[40])
    await item.click()
    await page.waitForURL(url + "/#runs/" + chosen)
    await report(chosen).waitFor()
    assert.equal(await history.isVisible(), false)
    await page.goBack()
    await page.waitForURL(url + "/#runs/" + ids[40])
    await report(ids[40]!).waitFor()
    assert.equal(await history.isVisible(), false)

    // The list then opens at the run of that report.
    await recent.click()
    await activeInView()
    assert.equal(await active.getAttribute("data-run"), ids[40])

    // Back also closes an open list, and a search is still there afterwards.
    const other = page.locator(".run-items .item:not(.active)").last()
    const next = (await other.getAttribute("data-run"))!
    await other.click()
    await page.waitForURL(url + "/#runs/" + next)
    await report(next).waitFor()
    await recent.click()
    await search.fill("no such run")
    await page.goBack()
    await page.waitForURL(url + "/#runs/" + ids[40])
    await report(ids[40]!).waitFor()
    assert.equal(await history.isVisible(), false)
    await recent.click()
    assert.equal(await search.inputValue(), "no such run")
    await page.getByRole("button", { name: "Show the open run" }).click()
    await activeInView()
    assert.equal(await search.inputValue(), "")
    assert(await active.evaluate((e) => document.activeElement === e))
    await back.click()
    await report(ids[40]!).waitFor()
    assert.equal(await history.isVisible(), false)
  }
  await page.evaluate(axe.source)
  await accessible(page)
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
    await page.getByRole("button", { name: "Recent runs" }).click()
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
