import assert from "node:assert/strict"
import { writeFileSync } from "node:fs"
import test from "node:test"
import { setTimeout as delay } from "node:timers/promises"
import { artifact, enableSemantics, launchTimekeeper } from "./browser.mjs"

async function center(page, name) {
  const button = page.getByRole("button", { name, exact: true })
  await button.waitFor()
  const { x, y, width, height } = await button.boundingBox()
  return { x: Math.round(x + width / 2), y: Math.round(y + height / 2) }
}

// Compare the rendered title and date strip within the same Chrome session.
// The canvas control stays free of accessibility nodes throughout the test.
const heading = { x: 95, y: 62, width: 240, height: 46 }
const header = (page) => page.screenshot({ clip: heading })
async function settledHeader(page) {
  const until = Date.now() + 5000
  let last = await header(page)
  do {
    await delay(50)
    const now = await header(page)
    if (now.equals(last)) return now
    last = now
  } while (Date.now() < until)
  assert.fail("Report heading did not settle")
}

async function waitForMatch(page, clip, expected, downloads = []) {
  const until = Date.now() + 5000
  do {
    if ((await page.screenshot({ clip })).equals(expected)) return true
    if (downloads.length) return false
    await delay(50)
  } while (Date.now() < until)
  return false
}

async function tryNext(page, point, current, previous, mode) {
  const downloads = []
  page.on("download", (file) => {
    if (downloads.length < 3) downloads.push(file.suggestedFilename().slice(0, 100))
  })
  const hit = await page.evaluate(({ x, y }) => {
    const node = document.elementFromPoint(x, y)
    const button = node.closest('[role="button"]')
    const text = document.createRange()
    if (button) text.selectNodeContents(button)
    const labelRect = [...text.getClientRects()].find(
      (r) => r.left <= x && x < r.right && r.top <= y && y < r.bottom,
    )
    return {
      semantics: !!document.querySelector("flt-semantics"),
      element: node.localName,
      button: button?.textContent.slice(0, 100) ?? null,
      bounds: button?.getBoundingClientRect().toJSON() ?? null,
      labelAtTap: labelRect?.toJSON() ?? null,
      overflow: button ? getComputedStyle(button).overflow : null,
    }
  }, point)
  // A locator click would stop at an interception error. Send the actual
  // touch to the painted arrow's center and observe what Chrome does.
  await page.touchscreen.tap(point.x, point.y)
  const advanced = await waitForMatch(page, heading, current, downloads)
  const unchanged = (await header(page)).equals(previous)
  await page.screenshot({ path: artifact(`next-${mode}.png`) })
  return { hit, range: advanced ? "This week" : unchanged ? "Last week" : "unknown", downloads }
}

test("Tapping the Next period arrow advances the report without starting a download", async (t) => {
  const newPage = await launchTimekeeper(t)
  const accessible = await newPage()
  await enableSemantics(accessible)
  const reports = await center(accessible, "Reports")
  const toolbar = { x: 0, y: 0, width: 430, height: 52 }
  const home = await accessible.screenshot({ clip: toolbar })
  await accessible.touchscreen.tap(reports.x, reports.y)
  await accessible.getByRole("button", { name: /^Planning, / }).waitFor()
  await accessible.getByRole("button", { name: /Choose report range This week,/ }).waitFor()
  const current = await settledHeader(accessible)
  const back = await center(accessible, "Previous period")
  await accessible.touchscreen.tap(back.x, back.y)
  await accessible.getByRole("button", { name: /^Handover, / }).waitFor()
  await accessible.getByRole("button", { name: /Choose report range Last week,/ }).waitFor()
  const previous = await settledHeader(accessible)
  assert.ok(!current.equals(previous), "Expected distinct current and previous period headings")
  const next = await center(accessible, "Next period")

  // Repeat the same taps in a separate, empty browser context.
  const plain = await newPage()
  assert.ok(await waitForMatch(plain, toolbar, home), "Could not match the Reports control in canvas mode")
  await plain.touchscreen.tap(reports.x, reports.y)
  assert.ok(await waitForMatch(plain, heading, current), "Could not match the initial report in canvas mode")
  await plain.touchscreen.tap(back.x, back.y)
  assert.ok(
    await waitForMatch(plain, heading, previous),
    "Could not match the previous report in canvas mode",
  )
  const arrow = { x: next.x - 12, y: next.y - 12, width: 24, height: 24 }
  const icon = await accessible.screenshot({ clip: arrow })
  assert.ok(await waitForMatch(plain, arrow, icon), "Arrow differs between browser modes")

  // The ring is applied only during the screenshot, before either test tap.
  await accessible.screenshot({
    path: artifact("next-target.png"),
    style: `body::after { content: ""; pointer-events: none; position: fixed; z-index: 2147483647;
      box-sizing: border-box; border: 3px solid #c3203d; border-radius: 50%; width: 36px; height: 36px;
      left: ${next.x - 18}px; top: ${next.y - 18}px; }`,
  })
  const canvas = await tryNext(plain, next, current, previous, "canvas")
  const semantics = await tryNext(accessible, next, current, previous, "semantics")
  const chrome = plain.context().browser().version()
  const proof = { chrome, viewport: plain.viewportSize(), from: "Last week", tap: next, canvas, semantics }
  writeFileSync(artifact("next-period.json"), JSON.stringify(proof, null, 2) + "\n")
  assert.equal(canvas.hit.semantics, false)
  assert.equal(semantics.hit.semantics, true)
  for (const [mode, result] of Object.entries({ canvas, semantics })) {
    assert.deepEqual(result.downloads, [], `Next period started a download in ${mode} mode`)
    assert.equal(result.range, "This week", `Next period did not advance in ${mode} mode`)
  }
})
