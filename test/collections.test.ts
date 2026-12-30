import "./support.ts"
import { test } from "node:test"
import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { readFileSync, statSync } from "node:fs"
import { join } from "node:path"
import { randomUUID } from "node:crypto"
import { launch } from "../src/browser.ts"
import { unzipSync } from "fflate"
import {
  collections,
  getCollection,
  editCollection,
  storeTest,
  memberships,
  forgetTest,
} from "../src/collections.ts"
import { init, dataDir, runPath, root, loadCase, getRun } from "../src/local.ts"
import { plan, frozen } from "../src/plan.ts"
import { history, removeRun, start } from "../src/run.ts"
import { serve } from "../src/server.ts"

init()
function cli(...args: string[]) {
  const child = spawnSync(process.execPath, ["src/cli.ts", ...args, "--json"], {
    cwd: root,
    encoding: "utf8",
    timeout: 30000,
  })
  assert.equal(child.status, 0, child.stdout.slice(0, 200) + child.stderr.slice(0, 200))
  return JSON.parse(child.stdout)
}

test("group past results without changing the report or weakening a saved test", async () => {
  const p = await plan({ target: "control", goal: "Check title", checks: ["render"], widths: [320] })
  editCollection({ op: "create", title: "Drafts & notes" })
  const initial = getCollection("drafts-notes")
  assert.equal(statSync(join(dataDir, "collections.json")).mode & 0o077, 0)
  assert.throws(() => editCollection({ op: "create", title: "DRAFTS & NOTES" }), /in use/)
  assert.throws(() => editCollection({ op: "create", id: "../drafts", title: "Traversal" }))
  assert.throws(() => editCollection({ op: "create", title: "Missing", runs: [randomUUID()] }), /not found/)
  assert.throws(() => storeTest(["temporary", frozen(p), p.revision], ["unknown"]), /not found/)
  assert.throws(() => loadCase("temporary"))
  storeTest(["reader", frozen(p), p.revision], [initial.id])
  assert.throws(() => editCollection({ op: "delete", id: initial.id, revision: initial.revision }), /changed/)
  assert.throws(() => start(p, { collections: ["missing"] }), /not found/)
  const run = await start(p, { saved: "reader" }).done
  const report = join(runPath(run.id), "run.json")
  const before = readFileSync(report)
  const item = { run: run.id }
  assert.deepEqual(memberships(item), [initial.id])
  editCollection({ op: "assign", item, from: [initial.id], ids: [initial.id], create: "Release" })
  assert.deepEqual(memberships(item), ["drafts-notes", "release"])
  assert.throws(
    () => editCollection({ op: "assign", item, from: [initial.id], ids: [], create: "Stale" }),
    /changed/,
  )
  assert.equal(collections().length, 2)
  editCollection({ op: "edit", id: "release", title: "May release", description: "Post-change review" })
  assert.equal(getCollection("release").title, "May release")
  editCollection({ op: "delete", id: initial.id })
  assert.deepEqual(readFileSync(report), before)
  assert.equal(loadCase("reader").name, "reader")
  editCollection({ op: "members", id: "release", tests: ["reader", "reader"], runs: [run.id] })
  assert.deepEqual(getCollection("release").tests, ["reader"])
  forgetTest("reader")
  assert.equal(getCollection("release").tests.length, 0)
  removeRun(run.id)
  assert.equal(getCollection("release").runs.length, 0)
  editCollection({ op: "delete", id: "release" })
})

test("independent CLI processes file, query and ungroup cases and runs", () => {
  const id = cli("collection", "create", "Listing pages", "--description", "Mobile").id
  assert.equal(id, "listing-pages")
  const run = cli("smoke", "control", "--widths", "390", "--collection", id, "--save", "opening")
  assert.equal(cli("collection", "show", id).results[0].id, run.id)
  const report = cli("collection", "export", id)
  assert.equal(report.format, "qa-workbench/collection-v1")
  assert.deepEqual(
    report.results.map((r: { result: { run: { id: string } } }) => r.result.run.id),
    [run.id],
  )
  assert.equal(report.skipped.earlier, 0)
  assert.equal(cli("list", "cases", "--collection", id)[0].name, "opening")
  assert.equal(cli("list", "--collection", id).length, 1)
  assert.equal(cli("collection", "remove", id, "--run", "latest").runs.length, 0)
  assert.equal(cli("collection", "add", id, "--run", "latest").runs[0], run.id)
  assert.equal(getRun(run.id).plan.target, "control")
  assert.equal(cli("collection", "remove", id, "--case", "opening").tests.length, 0)
  assert.equal(cli("collection", "list").length, 1)
})

test("collect a run and a saved test, start in that group, then filter and delete the label", async (t) => {
  const ui = await serve(0)
  t.after(() => ui.close())
  const browser = await launch()
  t.after(() => browser.close())
  const page = await browser.newPage({ viewport: { width: 1280, height: 910 } })
  page.setDefaultTimeout(12000)
  const modal = page.getByRole("dialog")
  const nav = page.getByRole("navigation", { name: "Main" })
  await page.goto(ui.url)
  await nav.getByRole("link", { name: "Tests" }).click()
  await page.getByRole("link", { name: "Collections" }).click()
  await page.getByRole("button", { name: "New collection" }).click()
  await modal.getByLabel("Name", { exact: true }).fill("Reading list")
  await modal.getByRole("button", { name: "Create collection" }).click()
  await page.getByRole("button", { name: "Manage collection" }).click()
  await modal.getByRole("checkbox", { name: /opening/ }).check()
  await modal.getByRole("button", { name: /Runs ·/ }).click()
  await modal.getByRole("checkbox", { name: /control/ }).check()
  await modal.getByRole("button", { name: "Save changes" }).click()
  await page.locator(".run-entry").waitFor()
  await page.getByRole("button", { name: "Export results" }).click()
  await modal.getByText("Preview the Markdown brief").click()
  await modal.locator("pre").filter({ hasText: "Latest completed test" }).waitFor()
  const preview = modal.getByRole("link", { name: "Findings .json" })
  const url = await preview.getAttribute("href")
  assert.match(url!, /\/api\/collections\/reading-list\/findings\.json\?snapshot=[0-9a-f]{64}$/)
  const downloading = page.waitForEvent("download")
  await modal.getByRole("link", { name: "Download ZIP" }).click()
  const zip = unzipSync(readFileSync(await (await downloading).path()))
  assert(!Object.keys(zip).some((name) => name.endsWith(".png")))
  assert.equal(JSON.parse(Buffer.from(zip["findings.json"]!).toString()).format, "qa-workbench/collection-v1")
  await modal.getByRole("button", { name: "Close", exact: true }).last().click()
  const check = async () => {
    for (const width of [320, 390, 801, 980, 1280]) {
      await page.setViewportSize({ width, height: 820 })
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth), 0)
    }
  }
  await check()
  const existing = history()[0]!.id
  assert.deepEqual(getCollection("reading-list").tests, ["opening"])
  assert.deepEqual(memberships({ run: existing }), ["listing-pages", "reading-list"])
  await page.getByRole("button", { name: "Test a requirement here" }).click()
  await modal.getByLabel("URL or environment").fill("control")
  await modal.getByRole("button", { name: "Run smoke test" }).click()
  await page.getByRole("button", { name: "Run again" }).waitFor()
  assert.equal(getCollection("reading-list").runs.length, 2)
  assert.equal(await page.evaluate(async (path) => (await fetch(path)).status, url!), 409)
  const filter = page.getByLabel("Filter by collection")
  await filter.selectOption("listing-pages")
  assert.equal(await page.locator(".run-items .item").count(), 1)
  await page.locator(".memberships").getByRole("link", { name: "Reading list" }).click()
  await page.getByRole("button", { name: "Edit", exact: true }).click()
  await modal.getByRole("button", { name: "Delete collection" }).click()
  await modal.getByRole("button", { name: "Delete", exact: true }).click()
  await page.getByRole("button", { name: "New collection" }).waitFor()
  assert.equal(history().length, 2)
  assert.equal(loadCase("opening").name, "opening")
})
