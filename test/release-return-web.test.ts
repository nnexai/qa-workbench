import { release, saveCheck, sites, suite } from "./suite-fixture.ts"
import { accessible, fits } from "./web-checks.ts"
import assert from "node:assert/strict"
import { test, type TestContext } from "node:test"
import axe from "axe-core"
import { launch } from "../src/browser.ts"
import { removeCase } from "../src/local.ts"
import { serve } from "../src/server.ts"
import { execute, open } from "../src/verify/jobs.ts"
import { latestRecords } from "../src/verify/records.ts"

const old = { ...release, expected: "rc-1" }
async function phone(t: TestContext) {
  const ui = await serve(0)
  t.after(() => ui.close())
  const browser = await launch()
  t.after(() => browser.close())
  const page = await browser.newPage({ viewport: { width: 390, height: 844 } })
  page.setDefaultTimeout(9000)
  const errors: string[] = []
  page.on("pageerror", (e) => errors.push(e.message))
  return {
    page, errors,
    visit: (hash: string) => page.goto(ui.url + "/" + hash),
    button: (name: string) => page.getByRole("button", { name, exact: true }),
    other: page.getByRole("link", { name: "Test a different release" }),
    dialog: page.getByRole("dialog", { name: "Review selection" }),
    id: page.getByLabel("Expected release ID"),
    async layout() {
      await page.evaluate(axe.source)
      await accessible(page)
      await fits(page)
      await page.setViewportSize({ width: 390, height: 844 })
    },
    async finished(previous: string) {
      await page.waitForURL((url) => url.hash.startsWith("#runs/report/") && !url.hash.includes(previous))
      await page.getByRole("button", { name: "Run again" }).waitFor()
      const id = new URL(page.url()).hash.split("/")[2]!
      return (await open(id)).verified!.result
    },
  }
}

test("Run again stays on rc-1, and a phone tester reaches rc-2 with the same tests", { timeout: 60000 }, async (t) => {
  const { calls, state } = await sites(t, "shop")
  state.shop!.build = "rc-1"
  const first = (await execute({ input: { format: "qa.verify/v1", environment: "shop", release: old, waitSeconds: 1 } })).result
  assert.equal(first.verdict, "pass")
  state.shop!.build = "rc-2"
  calls.length = 0
  const { page, errors, visit, button, other, dialog, id, layout, finished } = await phone(t)

  await visit("#runs/report/" + first.id)
  await button("Run again").click()
  await dialog.getByText("Run again only tests rc-1.").waitFor()
  await dialog.getByText(/If the site now runs another release, no test starts/).waitFor()
  // The rollout wait comes along while the exact repeat can still be planned.
  assert.match((await other.last().getAttribute("href"))!, /&wait=1$/)
  await layout()
  assert.deepEqual(calls, [])
  await dialog.getByRole("button", { name: "Start run" }).click()
  const exact = await finished(first.id)
  assert.equal(exact.items[0]!.release!.plan.expected, "rc-1")
  assert.equal(exact.items[0]!.release!.before.status, "mismatch")
  assert.deepEqual(exact.items[0]!.rows.map((r) => r.id), ["shop-health"])
  assert(calls.length && calls.every((c) => c === "shop /build"), calls.join())
  // After a mismatch the way forward is the one primary action.
  assert.deepEqual(await page.locator("main .btn.primary").allInnerTexts(), ["Test a different release"])
  await layout()

  // The original covered every test. One saved later blocks the exact repeat
  // and must not join the next check, but the way forward stays in reach.
  calls.length = 0
  await saveCheck("shop", "shop-later")
  await button("Run again").click()
  await dialog.getByText(/saved journeys changed/).waitFor()
  assert(await dialog.getByRole("button", { name: "Start run" }).isDisabled())
  await layout()
  await dialog.getByRole("link", { name: "Test a different release" }).click()
  await page.waitForURL(/#runs\/deployment\/shop\/shop-health\?/)
  await page.getByText("1 of 2 selected").waitFor()
  await page.waitForFunction(() => document.activeElement?.id === "next-release")
  assert.equal(await dialog.count(), 0)
  assert.equal(await id.inputValue(), "")
  await page.getByText("The earlier report expected rc-1. Enter the release to test now.").waitFor()
  assert.equal(await id.evaluate((e) => document.getElementById(e.getAttribute("aria-describedby")!)?.textContent?.includes("rc-1")), true)
  assert(await page.getByLabel("Check the release ID").isChecked())
  assert.equal(await page.getByLabel("Release endpoint").inputValue(), "build")
  assert.equal(await page.getByLabel("JSON pointer").inputValue(), "/version")
  assert.equal(await page.getByLabel("Wait for rollout").inputValue(), "0")
  assert(!(await page.getByRole("checkbox", { name: "shop-later" }).isChecked()))
  await page.getByText("Enter the release ID", { exact: true }).waitFor()
  assert(await button("Run checks").isDisabled())
  // The field and its hint stay clear of the fixed bar on a phone.
  const clear = () => page.evaluate(() => {
    const bar = document.querySelector(".deploy-run")!.getBoundingClientRect()
    return ["next-release", "previous-release"].every((id) => {
      const { top, bottom } = document.getElementById(id)!.getBoundingClientRect()
      return top >= 0 && bottom <= bar.top
    })
  })
  assert(await clear())
  await layout()
  // Refreshing keeps the tests of the report too.
  await button("Refresh selection").click()
  await page.getByText("1 of 2 selected").waitFor()
  assert(await button("Run checks").isDisabled())
  assert.deepEqual(calls, [])
  assert.equal(latestRecords().length, 2)

  await id.fill("rc-2")
  await page.getByText("1 of 1 ready").waitFor()
  assert.deepEqual(calls, [])
  await button("Run checks").click()
  const next = await finished(exact.id)
  assert.equal(next.verdict, "pass")
  assert.equal(next.items[0]!.release!.plan.expected, "rc-2")
  assert.deepEqual(next.items[0]!.rows.map((r) => r.id), ["shop-health"])
  assert.deepEqual(calls, ["shop /build", "shop /health", "shop /build"])
  assert.equal((await open(first.id)).verified!.result.items[0]!.release!.plan.expected, "rc-1")

  // A removed test never falls back to the whole site.
  removeCase("shop-health")
  await visit("#runs/report/" + first.id)
  await other.click()
  await page.getByText(/Some requested tests are no longer available/).waitFor()
  await page.getByText("0 of 1 selected").waitFor()
  await id.fill("rc-2")
  assert(await button("Run checks").isDisabled())
  assert.equal(calls.length, 3)
  assert.deepEqual(errors, [])
})

test("a suite keeps every release ID and a plain report shows no release advice", { timeout: 60000 }, async (t) => {
  const { calls } = await sites(t, "store", "api")
  const many = (await execute({ input: suite({ environment: "store", release }, { environment: "api", release }) })).result
  const plain = (await execute({ input: { format: "qa.verify/v1", environment: "store" } })).result
  const window = (await execute({ input: { ...suite({ environment: "store", release }), releaseWindow: true } })).result
  calls.length = 0
  const { errors, visit, button, other, dialog, layout } = await phone(t)
  for (const { id } of [many, window]) {
    await visit("#runs/report/" + id)
    await button("Run again").click()
    await dialog.getByText("Run again keeps every release ID.").waitFor()
    assert.equal(await dialog.getByRole("link", { name: "new release suite" }).getAttribute("href"), "#runs/suite")
    assert.equal(await other.count(), 0)
    await layout()
    await dialog.getByRole("button", { name: "Cancel" }).click()
  }
  await visit("#runs/report/" + plain.id)
  await button("Run again").click()
  await dialog.getByText("1 of 1 saved tests ready").waitFor()
  assert.equal(await other.count(), 0)
  assert.equal(await dialog.getByText(/release/i).count(), 0)
  assert.deepEqual(calls, [])
  assert.deepEqual(errors, [])
})
