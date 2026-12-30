import "./support.ts"
import assert from "node:assert/strict"
import { test, type TestContext } from "node:test"
import axe from "axe-core"
import type { Page } from "playwright-core"
import { launch } from "../src/browser.ts"
import { storeTest } from "../src/collections.ts"
import { fromRequest, type Journey, type Step } from "../src/journey.ts"
import { planJourney } from "../src/journey-run.ts"
import { init, loadCase, saveConfig } from "../src/local.ts"
import { configSchema } from "../src/model.ts"
import { frozen } from "../src/plan.ts"
import { serve } from "../src/server.ts"
import { saveJourneyElsewhere } from "./journey-fixture.ts"
import { accessible, fits } from "./web-checks.ts"

init()
const menu: Step = { do: "click", kind: "button", name: "Menu" }
const see = (text: string): Step => ({ do: "see", text })
const journey = (...steps: Step[]): Journey => ({
  site: "shop", goal: "Visitors can shop", widths: [390], screenshots: true, steps,
})
const stepsOf = (name: string) => fromRequest(loadCase(name).request)!.steps

// Editing contacts no site, so none has to exist.
async function app(t: TestContext, name: string, width = 1280) {
  saveConfig(configSchema.parse({ environments: { shop: { url: "https://shop.invalid", screenshots: true } } }))
  const { plan } = await planJourney({ journey: journey(menu, see("Orders")) })
  storeTest([name, frozen(plan), plan.revision], undefined, undefined, null)
  const ui = await serve(0)
  t.after(() => ui.close())
  const browser = await launch()
  t.after(() => browser.close())
  const page = await browser.newPage({ viewport: { width, height: 825 } })
  page.setDefaultTimeout(20000)
  const errors: string[] = []
  page.on("pageerror", (e) => errors.push(e.message))
  const base = ui.url + "/#runs/"
  const step = (n: number) => page.getByRole("group", { name: new RegExp("^Step " + n + " ") })
  return {
    page, errors, base, step,
    shot: async (name: string) => {
      if (process.env.QA_SHOTS) await page.screenshot({ path: process.env.QA_SHOTS + "/" + name + ".png", fullPage: true })
    },
    edit: base + "journey/shop/" + name,
    button: (label: string) => page.getByRole("button", { name: label, exact: true }),
    text: (n: number) => step(n).getByLabel("Text", { exact: true }),
    back: page.getByText("Your unsaved draft is back."),
  }
}
// A busy browser may show no frame and run no timer before the page is left.
// Stop both, so that this happens every time instead of under load only.
const stall = (page: Page) =>
  page.evaluate(() => {
    window.requestAnimationFrame = () => 0
    window.setTimeout = (() => 0) as unknown as typeof setTimeout
  })
const focused = (page: Page) => page.evaluate(() => document.activeElement?.textContent?.trim() ?? "")

test("the last edit survives an immediate reload or Back", { timeout: 90000 }, async (t) => {
  const { page, errors, base, edit, button, step, text, back } = await app(t, "instant")
  await page.goto(edit)
  await text(2).waitFor()
  await stall(page)
  await text(2).fill("Baskets")
  await page.reload()
  await back.waitFor()
  assert.equal(await text(2).inputValue(), "Baskets")

  // Typing leaves the focus in the field. No blur or change event follows.
  await text(2).press("End")
  await stall(page)
  await page.keyboard.type(" and more")
  await page.reload()
  await back.waitFor()
  assert.equal(await text(2).inputValue(), "Baskets and more")

  for (const [change, holds] of [
    [() => page.getByRole("checkbox", { name: /Desktop/ }).check(), () => page.getByRole("checkbox", { name: /Desktop/ }).isChecked()],
    [() => step(1).getByLabel("Type").selectOption("link"), async () => (await step(1).getByLabel("Type").inputValue()) === "link"],
    [() => button("Move step 2 up").press("Enter"), async () => (await text(1).inputValue()) === "Baskets and more"],
    [() => button("Remove step 2").press("Enter"), async () => (await step(2).count()) === 0],
  ] as const) {
    await stall(page)
    await change()
    await page.reload()
    await back.waitFor()
    assert(await holds(), String(change))
  }

  // Back leaves the editor without loading a new document.
  await page.goto(base + "deployment/shop")
  await page.getByRole("link", { name: "Edit journey instant" }).click()
  await back.waitFor()
  await stall(page)
  await text(1).fill("Last words")
  await page.goBack()
  await page.waitForURL(base + "deployment/shop")
  await page.goto(edit)
  await page.reload()
  await back.waitFor()
  assert.equal(await text(1).inputValue(), "Last words")

  // Undoing every edit leaves nothing to restore.
  await button("Discard changes").click()
  await stall(page)
  await page.reload()
  await text(2).waitFor()
  assert.equal(await text(2).inputValue(), "Orders")
  assert.equal(await back.count(), 0)
  assert.deepEqual(stepsOf("instant"), [menu, see("Orders")], "A draft is never saved by itself")
  assert.deepEqual(errors, [])
})

test("an older draft waits until it is opened or discarded", { timeout: 90000 }, async (t) => {
  const { page, errors, edit, button, text, back, shot } = await app(t, "older", 320)
  const older = page.getByText(/saved again after you started a draft/)
  await page.goto(edit)
  await text(2).fill("My draft")
  await saveJourneyElsewhere("older", journey(menu, see("Their version")))
  await page.reload()
  await older.waitFor()
  assert.equal(await text(2).inputValue(), "Their version")

  // Editing the saved version must not replace the draft that is on offer.
  await text(2).fill("Newer edit")
  await page.reload()
  await back.waitFor()
  await older.waitFor()
  assert.equal(await text(2).inputValue(), "Newer edit")
  await page.evaluate(axe.source)
  await accessible(page)
  await fits(page)
  await page.setViewportSize({ width: 320, height: 825 })
  await shot("draft-older")

  await button("Open your draft").press("Enter")
  assert.equal(await text(2).inputValue(), "My draft")
  assert.equal(await page.evaluate(() => document.activeElement?.getAttribute("name")), "goal")
  await page.getByText("Another unsaved draft is set aside.").waitFor()
  await page.reload()
  await back.waitFor()
  await button("Open your draft").click()
  assert.equal(await text(2).inputValue(), "Newer edit")

  await button("Discard it").press("Enter")
  assert.equal(await focused(page), "Bring it back")
  await button("Bring it back").press("Enter")
  assert.equal(await text(2).inputValue(), "My draft")
  await button("Discard it").click()
  await page.reload()
  await back.waitFor()
  assert.equal(await text(2).inputValue(), "My draft")
  assert.equal(await button("Open your draft").count(), 0, "A discarded draft doesn't return")
  assert.deepEqual(stepsOf("older"), [menu, see("Their version")])
  assert.deepEqual(errors, [])
})

test("a save conflict is resolved in place and never overwrites silently", { timeout: 90000 }, async (t) => {
  const { page, errors, base, edit, button, step, text, back, shot } = await app(t, "conflict", 320)
  await page.goto(edit)
  await text(2).fill("My check")
  await button("Preview journey").press("Enter")

  // A server error leaves the edit, the review and the keyboard where they were.
  await page.route("**/api/save", (route) => route.fulfill({ status: 500, json: { error: "The disk is full." } }), { times: 1 })
  await button("Update test").press("Enter")
  await page.getByRole("alert").getByText("The disk is full.").waitFor()
  assert.equal(await focused(page), "Update test")

  await saveJourneyElsewhere("conflict", journey(menu, see("Their check")))
  await button("Update test").press("Enter")
  await page.getByRole("alert").getByText(/Nothing was replaced and your steps are still here/).waitFor()
  assert.equal(await focused(page), "Preview journey")
  assert.deepEqual(stepsOf("conflict"), [menu, see("Their check")])
  assert.equal(await text(2).inputValue(), "My check")
  const keep = button("Keep my steps and compare")
  await keep.waitFor()
  await page.evaluate(axe.source)
  await accessible(page)
  await fits(page)
  await page.setViewportSize({ width: 320, height: 825 })
  await shot("draft-conflict")

  // Without a choice, the older edit still can't be saved.
  await button("Preview journey").click()
  await page.getByRole("alert").getByText(/Nothing was replaced/).waitFor()
  await button("Use the saved version").click()
  assert.equal(await text(2).inputValue(), "Their check")
  await button("Bring it back").click()
  assert.equal(await text(2).inputValue(), "My check")

  // The next conflict is found by the regular refresh, before any save.
  await saveJourneyElsewhere("conflict", journey(menu, see("Their next check")))
  await page.evaluate(() => dispatchEvent(new Event("focus")))
  await keep.press("Enter")
  assert.equal(await focused(page), "Preview journey")
  await page.reload()
  await back.waitFor()
  await button("Preview journey").click()
  const review = page.locator(".journey-review")
  await review.getByText("Was: The text “Their next check” is shown").waitFor()
  await review.getByText("This changes what the test expects.").waitFor()
  assert.deepEqual(stepsOf("conflict"), [menu, see("Their next check")])
  await button("Update test").click()
  await page.waitForURL(base + "deployment/shop")
  assert.deepEqual(stepsOf("conflict"), [menu, see("My check")])

  await page.goto(edit)
  await step(2).waitFor()
  assert.equal(await back.count(), 0, "A saved draft is finished")
  assert.deepEqual(errors, [])
})

test("a browser that can't store drafts says so and asks before a reload", { timeout: 60000 }, async (t) => {
  const { page, errors, base, edit, button, text, back } = await app(t, "full")
  await page.addInitScript(() => {
    Storage.prototype.setItem = () => {
      throw new DOMException("Full", "QuotaExceededError")
    }
  })
  await page.goto(edit)
  const warning = page.getByText(/can't store your draft/)
  await text(2).waitFor()
  assert.equal(await warning.count(), 0, "Nothing is at risk before an edit")
  await text(2).click()
  await text(2).fill("Kept in memory")
  await warning.waitFor()
  await page.getByRole("link", { name: "Back to app" }).click()
  await page.waitForURL(base + "deployment/shop")
  await page.getByRole("link", { name: "Edit journey full" }).click()
  await back.waitFor()
  assert.equal(await text(2).inputValue(), "Kept in memory")

  // The page is blocked until the question is answered.
  const asked = new Promise<string>((done) =>
    page.once("dialog", async (dialog) => {
      await dialog.dismiss()
      done(dialog.type())
    }),
  )
  await text(2).click()
  await page.evaluate(() => void location.reload())
  assert.equal(await asked, "beforeunload")
  assert.equal(await text(2).inputValue(), "Kept in memory")
  await button("Discard changes").click()
  await warning.waitFor({ state: "detached" })
  assert.deepEqual(errors, [])
})
