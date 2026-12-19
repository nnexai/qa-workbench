import "./support.ts"
import { test } from "node:test"
import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { join } from "node:path"
import { createHash } from "node:crypto"
import { launch, newTraffic } from "../src/browser.ts"
import { probe, type Kit } from "../src/checks.ts"
import { captureFor, regionLimit, regions, regionStyle } from "../src/regions.ts"
import { init, runPath, write } from "../src/local.ts"
import { handoff } from "../src/handoff.ts"
import { regionsSchema } from "../src/model.ts"
import { plan } from "../src/plan.ts"
import { start } from "../src/run.ts"
import { serve } from "../src/server.ts"
import { report } from "../src/report.ts"

init()
test("clipping and bounding the visible targets of an observation", () => {
  const size = { width: 400, height: 800 }
  const a = { x: -10, y: 720, width: 50, height: 100 }
  const b = { x: 390, y: -20, width: 20, height: 30 }
  const boxes = regions(
    [a, a, { ...a, x: 400 }, { ...a, y: 801 }, { ...a, width: NaN }, { x: 0, y: 0, ...size }, b],
    size,
  )
  assert.deepEqual(boxes, [
    { x: 0, y: 0.9, width: 0.1, height: 0.1 },
    { x: 0.975, y: 0, width: 0.025, height: 0.0125 },
  ])
  assert.equal(regions([a], null), undefined)
  assert.equal(regions([{ ...b, width: -1 }], size), undefined)
  assert.equal(
    regions(
      Array.from({ length: 200 }, (_, x) => ({ ...b, x })),
      size,
    )?.length,
    regionLimit,
  )
  for (const x of [NaN, Infinity, -1, 1, "0;position:fixed"]) {
    const bad = { x, y: 0, width: 0.25, height: 0.5 }
    assert(!regionsSchema.safeParse([bad]).success)
    assert.equal(regionStyle(bad as typeof a), "")
  }
})

test("capture measures the current viewport without moving it or exposing selectors", async (t) => {
  const browser = await launch()
  t.after(() => browser.close())
  const page = await browser.newPage({ viewport: { width: 400, height: 800 } })
  await page.setContent(`<!doctype html><html lang="en"><title>Controls</title>
  <main style="height:2500px"><button>Top</button><button id="private-name" style="position:absolute;top:999px;left:40px;height:40px;width:50px"></button>
  <nav style="position:absolute;top:1100px;left:30px;width:80px;height:30px;overflow:auto"><div style="height:32px"></div></nav></main>`)
  await page.evaluate(() => scrollBy(0, 800))
  const kit = { page, capture: async () => "shot-1.png" } as Kit
  const box = { x: 0.1, y: 199 / 800, width: 0.125, height: 0.05 }
  const shot = await captureFor(kit, page.locator("#private-name"))
  assert.deepEqual(shot.regions, [box])
  assert(!JSON.stringify(shot).includes("private-name"))
  for (const selector of ["html", "body", "button", "button:first-child", "#gone"])
    assert.equal((await captureFor(kit, page.locator(selector))).regions, undefined)
  assert.deepEqual(await captureFor({ ...kit, screenshots: false }, page.locator("#private-name")), {})
  assert.equal((await captureFor({ ...kit, capture: async () => undefined }, [box])).regions, undefined)
  const audit = await probe(page, "accessibility", newTraffic())
  assert.match(audit.actual, /button-name/)
  assert.deepEqual(regions(audit.boxes!, page.viewportSize()), [box])
  const layout = await probe(page, "layout", newTraffic())
  assert.equal(layout.boxes?.[0]?.y, 300)
  assert.equal(await page.evaluate(() => scrollY), 800)
})

test("one screenshot can show different elements, fit, zoom, hide and export without altering the PNG", async (t) => {
  const run = await start(
    await plan({ target: "sample", goal: "Test the dialog", checks: ["dialog"], widths: [1024] }),
  ).done
  const [first, second] = run.rows
  assert(first?.evidence && first.regions?.length && second?.regions?.length)
  second.evidence = first.evidence
  const folder = runPath(run.id)
  write(join(folder, "run.json"), run)
  const bytes = readFileSync(join(folder, first.evidence))
  const sha = createHash("sha256").update(bytes).digest("hex")
  const records = handoff(run).findings.map((g) => g.observations[0]!.evidence!)
  assert.equal(records[0]!.sha256, sha)
  assert.equal(records[1]!.sha256, sha)
  assert.notDeepEqual(records[0]!.regions, records[1]!.regions)
  const browser = await launch()
  t.after(() => browser.close())
  const ui = await serve(0)
  t.after(() => ui.close())
  const page = await browser.newPage({ viewport: { width: 1280, height: 840 } })
  page.setDefaultTimeout(5000)
  await page.goto(ui.url + "/#runs/" + run.id)
  await page.locator(".preview").first().click()
  const modal = page.getByRole("dialog")
  const image = modal.getByRole("img")
  const region = modal.locator(".region")
  const check = async (box: NonNullable<typeof first.regions>[number]) => {
    await image.evaluate((img) => (img as HTMLImageElement).decode())
    const rect = await image.boundingBox()
    const mark = await region.boundingBox()
    assert(rect && mark)
    assert(Math.abs(mark.x - rect.x - box.x * rect.width) < 0.2)
    assert(Math.abs(mark.y - rect.y - box.y * rect.height) < 0.2)
    assert(Math.abs(mark.width - box.width * rect.width) < 0.2)
    assert(Math.abs(mark.height - box.height * rect.height) < 0.2)
  }
  await check(first.regions[0]!)
  await modal.getByLabel("Highlight element").uncheck()
  assert.equal(await region.count(), 0)
  await modal.getByRole("button", { name: "Highlight target 2" }).click()
  await check(second.regions[0]!)
  await page.setViewportSize({ width: 320, height: 660 })
  await check(second.regions[0]!)
  await modal.getByRole("button", { name: "Show original size" }).click()
  await check(second.regions[0]!)
  await page.keyboard.press("Escape")
  await page.setContent(report(run))
  const proof = page.locator("article").first()
  await proof.getByText("View evidence").click()
  assert(await proof.locator(".bitmap i").isVisible())
  await proof.getByRole("checkbox").uncheck()
  assert(!(await proof.locator(".bitmap i").isVisible()))
  assert.deepEqual(bytes, readFileSync(join(folder, first.evidence)))
})
