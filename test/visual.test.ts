import "./support.ts"
import { test } from "node:test"
import assert from "node:assert/strict"
import { randomUUID } from "node:crypto"
import { readFileSync, symlinkSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { spawnSync } from "node:child_process"
import { PNG } from "pngjs"
import { launch } from "../src/browser.ts"
import { init, write, runPath, root } from "../src/local.ts"
import type { Run } from "../src/model.ts"
import { plan } from "../src/plan.ts"
import { summary } from "../src/results.ts"
import { serve } from "../src/server.ts"
import { visualCompare } from "../src/visual.ts"

init()
const p = await plan({ target: "control", goal: "Opening", checks: ["render", "layout"], widths: [320] })
function fixture(when: number, change = false, baseline?: string) {
  const run: Run = {
    id: randomUUID(),
    plan: p,
    started: new Date(when).toISOString(),
    ended: new Date(when + 1000).toISOString(),
    verdict: "pass",
    coverage: { required: 2, reached: 2, missing: [] },
    events: [],
    notes: {},
    baseline,
    rows: ["render", "layout"].map((id, i) => ({
      check: id,
      id,
      width: 320,
      time: when + i,
      title: id,
      actual: "Ready.",
      expected: "Ready.",
      status: "pass",
      evidence: "shot-" + (i + 1) + ".png",
    })),
  }
  const folder = runPath(run.id)
  write(join(folder, "run.json"), run)
  write(join(folder, "summary.json"), summary(run))
  const img = new PNG({ width: 320, height: 100 })
  img.data.fill(255)
  if (change)
    for (let y = 10; y < 30; y++)
      for (let x = 10; x < 50; x++) img.data.fill(0, 4 * (320 * y + x), 4 * (320 * y + x) + 3)
  for (const row of run.rows) writeFileSync(join(folder, row.evidence!), PNG.sync.write(img))
  return run
}

test("visual matching is keyed by checkpoint, deduplicated and leaves the original PNGs untouched", () => {
  const a = fixture(1000)
  const b = fixture(3000, true, a.id)
  b.rows.reverse()
  const file = join(runPath(b.id), "shot-1.png")
  const data = readFileSync(file)
  const result = visualCompare(a, b)
  assert.equal(result.pairs.length, 1)
  const pair = result.pairs[0]!
  assert.equal(pair.checks.length, 2)
  assert.equal(pair.changedPixels, 800)
  assert.equal(pair.percent, 2.5)
  assert.equal(visualCompare(a, a).pairs[0]?.changedPixels, 0)
  const overlay = PNG.sync.read(visualCompare(a, b, pair.checks[0]!.key))
  assert.equal(overlay.data[3], 0)
  assert.equal(overlay.data[4 * (10 * 320 + 10) + 3], 255)
  assert.deepEqual(readFileSync(file), data)
  const child = spawnSync(process.execPath, ["src/cli.ts", "compare", a.id, b.id, "--visual", "--json"], {
    cwd: root,
    encoding: "utf8",
  })
  assert.equal(child.status, 0)
  assert.equal(JSON.parse(child.stdout).visual.pairs[0].changedPixels, 800)
  assert.equal(JSON.parse(child.stdout).changes.length, 0)
})
test("incompatible dimensions, ambiguous observations, damaged PNGs and symlinks are skipped", () => {
  const a = fixture(5000),
    b = fixture(7000)
  const folder = runPath(b.id)
  writeFileSync(join(folder, "shot-1.png"), PNG.sync.write(new PNG({ width: 120, height: 80 })))
  b.rows[1]!.evidence = "shot-3.png"
  symlinkSync(join(folder, "shot-2.png"), join(folder, "shot-3.png"))
  const result = visualCompare(a, b)
  assert.equal(result.pairs.length, 0)
  assert.equal(result.skipped.length, 2)
  assert.throws(() => visualCompare(a, b, "layout/layout@320"), /no longer available/)
  b.rows.push(b.rows[1]!)
  writeFileSync(join(folder, "shot-1.png"), "invalid")
  assert(visualCompare(a, b).skipped.some((s) => s.reason.includes("Ambiguous")))
  assert.throws(() => visualCompare(a, { ...b, ended: undefined }), /finish/)
})
test("the comparison viewer can switch, zoom and render a transparent change mask on mobile", async (t) => {
  const a = fixture(9000),
    b = fixture(11000, true, a.id)
  const ui = await serve(0)
  t.after(() => ui.close())
  const browser = await launch()
  t.after(() => browser.close())
  const page = await browser.newPage({ viewport: { width: 320, height: 720 } })
  page.setDefaultTimeout(7500)
  await page.goto(ui.url + "/#runs/" + b.id)
  await page.locator(".comparison summary").click()
  await page.locator(".comparison").getByRole("button", { name: "Compare screenshots" }).click()
  const modal = page.getByRole("dialog", { name: "Compare screenshots" })
  const mask = modal.getByAltText("Changed pixels", { exact: true })
  await mask.waitFor()
  await mask.evaluate((el: HTMLImageElement) => el.decode())
  await modal.getByText(/800 of 32,000 pixels changed/).waitFor()
  assert.equal(await modal.getByLabel("Before", { exact: true }).inputValue(), a.id)
  assert.equal(await modal.evaluate((el) => el.scrollWidth - el.clientWidth), 0)
  const images = modal.getByRole("img")
  const bounds = await images.evaluateAll((nodes) => nodes.map((el) => el.getBoundingClientRect().toJSON()))
  assert.equal(bounds.length, 2)
  assert.deepEqual(bounds[0], bounds[1])
  await modal.getByRole("button", { name: "Full size" }).click()
  assert.equal((await mask.boundingBox())?.width, 320)
  await modal.getByRole("button", { name: "Before", exact: true }).click()
  assert.equal(await images.count(), 1)
  await modal.getByRole("button", { name: "Both" }).click()
  assert.equal(await images.count(), 2)
  await page.keyboard.press("Escape")
  await modal.waitFor({ state: "hidden" })
})
