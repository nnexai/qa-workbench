import "./support.ts"
import { test } from "node:test"
import assert from "node:assert/strict"
import { launch } from "../src/browser.ts"
import { ReviewTargets } from "../src/review-targets.ts"
import { screenshotMasks } from "../src/regions.ts"

test("review targets retain only unique, unmasked and stable controls from the cited screenshot", async (t) => {
  const browser = await launch()
  t.after(() => browser.close())
  const page = await browser.newPage({ viewport: { width: 400, height: 800 } })
  await page.setContent(`<style>button, input { width:80px;height:40px } #exit { position:fixed; left:300px;top:200px }</style>
    <button id="exit" aria-label="Close">×</button>
    <button>Delete</button><button>Delete</button>
    <button id="masked">Masked</button>
    <button>Personal name</button>
    <input type="email" aria-label="Address">
    <button id="moving">Save</button>
    <button style="position:absolute;top:900px">Below</button>
    <button style="display:none">Hidden</button>`)
  const targets = new ReviewTargets()
  const masks = screenshotMasks({ masks: ["#masked"] }, { effect: "interact" })
  const get = (name: string, role = "button", file = "shot-2.png") => targets.find(file, { name, role })
  const clean = (text: string) => text.replace("Personal name", "[masked]")
  let captures = 0
  const shot = await targets.collect(page, masks, clean, async () => {
    captures++
    await page.screenshot({ mask: masks.map((s) => page.locator(s)) })
    await page.locator("#moving").evaluate((el) => (el.style.transform = "translateX(10px)"))
    return { evidence: "shot-2.png" }
  })
  assert.equal(shot.evidence, "shot-2.png")
  assert.equal(captures, 1)
  await page.setContent("<button>Close</button>")
  assert.deepEqual(get("Close"), [{ x: 0.75, y: 0.25, width: 0.2, height: 0.05 }])
  for (const name of [
    "Delete",
    "Masked",
    "Personal name",
    "[masked]",
    "Save",
    "Below",
    "Hidden",
    "close",
    "Clo",
  ])
    assert.equal(get(name), undefined, name)
  assert.equal(get("Address", "textbox"), undefined)
  assert.equal(get("Close", "link"), undefined)
  assert.equal(get("Close", "button", "shot-3.png"), undefined)
  assert.equal(targets.find(undefined, { role: "button", name: "Close" }), undefined)
  const unrecorded = await targets.collect(page, [], clean, async () => ({ evidence: undefined }))
  assert.equal(unrecorded.evidence, undefined)
  await targets.collect(page, [], clean, async () => {
    await page.setContent("<button>Close</button><button>Close</button>")
    return { evidence: "shot-4.png" }
  })
  assert.equal(get("Close", "button", "shot-4.png"), undefined)
  const fallback = await targets.collect(page, ["[invalid"], clean, async () => ({ evidence: "shot-5.png" }))
  assert.equal(fallback.evidence, "shot-5.png")
  assert.equal(get("Close", "button", "shot-5.png"), undefined)
})
