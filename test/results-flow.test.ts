import { sites } from "./suite-fixture.ts"
import assert from "node:assert/strict"
import { test } from "node:test"
import axe from "axe-core"
import { launch } from "../src/browser.ts"
import { editCollection, organize } from "../src/collections.ts"
import { loadCase } from "../src/local.ts"
import { serve } from "../src/server.ts"
import { start } from "../src/run.ts"
import { plan } from "../src/plan.ts"
import { execute } from "../src/verify/jobs.ts"
import { latestRecords } from "../src/verify/records.ts"
import { accessible } from "./web-checks.ts"

test("a tester follows a failure from the list to its proof, back to its report and repeats it", { timeout: 60000 }, async (t) => {
  const { state, calls } = await sites(t, "shop", "api")
  state.api!.healthy = false
  const { result } = await execute({ input: {
    format: "qa.verify/v1", title: "Release 7", deployments: ["shop", "api"].map((environment) => ({ environment })),
  } })
  const run = result.items[1]!.rows[0]!.run!
  editCollection({ op: "create", id: "health", title: "Health checks", description: "" })
  organize({ run }, ["health"])
  // One check of the same site on its own, after the fix.
  state.api!.healthy = true
  const alone = await start(await plan(loadCase("api-health").request)).done
  assert.equal(alone.verdict, "pass")
  for (let i = 0; i < 4; i++) await start(await plan(loadCase("shop-health").request)).done

  const ui = await serve(0)
  t.after(() => ui.close())
  const browser = await launch()
  t.after(() => browser.close())
  const page = await browser.newPage({ viewport: { width: 390, height: 844 } })
  page.setDefaultTimeout(10000)
  const errors: string[] = []
  page.on("pageerror", (e) => errors.push(e.message))
  await page.goto(ui.url + "/#runs")
  await page.evaluate(axe.source)
  const results = page.getByRole("region", { name: "Results" })
  const rows = results.locator(".result-link")
  await rows.first().waitFor()
  assert.deepEqual(await rows.evaluateAll((a) => a.slice(4).map((x) => x.getAttribute("href"))), ["#runs/" + alone.id, "#runs/report/" + result.id])
  // The later single pass is a row of its own. The report stays failed.
  assert.match(await rows.nth(4).innerText(), /Passed[\s\S]*Single run · api/)
  assert.match(await rows.nth(5).innerText(), /Failed when recorded[\s\S]*Suite report · shop, api[\s\S]*did not pass/)

  // A collection finds the report through the one run it holds.
  await results.getByRole("button", { name: "2 runs in Release 7" }).waitFor()
  await results.getByLabel("Search results").fill("release 7")
  await results.getByLabel("Type or collection").selectOption({ label: "Health checks" })
  await results.locator(".result-runs a").click()
  await page.waitForURL(ui.url + "/#runs/" + run)
  await page.locator(".result-parent").getByRole("link", { name: "Release 7" }).click()
  await page.waitForURL(ui.url + "/#runs/report/" + result.id + "/environment-api")
  await page.getByRole("heading", { name: "Release 7" }).waitFor()
  await page.getByRole("link", { name: "All results" }).click()
  await rows.first().waitFor()
  assert.equal(await rows.count(), 1)
  await results.getByRole("button", { name: "Clear filters" }).click()

  // Run again previews the exact selection. Nothing is sent before consent.
  const sent = calls.length
  const reports = latestRecords().length
  await results.getByRole("link", { name: "Run again · Release 7" }).click()
  const dialog = page.getByRole("dialog", { name: "Repeat verification" })
  await dialog.getByText("api-health").waitFor()
  await accessible(page)
  assert.equal(page.url(), ui.url + "/#runs/report/" + result.id)
  assert.deepEqual([calls.length, latestRecords().length], [sent, reports])
  await dialog.getByRole("button", { name: "Cancel" }).click()
  await page.reload()
  await page.getByRole("button", { name: "Repeat verification" }).waitFor()
  assert.equal(await dialog.count(), 0)
  await page.getByRole("button", { name: "Repeat verification" }).click()
  await dialog.getByRole("button", { name: "Run again" }).click()
  await page.getByText("2 of 2 targets passed").waitFor({ timeout: 20000 })
  await page.getByRole("link", { name: "All results" }).click()
  await results.getByText("Passed in a newer report").waitFor()

  // A single run repeats through the same preview as before.
  await results.getByRole("button", { name: /^Run again/ }).first().click()
  await page.getByRole("dialog").getByText("Repeat the same checks against the current site.").waitFor()
  await page.keyboard.press("Escape")

  // Removing a report leaves its runs in the list on their own.
  await results.locator('a[href="#runs/report/' + result.id + '"]').click()
  await page.getByRole("button", { name: "Remove report" }).click()
  await page.getByRole("dialog").getByRole("button", { name: "Remove report" }).click()
  await results.locator('.result-link[href="#runs/' + run + '"]').waitFor()
  assert.equal(await results.locator('a[href="#runs/report/' + result.id + '"]').count(), 0)
  assert.deepEqual(errors, [])
})
