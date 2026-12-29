import "./support.ts"
import { test } from "node:test"
import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { launch } from "../src/browser.ts"
import { root, init, saveConfig, getRun } from "../src/local.ts"
import { plan, frozen } from "../src/plan.ts"
import { configSchema } from "../src/model.ts"
import { active, history } from "../src/run.ts"
import { editCollection, storeTest, getCollection, saveBatch } from "../src/collections.ts"
import { beginBatch, previewBatch } from "../src/batch.ts"
import { serve } from "../src/server.ts"

init()
const id = "drafts"
editCollection({ op: "create", title: "Drafts" })
const cfg = configSchema.parse({
  models: { executor: { model: "example/test", thinking: "low" } },
  environments: {
    preview: {
      url: "https://preview.invalid",
      allowModels: false,
      recipes: {
        publish: {
          title: "Publish an item",
          effect: "commit",
          widths: [320],
          steps: [
            { op: "click", selector: "#publish" },
            { op: "expect", id: "done", title: "Published", selector: "#done", state: "visible" },
          ],
        },
      },
    },
  },
})
saveConfig(cfg)
for (const target of ["sample", "control"]) {
  const p = await plan({ target, goal: "Draft title", checks: ["validation"], widths: [320] })
  storeTest([target, frozen(p), p.revision], [id])
}
const publish = await plan({ target: "preview", goal: "Publish", checks: ["publish"] })
const submitting = storeTest(["submit", frozen(publish), publish.revision], [id])
const agent = await plan({
  target: "sample",
  goal: "Review the draft",
  usePi: true,
  scripts: false,
  agentPlan: {
    strategy: "Check the title",
    steps: ["Check Save."],
    checkpoints: [
      { id: "save", title: "Save", expected: "Save is enabled.", requirement: "Review the draft" },
    ],
  },
})
const paid = storeTest(["paid", frozen(agent), agent.revision], [id])

test("a read-only preview separates model calls and submissions without opening a page", async () => {
  const before = history().length
  const result = await previewBatch(id)
  assert.deepEqual(
    result.tests.map((t) => [t.name, t.status]),
    [
      ["sample", "ready"],
      ["control", "ready"],
      ["submit", "separate"],
      ["paid", "agent"],
    ],
  )
  const pending = await previewBatch(id, undefined, { remaining: true })
  assert.deepEqual(pending.items?.map((t) => t.test), ["sample", "control"])
  assert.deepEqual(pending.skipped?.map((t) => t.name), ["submit", "paid"])
  const withModels = await previewBatch(id, undefined, { remaining: true, allowModels: true })
  assert.deepEqual(withModels.items?.map((t) => t.test), ["sample", "control", "paid"])
  assert.deepEqual(withModels.skipped?.map((t) => t.name), ["submit"])
  await assert.rejects(beginBatch({ id, remaining: true, tests: [paid] }), /model calls/)
  await assert.rejects(
    beginBatch({ id, remaining: true, tests: [submitting], allowModels: true }),
    /separately/,
  )
  assert.equal(history().length, before)
  assert.equal(getCollection(id).batch, undefined)
})

test("a batch validates the whole selection before visiting and cannot approve submissions", async () => {
  for (const entry of [submitting, paid]) {
    await assert.rejects(beginBatch({ id, tests: [entry] }), /separately|model calls/)
  }
  await assert.rejects(beginBatch({ id, tests: [submitting], allowModels: true }), /separately/)
  await assert.rejects(beginBatch({ id, tests: [{ name: "sample", updated: "old" }] }), /changed/)
  await assert.rejects(beginBatch({ id, revision: "stale" }), /collection changed/)
  await assert.rejects(beginBatch({ id, tests: [] }), /at least one/)
  assert.equal(history().length, 0)
})
test("collection run finishes both local tests, reports skips and carries the failed status", () => {
  const child = spawnSync(process.execPath, ["src/cli.ts", "collection", "run", id, "--json"], {
    cwd: root,
    encoding: "utf8",
    timeout: 30000,
  })
  assert.equal(child.status, 1, child.stderr + child.stdout.slice(0, 200))
  const batch = JSON.parse(child.stdout)
  const saved = getCollection(id)
  assert.deepEqual(batch, saved.batch)
  assert.equal(saved.runs.length, 2)
  assert.deepEqual(
    saved.batch!.items.map((t) => t.verdict),
    ["fail", "pass"],
  )
  assert.deepEqual(
    saved.batch!.skipped.map((t) => t.name),
    ["submit", "paid"],
  )
  assert(history().every((r) => r.effect !== "commit"))
})
test("stopping an active test cancels the queue and an interrupted batch never restarts", async () => {
  const task = await beginBatch({ id })
  assert(active())
  assert.throws(() => editCollection({ op: "delete", id }), /Stop/)
  const progress = getCollection(id).batch!
  assert.equal(progress.items[0]?.verdict, "running")
  task.stop()
  const batch = await task.done
  assert(batch.cancelled)
  assert.equal(batch.items[0]?.verdict, "cancelled")
  assert.equal(batch.items[1]?.run, undefined)
  assert.equal(active(), undefined)
  saveBatch(id, progress)
  assert.match(getCollection(id).batch!.error!, /interrupted/)
  assert.equal(history().length, 3)
})
test("collection UI lets a human select a local subset and follow the result", async (t) => {
  const ui = await serve(0)
  t.after(() => ui.close())
  const browser = await launch()
  t.after(() => browser.close())
  const page = await browser.newPage({ viewport: { width: 390, height: 860 } })
  page.setDefaultTimeout(9000)
  await page.goto(ui.url + "/#collections/" + id)
  const modal = page.getByRole("dialog")
  await page.getByRole("button", { name: "Run saved tests" }).click()
  assert(await modal.getByRole("checkbox", { name: /submit/ }).isDisabled())
  const paid = modal.getByRole("checkbox", { name: /paid/ })
  assert(!(await paid.isChecked()))
  await paid.check()
  await modal.getByText(/send the request/).waitFor()
  await paid.uncheck()
  await modal.getByRole("checkbox", { name: /^sample ·/ }).uncheck()
  await modal.getByRole("button", { name: "Start 1 test", exact: true }).click()
  await modal.waitFor({ state: "hidden" })
  await page.getByText("1 of 1 passed").waitFor()
  await page.getByText("Run insights", { exact: true }).click()
  await page.getByText("Complete coverage", { exact: true }).waitFor()
  await page.getByText("Timing and usage", { exact: true }).waitFor()
  const file = page.getByRole("link", { name: "Download metrics" })
  const href = await file.getAttribute("href")
  assert.equal(href, "/api/collections/" + id + "/metrics.json")
  const metrics = await page.evaluate(async (path) => (await fetch(path)).json(), href)
  assert.equal(metrics.samples, 4)
  assert.equal(metrics.usage.calls, 0)
  assert.equal(metrics.verdicts.cancelled, 1)
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth), 0)
  await page
    .locator(".batch-links")
    .getByRole("link", { name: /control/ })
    .click()
  await page.getByRole("button", { name: "Run again" }).waitFor()
  assert.equal(history().length, 4)
  assert.equal(getCollection(id).batch!.items[0]?.test, "control")
  const failed = getRun(history().find((r) => r.verdict === "fail")!.id)
  const row = failed.rows.find((r) => r.status === "fail")!
  const ref = row.check + "/" + row.id + "@" + row.width
  await page.goto(ui.url + "/#runs/" + failed.id + "/" + encodeURIComponent(ref))
  await page.waitForFunction(() => document.activeElement?.classList.contains("finding-title"))
  assert((await page.locator(".finding-title:focus").textContent())?.includes(row.title))
  assert.equal(await page.locator(".finding-title:focus").getAttribute("aria-expanded"), "true")
})
