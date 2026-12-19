import "./support.ts"
import { test } from "node:test"
import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { join } from "node:path"
import { beginBatch } from "../src/batch.ts"
import { launch } from "../src/browser.ts"
import { caseHistory } from "../src/case-history.ts"
import { editCollection, getCollection, memberships, storeTest } from "../src/collections.ts"
import { changeSummary } from "../src/insights.ts"
import { configDir, getRun, init, loadCase, root, saveConfig, write } from "../src/local.ts"
import { configSchema, type SavedCase } from "../src/model.ts"
import { frozen, plan } from "../src/plan.ts"
import { history, start } from "../src/run.ts"
import { serve } from "../src/server.ts"
import { testOutcomes } from "../src/overview.ts"

init()
const file = join(configDir, "snapshot.json")
saveConfig(
  configSchema.parse({
    environments: {
      local: {
        sources: {
          marks: { title: "Snapshot", kind: "file", format: "json", file },
        },
      },
    },
  }),
)
const snapshot = (n: number) => write(file, { count: n, available: true })

function cli(code: number, ...args: string[]) {
  const child = spawnSync(process.execPath, ["src/cli.ts", ...args, "--json"], {
    cwd: root,
    encoding: "utf8",
    timeout: 15000,
  })
  assert.equal(child.status, code, child.stderr + child.stdout.slice(0, 200))
  return JSON.parse(child.stdout)
}

async function setup(id: string) {
  editCollection({ op: "create", title: id })
  const save = async (label: string, path: string, value: boolean | number) => {
    const p = await plan({
      target: "local",
      goal: "Check the published snapshot.",
      usePi: false,
      probes: [
        {
          id: "marker",
          title: "Verify marker",
          read: { source: "marks", op: "equals", path, value },
        },
      ],
    })
    return storeTest([id + "-" + label, frozen(p), p.revision], [id])
  }
  const exact = await save("exact", "/count", 3)
  const ready = await save("ready", "/available", true)
  snapshot(2)
  const b = await (await beginBatch({ id })).done
  assert.deepEqual(
    b.items.map((t) => t.verdict),
    ["fail", "pass"],
  )
  assert.equal(b.usage?.calls, 0)
  return { exact, ready, before: b.items[0]!.run!, other: b.items[1]!.run!, save }
}

test("recheck isolates a shared test by collection and exact plan and compares the last finished attempt", async () => {
  const id = "spring",
    elsewhere = "autumn"
  const { exact, ready, before, other } = await setup(id)
  editCollection({ op: "create", title: elsewhere, tests: [exact.name] })
  assert.deepEqual(cli(2, "collection", "run", elsewhere, "--recheck").summary, {
    passed: 0,
    attention: 0,
    untested: 1,
  })
  assert.equal(getCollection(elsewhere).batch, undefined)
  snapshot(3)
  const otherBatch = await (await beginBatch({ id: elsewhere })).done
  const foreign = otherBatch.items[0]!.run!
  assert.equal(otherBatch.items[0]!.verdict, "pass")
  assert.deepEqual(memberships({ run: foreign }), [elsewhere])
  assert.equal(getRun(foreign).baseline, undefined)
  const p = await plan(exact.request)
  const stop = start(p, { collections: [id] })
  stop.stop()
  assert.equal((await stop.done).verdict, "cancelled")
  const status = cli(0, "collection", "status", id)
  assert.equal(status.format, "qa.collection.status/v1")
  assert.deepEqual(status.summary, { passed: 1, attention: 1, untested: 0 })
  assert.equal(status.tests[0].latest.id, before)
  assert.equal(status.tests[1].latest.id, other)
  assert.equal(status.tests[1].previous, undefined)
  const choose = (test: SavedCase, previous?: string) =>
    beginBatch({ id, recheck: true, tests: [{ name: test.name, updated: test.updated, previous }] })
  await assert.rejects(choose(exact, foreign), /previous result changed/)
  await assert.rejects(choose(exact), /previous result changed/)
  await assert.rejects(choose(ready, other), /previous result changed/)
  await assert.rejects(choose({ ...exact, updated: "old" }, before), /selected test changed/)
  const beforeCount = history().length
  const batch = cli(0, "collection", "run", id, "--recheck")
  assert.equal(batch.recheck, true)
  assert.equal(batch.items.length, 1)
  assert.deepEqual(batch.items[0].before, { run: before, verdict: "fail" })
  const now = getRun(batch.items[0].run)
  assert.equal(now.verdict, "pass")
  assert.equal(now.previous, before)
  assert.equal(now.baseline, before)
  assert.deepEqual(memberships({ run: now.id }), [id])
  assert.equal(changeSummary(now)?.recheck?.items[0]?.change, "nowPassing")
  const done = cli(0, "collection", "show", id).status
  assert.deepEqual(done.summary, { passed: 2, attention: 0, untested: 0 })
  assert.equal(done.tests[0].previous.id, before)
  assert.equal(done.tests[1].latest.id, other)
  const noWork = cli(0, "collection", "run", id, "--recheck")
  assert.equal(noWork.items.length, 0)
  assert.equal(getCollection(id).batch?.id, batch.id)
  assert.equal(history().length, beforeCount + 1)
  await assert.rejects(choose(exact, before), /changed/)
  const invalid = spawnSync(process.execPath, ["src/cli.ts", "smoke", "control", "--recheck"], {
    cwd: root,
    timeout: 8000,
  })
  assert.equal(invalid.status, 2)
  assert.equal(history().length, beforeCount + 1)
})

test("a stale environment or changed prepared input cannot claim a prior result", async () => {
  const id = "autumn-report"
  const { exact, before } = await setup(id)
  const group = getCollection(id)
  const index = (saved: SavedCase) => caseHistory(history(), [saved])
  assert.equal(index(exact).status(group).tests[0]?.latest?.id, before)
  for (const edited of [
    { ...exact, revision: "different" },
    { ...exact, prepared: { "private.py": "PrivateCanary" } },
  ]) {
    const summary = index(edited)
    assert.equal(summary.status(group).tests[0]?.latest, undefined)
    assert.equal(summary.cases[0]?.latest, undefined)
    assert(!JSON.stringify(summary.cases).includes("PrivateCanary"))
  }
  const edited = loadCase(exact.name)
  storeTest([edited.name, edited.request, "changed"], [id])
  assert.deepEqual(caseHistory(history()).status(group).summary, { passed: 1, attention: 0, untested: 1 })
  await assert.rejects(beginBatch({ id, recheck: true }), /No completed tests/)
})

test("phone UI rechecks only the open test, keeps untested work separate and links both results", async (t) => {
  const id = "winter"
  const { exact, before, save } = await setup(id)
  await save("untested", "/count", 7)
  const ui = await serve(0)
  t.after(() => ui.close())
  const browser = await launch()
  t.after(() => browser.close())
  const page = await browser.newPage({ viewport: { width: 320, height: 820 } })
  page.setDefaultTimeout(7500)
  const errors: string[] = []
  page.on("pageerror", (e) => errors.push(e.message))
  await page.goto(ui.url + "/#collections/" + id)
  await page.getByText("1 failed · 1 passed · 1 untested").waitFor()
  const recheck = page.getByRole("button", { name: "Recheck 1 test", exact: true })
  await recheck.click()
  const dialog = page.getByRole("dialog")
  await dialog.waitFor()
  assert.equal(await dialog.getByRole("checkbox").count(), 1)
  assert(await dialog.getByRole("checkbox", { name: new RegExp(exact.name) }).isChecked())
  assert.match(await dialog.innerText(), /Failed · No model calls/)
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth), 0)
  snapshot(3)
  const beforeCount = history().length
  await dialog.getByRole("button", { name: "Start 1 test" }).click()
  await page.getByText("Latest recheck", { exact: true }).waitFor()
  await page.getByText("2 passed · 1 untested").waitFor()
  assert.equal(await recheck.count(), 0)
  const panel = page.locator(".batch-progress")
  assert.match(await panel.innerText(), /No model calls/)
  assert.equal(await panel.locator("a").first().getAttribute("href"), "#runs/" + before)
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth), 0)
  assert.equal(history().length, beforeCount + 1)
  const now = getCollection(id).batch!.items[0]!.run!
  assert.equal(await panel.locator("a").last().getAttribute("href"), "#runs/" + now)
  await panel.locator("a").last().click()
  await page.locator(".comparison").waitFor()
  assert.deepEqual(errors, [])
})

test("two named copies of a saved test keep separate attempts even in a single batch", async () => {
  const id = "copies"
  const { exact, before } = await setup(id)
  const copy = storeTest(["second-copy", exact.request, exact.revision], [id])
  const status = () => caseHistory(history()).status(getCollection(id))
  assert.equal(status().tests.find((t) => t.name === copy.name)?.latest, undefined)
  const failedCopy = (await (await beginBatch({ id, tests: [copy] })).done).items[0]!.run!
  assert.equal(getRun(failedCopy).saved, copy.name)
  assert.equal(getRun(failedCopy).baseline, undefined)
  assert.equal(status().summary.attention, 2)
  snapshot(3)
  const batch = await (await beginBatch({ id, recheck: true })).done
  assert.deepEqual(
    batch.items.map((x) => [x.before?.run, x.verdict]),
    [
      [before, "pass"],
      [failedCopy, "pass"],
    ],
  )
  assert.equal(batch.error, undefined)
  assert.equal(status().summary.passed, 3)
})

test("summaries distinguish requirements needing review from incidental quality findings", () => {
  assert.equal(
    testOutcomes([{ verdict: "fail" }, { verdict: "review", behavior: "pass" }]),
    "1 failed · 1 passed with quality findings",
  )
  assert.equal(
    testOutcomes([{ verdict: "review" }, { verdict: "inconclusive" }, { verdict: "pass" }]),
    "1 needs review · 1 inconclusive · 1 passed",
  )
  assert.equal(
    testOutcomes([{ verdict: "review" }, { verdict: "review", behavior: "review" }]),
    "2 need review",
  )
  assert.equal(testOutcomes([{ verdict: "running" }, { verdict: "fail" }]), undefined)
  assert.equal(testOutcomes([]), undefined)
})
