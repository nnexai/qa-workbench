import "./support.ts"
import { test } from "node:test"
import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { existsSync, rmSync } from "node:fs"
import { join } from "node:path"
import { setTimeout as delay } from "node:timers/promises"
import { beginBatch, previewBatch } from "../src/batch.ts"
import { launch } from "../src/browser.ts"
import { caseHistory } from "../src/case-history.ts"
import { editCollection, getCollection, memberships, storeTest } from "../src/collections.ts"
import { changeSummary } from "../src/insights.ts"
import { collectionCommand } from "../src/library-cli.ts"
import {
  caseDir,
  config,
  configDir,
  dataDir,
  getRun,
  init,
  loadCase,
  root,
  runPath,
  saveConfig,
  write,
} from "../src/local.ts"
import { editMarker } from "../src/marker.ts"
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

test("a successful recheck still reports untested and missing cases, just like an empty recheck", async () => {
  const id = "mixed"
  const { before, exact, save } = await setup(id)
  await save("untested", "/count", 7)
  snapshot(3)
  const first = cli(2, "collection", "run", id, "--recheck")
  assert.deepEqual(first.summary, { passed: 2, attention: 0, untested: 1 })
  assert.equal(first.items[0].before.run, before)
  assert.equal(first.items[0].verdict, "pass")
  snapshot(2)
  const again = (await (await beginBatch({ id, tests: [exact] })).done).items[0]!.run!
  const missing = await save("missing", "/count", 11)
  rmSync(join(caseDir, missing.name + ".json"))
  snapshot(3)
  const batch = cli(2, "collection", "run", id, "--recheck")
  assert.deepEqual(batch.items.map((t: { verdict: string }) => t.verdict), ["pass"])
  assert.equal(batch.items[0].before.run, again)
  assert.deepEqual(batch.summary, { passed: 2, attention: 0, untested: 1, unavailable: 1 })
  const empty = cli(2, "collection", "run", id, "--recheck")
  assert.deepEqual(empty.summary, batch.summary)
  assert.deepEqual(empty.items, [])
  assert.equal(getCollection(id).batch?.id, batch.id)
})

test("remaining runs a new check and an exact recheck once, then preserves the completed batch", async () => {
  const id = "remaining"
  const { exact, ready, before, other, save } = await setup(id)
  const fresh = await save("fresh", "/available", true)
  const count = history().length
  const next = cli(0, "collection", "preview", id, "--remaining")
  assert.equal(next.remaining, true)
  assert.deepEqual(next.summary, { passed: 1, attention: 1, untested: 1 })
  assert.deepEqual(next.items, [
    { test: exact.name, before: { run: before, verdict: "fail" } },
    { test: fresh.name },
  ])
  assert.deepEqual(next.skipped, [])
  assert.equal(history().length, count)
  const request = { id, remaining: true }
  await assert.rejects(beginBatch({ ...request, tests: [ready] }), /passed/)
  await assert.rejects(beginBatch({ ...request, tests: [exact] }), /changed/)
  await assert.rejects(beginBatch({ ...request, tests: [{ ...fresh, previous: other }] }), /changed/)
  await assert.rejects(beginBatch({ ...request, recheck: true }), /either/)
  assert.match(cli(2, "collection", "run", id, "--remaining", "--recheck").error, /either/)
  snapshot(3)
  const run = cli(0, "collection", "run", id, "--remaining", "--revision", next.revision)
  assert.deepEqual(run.summary, { passed: 3, attention: 0, untested: 0 })
  assert.equal(run.remaining, true)
  assert.deepEqual(run.items.map((row: { test: string }) => row.test), [exact.name, fresh.name])
  assert.deepEqual(run.items[0].before, next.items[0].before)
  assert.equal(getRun(run.items[0].run).previous, before)
  assert.equal(changeSummary(getRun(run.items[0].run))?.recheck?.items[0]?.change, "nowPassing")
  assert.equal(getRun(run.items[1].run).baseline, undefined)
  assert.equal(run.items[1].before, undefined)
  const again = cli(0, "collection", "run", id, "--remaining")
  assert.deepEqual(again.items, [])
  assert.deepEqual(again.summary, run.summary)
  assert.equal(history().length, count + 2)
  assert.equal(getCollection(id).batch?.id, run.id)
  assert.equal(getCollection(id).batch?.remaining, true)
})

test("remaining never signs off an empty collection or a passing subset with more work", async () => {
  const id = "part"
  editCollection({ op: "create", title: id })
  const empty = cli(2, "collection", "run", id, "--remaining")
  assert.deepEqual(empty.items, [])
  assert.equal(getCollection(id).batch, undefined)
  const { exact, ready } = await setup("other-part")
  editCollection({ op: "members", id, tests: [ready.name, exact.name], runs: [] })
  const partial = cli(2, "collection", "run", id, "--remaining", "--tests", ready.name)
  assert.deepEqual(partial.summary, { passed: 1, attention: 0, untested: 1 })
  const next = cli(1, "collection", "run", id, "--remaining")
  assert.equal(next.items.length, 1)
  assert.equal(next.items[0].test, exact.name)
  assert.equal(next.items[0].verdict, "fail")
  assert.deepEqual(next.summary, { passed: 1, attention: 1, untested: 0 })
})

test("remaining requires the same target, saved plan, name and collection for a pass", async (t) => {
  const id = "changed-plans"
  const { exact, ready, save } = await setup(id)
  const original = config()
  t.after(() => saveConfig(original))
  const cfg = config()
  cfg.environments.other = cfg.environments.local!
  saveConfig(cfg)
  const changed = await plan({ ...ready.request, target: "other" })
  const first = await save("exact", "/count", 2)
  storeTest([ready.name, frozen(changed), changed.revision], undefined, undefined, ready.updated)
  const outside = "second-release"
  editCollection({ op: "create", title: outside, tests: [first.name] })
  const foreign = await (await beginBatch({ id: outside })).done
  assert.equal(foreign.items[0]?.verdict, "pass")
  await assert.rejects(beginBatch({ id, remaining: true, tests: [exact] }), /changed/)
  const run = cli(0, "collection", "run", id, "--remaining")
  assert.deepEqual(run.items.map((t: { test: string }) => t.test), [exact.name, ready.name])
  assert.deepEqual(run.items.map((t: { run: string }) => getRun(t.run).plan.target), ["local", "other"])
  for (const item of run.items) {
    assert.equal(item.before, undefined)
    assert.equal(getRun(item.run).baseline, undefined)
    assert.deepEqual(memberships({ run: item.run }), [id])
  }
  const onlyNew = await save("one-more", "/available", true)
  assert.match(cli(2, "collection", "run", id, "--remaining", "--tests", ready.name).error, /passed/)
  const add = cli(0, "collection", "run", id, "--remaining")
  assert.deepEqual(add.items.map((t: { test: string }) => t.test), [onlyNew.name])
  assert.deepEqual(add.summary, { passed: 3, attention: 0, untested: 0 })
  await save("one-more", "/count", 2)
  const updated = cli(0, "collection", "run", id, "--remaining", "--tests", onlyNew.name)
  assert.equal(updated.items.length, 1)
  assert.equal(getRun(updated.items[0].run).baseline, undefined)
})

test("remaining sends a frozen mixed selection to a background server", async (t) => {
  const id = "background"
  const { exact, before, save } = await setup(id)
  const fresh = await save("new", "/count", 3)
  snapshot(3)
  const ui = await serve(0)
  t.after(() => ui.close())
  const args = ["run", id, "--remaining", "--background", "--port", new URL(ui.url).port]
  const task = (await collectionCommand(args)) as { id: string }
  for (let i = 0; i < 100 && !getCollection(id).batch?.ended; i++) await delay(100)
  const result = getCollection(id).batch!
  assert.equal(result.id, task.id)
  assert.ok(result.ended)
  assert.deepEqual(result.items.map((item) => [item.test, item.before?.run, item.verdict]), [
    [exact.name, before, "pass"],
    [fresh.name, undefined, "pass"],
  ])
})

test("remaining runs eligible work around withdrawals, changed setup and unreadable tests without going green", async (t) => {
  const id = "blockers"
  const { exact, ready, before, save } = await setup(id)
  const original = config()
  t.after(() => saveConfig(original))
  const edited = config()
  edited.environments.local!.sources!.marks!.title = "New local source"
  saveConfig(edited)
  editMarker({ id: before, correction: { reason: "wrong-expectation" } })
  const missing = await save("missing", "/count", 5)
  rmSync(join(caseDir, missing.name + ".json"))
  const fresh = await save("new", "/count", 2)
  const next = cli(0, "collection", "preview", id, "--remaining")
  assert.deepEqual(next.items, [{ test: fresh.name }])
  assert.deepEqual(
    next.tests.map((r: { status: string }) => r.status),
    ["withdrawn", "review", "unavailable", "ready"],
  )
  assert.deepEqual(next.skipped.map((r: { name: string }) => r.name), [exact.name, ready.name, missing.name])
  assert.equal(next.tests[0].withdrawn, before)
  await assert.rejects(beginBatch({ id, remaining: true, tests: [exact] }), /withdrawn/)
  const run = cli(2, "collection", "run", id, "--remaining")
  assert.equal(run.items.length, 1)
  assert.equal(run.items[0].test, fresh.name)
  assert.deepEqual(run.skipped, next.skipped)
  assert.deepEqual(run.summary, { passed: 1, attention: 0, untested: 0, withdrawn: 1, stale: 1, unavailable: 1 })
  const empty = cli(2, "collection", "run", id, "--remaining")
  assert.deepEqual(empty.items, [])
  assert.deepEqual(empty.skipped, run.skipped)
  assert.equal(getCollection(id).batch?.id, run.id)
})

test("reading collection readiness leaves an interrupted worker and its lock untouched", async (t) => {
  const id = "preview"
  const { before } = await setup(id)
  const lock = join(dataDir, "active.json")
  const path = join(runPath(before), "run.json")
  const original = getRun(before)
  t.after(() => {
    rmSync(lock, { force: true })
    write(path, original)
  })
  write(path, { ...original, ended: undefined, verdict: "running" })
  write(lock, { id: before, pid: 2147483647 })
  cli(0, "collection", "preview", id)
  cli(0, "collection", "preview", id, "--remaining")
  assert(existsSync(lock))
  assert.equal(getRun(before).verdict, "running")
})

test("withdrawing a matching pass or failure keeps its evidence without reviving an earlier result", async () => {
  const id = "withdrawn"
  const { exact, ready, before } = await setup(id)
  snapshot(3)
  const passed = (await (await beginBatch({ id, recheck: true })).done).items[0]!.run!
  const outside = await start(await plan(ready.request), { collections: [] }).done
  const correction = { reason: "wrong-expectation", correctedBy: outside.id }
  editMarker({ id: passed, correction, note: "PrivateNoteCanary" })
  const status = () => caseHistory(history()).status(getCollection(id))
  const expected = { passed: 1, attention: 0, untested: 0, withdrawn: 1 }
  const state = cli(0, "collection", "status", id)
  assert.deepEqual(state.summary, expected)
  assert.equal(state.tests[0].latest, undefined)
  assert.equal(state.tests[0].previous.id, before)
  assert.equal(state.tests[0].withdrawn.id, passed)
  assert.deepEqual(state.tests[0].withdrawn.correction, correction)
  assert.equal(state.tests[0].withdrawn.verdict, "pass")
  assert.equal(state.tests[0].needsAttention, false)
  assert(!JSON.stringify(state).includes("PrivateNoteCanary"))
  assert(!getCollection(id).runs.includes(outside.id))
  assert.equal(getRun(passed).verdict, "pass")
  const preview = cli(0, "collection", "preview", id)
  assert.equal(preview.tests[0].status, "withdrawn")
  assert.equal(preview.tests[0].withdrawn, passed)
  const empty = cli(2, "collection", "run", id, "--recheck")
  assert.deepEqual(empty.summary, expected)
  assert.deepEqual(empty.items, [])
  await assert.rejects(beginBatch({ id, tests: [exact] }), /withdrawn/)
  const normal = cli(2, "collection", "run", id)
  assert.deepEqual(normal.items.map((item: { test: string }) => item.test), [ready.name])
  assert.equal(normal.skipped[0].name, exact.name)
  assert.match(normal.skipped[0].reason, /withdrawn/)
  editMarker({ id: passed, correction: null })
  assert.equal(status().summary.passed, 2)

  snapshot(2)
  const failed = (await (await beginBatch({ id, tests: [exact] })).done).items[0]!.run!
  editMarker({ id: failed, correction: { reason: "wrong-expectation" } })
  assert.deepEqual(status().summary, expected)
  assert.equal(status().tests[0]?.previous?.id, passed)
  assert.equal(status().tests[0]?.withdrawn?.verdict, "fail")
  await assert.rejects(beginBatch({ id, recheck: true, tests: [{ ...exact, previous: failed }] }), /withdrawn/)
  editMarker({ id: failed, correction: null })
  assert.equal(status().summary.attention, 1)
})

test("a withdrawal while an earlier test runs blocks any queued batch", async () => {
  for (const mode of ["recheck", "batch", "remaining"]) {
    const id = "revoke-" + mode
    const { exact } = await setup(id)
    const copy = storeTest([id + "-copy", exact.request, exact.revision], [id])
    const previous = (await (await beginBatch({ id, tests: [copy] })).done).items[0]!.run!
    const tests = mode === "batch" ? [exact, copy] : undefined
    const task = await beginBatch({ id, recheck: mode === "recheck", remaining: mode === "remaining", tests })
    const revision = getCollection(id).revision
    editMarker({ id: previous, correction: { reason: "wrong-expectation" } })
    assert.equal(getCollection(id).revision, revision)
    const result = await task.done
    assert.match(result.error ?? "", /withdrawn/)
    assert.equal(result.items[0]?.verdict, "fail")
    assert.equal(result.items[1]?.test, copy.name)
    assert.equal(result.items[1]?.run, undefined)
    assert.equal(getRun(previous).verdict, "fail")
  }
})

test("changed setup and withdrawn evidence stay separate in status, readiness and the phone picker", async (t) => {
  const id = "old-setup"
  const { before, other, exact, ready } = await setup(id)
  const original = config()
  t.after(() => saveConfig(original))
  const edited = config()
  edited.environments.local!.sources!.marks!.title = "Changed source"
  saveConfig(edited)
  const status = () => caseHistory(history()).status(getCollection(id))
  assert.deepEqual(status().summary, { passed: 0, attention: 0, untested: 0, stale: 2 })
  editMarker({ id: before, correction: { reason: "wrong-expectation" } })
  assert.equal(status().tests[1]?.stale?.id, other)
  const empty = cli(2, "collection", "run", id, "--recheck")
  assert.deepEqual(empty.summary, { passed: 0, attention: 0, untested: 0, withdrawn: 1, stale: 1 })
  assert.deepEqual((await previewBatch(id)).tests.map((item) => item.status), ["withdrawn", "review"])
  const ui = await serve(0)
  t.after(() => ui.close())
  const browser = await launch()
  t.after(() => browser.close())
  const page = await browser.newPage({ viewport: { width: 320, height: 820 } })
  page.setDefaultTimeout(7500)
  const errors: string[] = []
  page.on("pageerror", (e) => errors.push(e.message))
  await page.goto(ui.url + "/#collections/" + id)
  await page.locator(".saved-status").getByText("1 withdrawn · 1 outdated").waitFor()
  assert.equal(await page.getByRole("button", { name: /^Recheck / }).count(), 0)
  const section = page.locator(".saved-group")
  const originalLink = section.getByRole("link", { name: "Expectation withdrawn for " + exact.name })
  assert.equal(await originalLink.getAttribute("href"), "#runs/" + before)
  const outdated = section.getByRole("link", { name: "Earlier setup for " + ready.name })
  assert.equal(await outdated.getAttribute("href"), "#runs/" + other)
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth), 0)
  await page.getByRole("button", { name: "Run saved tests" }).click()
  const modal = page.getByRole("dialog")
  await modal.getByRole("button", { name: "Review plan for " + ready.name }).waitFor()
  assert.equal(await modal.getByRole("checkbox").count(), 0)
  assert(await modal.getByRole("button", { name: "No eligible tests" }).isDisabled())
  assert.equal(await modal.evaluate((e) => e.scrollWidth - e.clientWidth), 0)
  await modal.getByRole("link", { name: "View withdrawn result for " + exact.name }).click()
  await page.getByText("Test expectation withdrawn.", { exact: true }).waitFor()
  assert.deepEqual(errors, [])
  saveConfig(original)
  assert.deepEqual(status().summary, { passed: 1, attention: 0, untested: 0, withdrawn: 1 })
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

test("the phone runs remaining work with an exact comparison and leaves the current pass untouched", async (t) => {
  const id = "remaining-phone"
  const { exact, ready, before, save } = await setup(id)
  const fresh = await save("fresh", "/count", 3)
  const missing = await save("unreadable", "/count", 3)
  rmSync(join(caseDir, missing.name + ".json"))
  snapshot(3)
  const ui = await serve(0)
  t.after(() => ui.close())
  const browser = await launch()
  t.after(() => browser.close())
  const page = await browser.newPage({ viewport: { width: 320, height: 820 } })
  page.setDefaultTimeout(9000)
  const errors: string[] = []
  page.on("pageerror", (e) => errors.push(e.message))
  await page.goto(ui.url + "/#collections/" + id)
  const run = page.getByRole("button", { name: "Run remaining", exact: true })
  await run.click()
  const picker = page.getByRole("dialog")
  await picker.getByText(/Unavailable tests are excluded/).waitFor()
  assert.equal(await picker.getByRole("checkbox").count(), 2)
  assert(await picker.getByRole("checkbox", { name: new RegExp(exact.name) }).isChecked())
  assert(await picker.getByRole("checkbox", { name: new RegExp(fresh.name) }).isChecked())
  assert(!(await picker.innerText()).includes(ready.name))
  assert.equal(await picker.evaluate((e) => e.scrollWidth - e.clientWidth), 0)
  await picker.getByRole("button", { name: "Start 2 tests" }).click()
  await page.getByText("Last run of remaining tests", { exact: true }).waitFor()
  await page.locator(".saved-status").getByText("3 passed · 1 unavailable").waitFor()
  assert.equal(await run.count(), 0)
  const result = getCollection(id).batch!
  assert.equal(result.remaining, true)
  assert.deepEqual(result.items.map((row) => row.before?.run), [before, undefined])
  assert.deepEqual(result.skipped.map((row) => row.name), [missing.name])
  assert.equal(await page.locator(".batch-pair a").first().getAttribute("href"), "#runs/" + before)
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth), 0)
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
