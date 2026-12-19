import "./support.ts"
import { test } from "node:test"
import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { launch } from "../src/browser.ts"
import { byRequirement } from "../src/requirements.ts"
import { init, getRun, root } from "../src/local.ts"
import type { Listing } from "../src/model.ts"
import { editCollection, memberships, storeTest } from "../src/collections.ts"
import { plan } from "../src/plan.ts"
import { start, history } from "../src/run.ts"
import { serve } from "../src/server.ts"

init()
function cli(...args: string[]) {
  const r = spawnSync(process.execPath, ["src/cli.ts", ...args, "--json"], {
    cwd: root,
    timeout: 20000,
    encoding: "utf8",
  })
  assert.equal(r.status, 0, r.stdout.slice(0, 320) + r.stderr.slice(0, 160))
  return JSON.parse(r.stdout)
}
test("group full requirements and link only the latest finished evidence at each site", () => {
  const listing = (id: string, target: string, goal = "Same story\n- One"): Listing => ({
    id,
    started: id,
    ended: id,
    target,
    goal,
    verdict: "pass",
    widths: [320],
    effect: "inspect",
    coverage: { required: 1, reached: 1, missing: [] },
    counts: { pass: 1, review: 0, fail: 0, inconclusive: 0 },
  })
  const results: Listing[] = [
    listing("1", "a"),
    { ...listing("2", "a"), verdict: "fail" },
    listing("4", "b", "Same story\r\n- One"),
    listing("3", "a", "Same story\n- Two"),
    { ...listing("6", "a"), verdict: "running", ended: undefined },
    { ...listing("5", "b"), verdict: "cancelled" },
  ]
  const grouped = byRequirement(results)
  assert.deepEqual(
    grouped.map((g) => g.latest.map((s) => [s.id, s.runs, s.verdict])),
    [
      [
        ["4", 1, "pass"],
        ["2", 2, "fail"],
      ],
      [["3", 1, "pass"]],
    ],
  )
  assert.deepEqual(grouped[0]!.latest[1]!.earlier, ["1"])
  assert.deepEqual(grouped[0]!.latest[1]!.otherResults, { pass: "1" })
  const narrow = byRequirement([
    ...results,
    { ...listing("7", "a"), verdict: "fail", widths: [320, 1280] },
    { ...listing("8", "a"), verdict: "inconclusive" },
    listing("9", "a"),
    { ...listing("a", "a"), verdict: "cancelled", widths: [720] },
    { ...listing("b", "a"), verdict: "running", widths: [444] },
  ])[0]!.latest
  assert.deepEqual(narrow[0]!.otherResults, { fail: "7", inconclusive: "8" })
  assert.deepEqual(narrow[0]!.earlierWidths, { id: "7", widths: [1280] })
  assert.deepEqual(narrow[1]!.otherResults, {})
  assert.equal(narrow[1]!.earlierWidths, undefined)
  assert.equal(results[0]!.id, "1")
})

test("reuse the description and its collection from a run or saved test, with fresh destination settings", async (t) => {
  const goal = 'heading "New entry" and button "Save"'
  const group = editCollection({ op: "create", title: "Publish a draft" })!
  assert("id" in group)
  const source = await plan({ target: "sample", goal, checks: ["render"], widths: [390], screenshots: false })
  const first = await start(source, { collections: [group.id] }).done
  const destination = cli("run", "control", "--from-run", first.id, "--no-agent", "--widths", "320")
  assert.equal(destination.plan.goal, goal)
  assert.equal(destination.plan.request.assertions.length, 2)
  assert.deepEqual(destination.plan.widths, [320])
  assert.equal(destination.previous, undefined)
  assert.deepEqual(memberships({ run: destination.id }), [group.id])
  const info = cli("collection", "show", group.id)
  assert.equal(info.requirements.length, 1)
  assert.deepEqual(
    info.requirements[0].latest.map((r: Listing) => r.id),
    [destination.id, first.id],
  )
  storeTest(
    [
      "old-plan",
      {
        target: "sample",
        goal,
        fixture: "prior",
        account: "signed-in",
        widths: [431],
        readPaths: ["/query/"],
        usePi: true,
        agentPlan: {
          strategy: "Old route",
          steps: ["Old step"],
          checkpoints: [{ id: "old", title: "Old heading", expected: "Displayed" }],
        },
      },
      "old",
      { "prepared.txt": "old copy" },
      true,
    ],
    [group.id],
  )
  const ui = await serve(0)
  t.after(() => ui.close())
  const b = await launch()
  t.after(() => b.close())
  const page = await b.newPage({ viewport: { width: 320, height: 780 } })
  page.setDefaultTimeout(7500)
  const modal = page.getByRole("dialog")
  const button = (name: string) => page.getByRole("button", { name, exact: true })
  const inspect = async () => {
    assert.equal(await modal.getByLabel("URL or environment").inputValue(), "")
    assert.equal(await modal.getByLabel("What should we test?").inputValue(), goal)
    assert.match(await modal.innerText(), /Publish a draft/)
    await modal.getByLabel("URL or environment").fill("control")
    await button("JSON").click()
    const req = JSON.parse(await modal.getByLabel("Structured request").inputValue())
    assert.deepEqual(req, { target: "control", goal, screenshots: true, usePi: false })
    await page.keyboard.press("Escape")
    await modal.waitFor({ state: "hidden" })
  }
  await page.goto(ui.url + "/#saved")
  await button("Reuse requirement").click()
  await inspect()
  await page.goto(ui.url + "/#collections/" + group.id)
  await page.locator(".brief-results").waitFor()
  assert.equal(await page.locator(".brief-results .run-entry").count(), 2)
  await button("All runs").click()
  assert.equal(await page.locator(".brief-results").count(), 0)
  await button("By requirement").click()
  await button("Reuse requirement").click()
  await inspect()
  await page.goto(ui.url + "/#runs/" + first.id)
  await page.getByLabel("Run options").click()
  await page.getByRole("dialog", { name: "Run actions" }).waitFor()
  await button("Reuse requirement").click()
  await inspect()
  assert.equal(history().length, 2)
  assert.deepEqual(getRun(first.id).plan.widths, [390])
  const base =
    "Check the draft publish action. When the editor is ready, make sure that everything is visible.\n\nAcceptance criteria\n- Show a Publish action."
  const make = async (goal: string) =>
    start(await plan({ target: "sample", goal, checks: ["render"], widths: [320], screenshots: false }), {
      collections: [group.id],
    }).done
  const older = await make(base)
  await make(base)
  await make(base + "\n- Only enable Publish when a title is present.")
  await page.goto(ui.url + "/#collections/" + group.id)
  await page.reload()
  const section = page.locator(".brief-results").filter({ hasText: "1 acceptance criterion" })
  const historyList = section.locator(".earlier-results")
  await historyList.locator("summary").waitFor()
  assert.match(await historyList.locator("summary").innerText(), /1 earlier run/)
  assert.match(await page.locator(".brief-hint").first().innerText(), /Only enable Publish/)
  const earlier = historyList.locator("a")
  assert.equal(await earlier.isVisible(), false)
  await historyList.locator("summary").click()
  assert(await earlier.isVisible())
  assert.equal(await earlier.getAttribute("href"), "#runs/" + older.id)
  await earlier.click()
  await page.waitForURL("**/#runs/" + older.id)
  const wide = await start(
    await plan({
      target: "sample",
      goal: base,
      checks: ["validation"],
      widths: [320, 1280],
      screenshots: false,
    }),
    { collections: [group.id] },
  ).done
  assert.equal(wide.verdict, "fail")
  const latest = await make(base)
  assert.equal(latest.verdict, "pass")
  const again = cli("collection", "show", group.id).requirements.find(
    (g: { goal: string }) => g.goal === base,
  ).latest[0]
  assert.equal(again.id, latest.id)
  assert.deepEqual(again.earlierWidths, { id: wide.id, widths: [1280] })
  assert.deepEqual(again.otherResults, { fail: wide.id })
  await page.goto(ui.url + "/#collections/" + group.id)
  await page.reload()
  const failure = section.getByRole("link", { name: /Earlier failure/ })
  await failure.waitFor()
  assert.equal(await failure.getAttribute("href"), "#runs/" + wide.id)
  const widths = section.getByRole("link", { name: /1280 px only in earlier runs/ })
  assert.equal(await widths.getAttribute("href"), "#runs/" + wide.id)
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth), 0)
  assert.equal(await historyList.locator("a").first().isVisible(), false)
  await widths.click()
  await page.waitForURL("**/#runs/" + wide.id)
})
