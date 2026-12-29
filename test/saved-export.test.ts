import { temp } from "./support.ts"
import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { readFileSync, rmSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { test } from "node:test"
import { unzipSync } from "fflate"
import { beginBatch } from "../src/batch.ts"
import { launch } from "../src/browser.ts"
import {
  exportArchive,
  exportMarkdown,
  savedTestsCode,
  savedTestsHandoff,
  savedTestsSchema,
} from "../src/collection-handoff.ts"
import { editCollection, getCollection, storeTest } from "../src/collections.ts"
import { caseDir, configDir, init, root, runPath, saveConfig, write } from "../src/local.ts"
import { editMarker } from "../src/marker.ts"
import { configSchema } from "../src/model.ts"
import { frozen, plan } from "../src/plan.ts"
import { summary } from "../src/results.ts"
import { start } from "../src/run.ts"
import { serve } from "../src/server.ts"

init()
const file = join(configDir, "snapshot.json")
function configure(title = "Snapshot") {
  const marks = { title, kind: "file", format: "json", file }
  saveConfig(configSchema.parse({ environments: { local: { sources: { marks } } } }))
}
configure()
write(file, { count: 2, available: true })

function collection(id: string) {
  editCollection({ op: "create", id, title: "PrivateCanary " + id, description: "PrivateCanary" })
  return {
    async save(label: string, value: boolean | number = true) {
      const path = typeof value === "number" ? "/count" : "/available"
      const read = { source: "marks", op: "equals", path, value }
      const p = await plan({
        target: "local",
        goal: "Check the published snapshot.",
        usePi: false,
        probes: [{ id: "marker", title: "Verify marker", read }],
      })
      return storeTest([id + "-" + label, frozen(p), p.revision], [id])
    },
    report: () => savedTestsHandoff(getCollection(id)),
    run: async () => (await (await beginBatch({ id })).done).items.map((item) => item.run!),
  }
}

function cli(code: number, ...args: string[]) {
  const r = spawnSync(process.execPath, ["src/cli.ts", ...args, "--json"], {
    cwd: root,
    encoding: "utf8",
    timeout: 15000,
  })
  assert.equal(r.status, code, r.stderr + r.stdout.slice(0, 300))
  return JSON.parse(r.stdout)
}

test("saved export keeps different checks with identical goals, missing cases and private details separate", async () => {
  const { save, run, report } = collection("release")
  await save("count", 3)
  await save("available")
  const [failed, passed] = await run()
  editMarker({ id: passed, title: "PrivateCanary", note: "PrivateCanary", pinned: true })
  const pending = await save("pending")
  storeTest([pending.name, pending.request, pending.revision, { "hidden.py": "PrivateCanary" }], ["release"])
  const removed = await save("missing")
  rmSync(join(caseDir, removed.name + ".json"))
  const old = cli(0, "collection", "export", "release")
  assert.equal(old.format, "qa-workbench/collection-v1")
  assert.equal(old.results.length, 1)
  assert.equal(old.results[0].result.run.id, passed)
  const args = ["collection", "export", "release", "--saved"]
  const b = savedTestsSchema.parse(cli(1, ...args))
  assert.deepEqual(b, JSON.parse(JSON.stringify(report())))
  assert.equal(b.ready, false)
  assert.deepEqual(b.tests, [
    { name: "release-count", status: "fail", run: failed },
    { name: "release-available", status: "pass", run: passed },
    { name: pending.name, status: "untested" },
    { name: removed.name, status: "unavailable", reason: "test" },
  ])
  assert.deepEqual(b.results.map((r) => r.result.run.id), [failed, passed])
  const text = exportMarkdown(b)
  assert.match(text, /Not ready/)
  assert.match(text, /1 of 4 passed · 1 failed · 1 untested · 1 unavailable/)
  assert.match(text, /release-count\*\* · Failed/)
  assert.match(text, /## release-count · Check the published snapshot/)
  const output = join(temp, "release.zip")
  const receipt = cli(1, ...args, "--out", output)
  assert.equal(receipt.ready, false)
  assert.equal(receipt.summary.failed, 1)
  const zip = unzipSync(readFileSync(output))
  assert.deepEqual(JSON.parse(Buffer.from(zip["findings.json"]!).toString()), b)
  assert.equal(Buffer.from(zip["brief.md"]!).toString(), text)
  const schema = JSON.parse(Buffer.from(zip["findings.schema.json"]!).toString())
  assert.equal(schema.properties.format.const, b.format)
  for (const id of [failed, passed]) assert(zip["runs/" + id + "/brief.md"])
  for (const bytes of Object.values(zip)) {
    const body = Buffer.from(bytes).toString()
    assert(!body.includes("PrivateCanary") && !body.includes(temp))
  }
  assert(cli(2, "export", passed!, "--saved").error)
  assert(cli(2, ...args, "--include-images").error)
})

test("an empty suite, a withdrawn expectation or changed setup cannot sign off earlier results", async () => {
  const { save, report, run } = collection("scope")
  assert.equal(savedTestsCode(report()), 2)
  assert.match(exportMarkdown(report()), /No saved tests/)
  const test = await save("current")
  const [first] = await run()
  assert.equal(report().ready, true)
  const inputs = join(runPath(first!), "prepared.json")
  write(inputs, { "hidden.py": "PrivateCanary" })
  assert.equal(report().summary.untested, 1)
  rmSync(inputs)
  const [latest] = await run()
  assert.equal(cli(0, "collection", "export", "scope", "--saved").ready, true)
  const outside = await start(await plan(test.request), { collections: [] }).done
  editMarker({
    id: latest,
    correction: { reason: "wrong-expectation", correctedBy: outside.id },
    note: "PrivateCanary",
  })
  const b = cli(2, "collection", "export", "scope", "--saved")
  assert.deepEqual(b.tests, [
    { name: test.name, status: "withdrawn", priorRun: latest, correctedBy: outside.id },
  ])
  assert.deepEqual(b.results, [])
  assert(!JSON.stringify(b).includes(first!) && !JSON.stringify(b).includes("PrivateCanary"))
  assert.match(exportMarkdown(b), /Check .* separately/)
  editMarker({ id: latest, correction: null })
  try {
    configure("Changed")
    const stale = report()
    assert.deepEqual(stale.tests, [{ name: test.name, status: "stale", priorRun: latest }])
    assert.deepEqual(stale.results, [])
    assert.equal(savedTestsCode(stale), 2)
  } finally {
    configure()
  }
  editCollection({ op: "create", id: "foreign", title: "Other", tests: [test.name] })
  assert.equal(savedTestsHandoff(getCollection("foreign")).tests[0]?.status, "untested")
})

test("shared proof is bundled once and fresh checks reject damaged or missing evidence", async () => {
  const { report } = collection("proof")
  const p = await plan({
    target: "control",
    goal: "Check title",
    checks: ["render"],
    widths: [320],
    screenshots: true,
  })
  for (const name of ["proof-first", "proof-second"]) storeTest([name, frozen(p), p.revision], ["proof"])
  const perform = async () => start(await plan(frozen(p)), { collections: ["proof"] }).done
  await perform()
  const r = await perform()
  const folder = runPath(r.id)
  const path = join(folder, "run.json")
  const summaryPath = join(folder, "summary.json")
  const name = r.rows.find((row) => row.evidence)?.evidence
  assert(name)
  const shot = join(folder, name)
  const original = readFileSync(shot)
  const b = report()
  assert.equal(b.ready, true)
  assert.equal(b.summary.passed, 2)
  assert.deepEqual(b.results.map((r) => r.result.run.id), [r.id])
  assert(!Object.keys(unzipSync(exportArchive(b))).some((name) => name.endsWith(".png")))
  assert(unzipSync(exportArchive(b, true))["runs/" + r.id + "/" + name])
  writeFileSync(shot, "changed")
  assert.throws(() => exportArchive(b, true), /changed/)
  assert.equal(report().summary.unavailable, 2)
  rmSync(shot)
  assert.equal(report().summary.unavailable, 2)
  writeFileSync(shot, original)
  assert.equal(report().ready, true)
  write(path, { ...r, rows: [] })
  assert.equal(report().summary.unavailable, 2)
  write(path, r)
  const review = {
    ...r,
    verdict: "review" as const,
    rows: r.rows.map((o) => ({ ...o, status: "review" as const })),
  }
  write(path, review)
  write(summaryPath, summary(review))
  assert.equal(cli(3, "collection", "export", "proof", "--saved").summary.review, 2)
  write(summaryPath, summary(r))
  assert.equal(report().summary.unavailable, 2)
  rmSync(path)
  assert.deepEqual(report().results, [])
  assert.equal(savedTestsCode(report()), 2)
  rmSync(summaryPath)
  assert.equal(report().missingSummaries, 1)
  assert.equal(report().ready, false)
})

test("the collection UI exports untested cases before any run and protects the reviewed selection", async (t) => {
  const { save, run } = collection("empty")
  await save("pending")
  const ui = await serve(0)
  t.after(() => ui.close())
  const browser = await launch()
  t.after(() => browser.close())
  const page = await browser.newPage({ viewport: { width: 390, height: 844 } })
  page.setDefaultTimeout(10000)
  await page.goto(ui.url + "#collections/empty")
  const open = page.getByRole("button", { name: "Export saved tests" })
  const modal = page.getByRole("dialog")
  await open.click()
  await modal.locator("pre").filter({ hasText: "1 untested" }).waitFor()
  const link = modal.getByRole("link", { name: "Findings .json" })
  const url = new URL((await link.getAttribute("href"))!, ui.url)
  assert.match(url.pathname, /\/collections\/empty\/saved\/findings\.json$/)
  assert.match(url.searchParams.get("snapshot")!, /^[0-9a-f]{64}$/)
  assert.equal(await page.evaluate(async (u) => (await (await fetch(u)).json()).ready, url.href), false)
  await run()
  assert.equal(await page.evaluate(async (u) => (await fetch(u)).status, url.href), 409)
  await modal.getByRole("button", { name: "Close", exact: true }).last().click()
  await open.click()
  await modal.locator("pre").filter({ hasText: "1 of 1 passed" }).waitFor()
  const downloaded = page.waitForEvent("download")
  await modal.getByRole("link", { name: "Download ZIP" }).click()
  const zip = unzipSync(readFileSync(await (await downloaded).path()))
  assert.equal(JSON.parse(Buffer.from(zip["findings.json"]!).toString()).ready, true)
})
