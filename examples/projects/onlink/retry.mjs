import assert from "node:assert/strict"
import { once } from "node:events"
import { mkdtemp, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"
import test from "node:test"
import { pathToFileURL } from "node:url"
import { chromium } from "playwright-core"

const load = (path) => import(pathToFileURL(resolve(path)))
const { server } = await load("server.mjs")
const { settle } = await load("test/eastport-worlds.mjs")

async function retry(t, delay) {
  const world = "000cc862-0000-4000-8000-000000000000"
  const start = 1_700_001_120_000
  const prefix = delay ? "late-retry" : "retry"
  const proof = (suffix) => join(process.env.QA_ARTIFACTS, prefix + suffix)
  const dataDir = await mkdtemp(join(tmpdir(), "eastport-retry-"))
  let app, browser
  t.after(async () => {
    await browser?.close()
    if (app?.listening) await new Promise((resolve) => app.close(resolve))
    await rm(dataDir, { recursive: true, force: true })
  })
  settle(dataDir, world, start)
  const began = Date.now()
  app = server({ dataDir, now: () => start + Date.now() - began })
  app.listen(0, "127.0.0.1")
  await once(app, "listening")
  browser = await chromium.launch({ executablePath: process.env.CHROME })
  const page = await browser.newPage({
    viewport: { width: 390, height: 844 },
    hasTouch: true,
    isMobile: true,
    serviceWorkers: "block",
  })
  page.setDefaultTimeout(7500)
  const desk = page.locator(".nd-desk")
  await page.goto("http://127.0.0.1:" + app.address().port)
  await desk.waitFor()
  // Loopback still answers while the browser reports no outside network.
  // This exercises the real manual retry path, without changing browser state.
  if (await page.evaluate(() => navigator.onLine)) return t.skip("Requires the offline browser branch")

  let navigations = 0,
    requests = 0
  page.on("request", (r) => {
    if (r.isNavigationRequest()) navigations++
  })
  await page.route("**/net-kit.mjs", (route) =>
    requests++ ? route.continue() : route.abort("connectionreset"),
  )
  const records = []
  async function record(step) {
    const view = await page.evaluate(() => {
      const offer = document.querySelector("#startup")
      return {
        pageMs: Math.round(performance.now()),
        online: navigator.onLine,
        prompt: offer?.innerText.replace(/\s+/g, " ") ?? null,
        focused: document.activeElement === offer?.querySelector("button"),
      }
    })
    const row = { step, ...view, navigations, requests, desk: await desk.isVisible() }
    records.push(row)
    await page.screenshot({ path: proof("-" + step + ".png") })
    await writeFile(proof(".json"), JSON.stringify({ world, delay, records }, null, 2) + "\n")
    return row
  }

  await page.reload()
  await page.getByRole("button", { name: "Try again" }).waitFor()
  await page.keyboard.press("Tab")
  const first = await record("failed")
  assert.equal(first.prompt, "Couldn’t connect. Try again")
  assert.equal(first.focused, true)
  // Deliberately leave the button alone past the page's 12 s slow-load timer.
  if (delay) await page.waitForTimeout(delay)
  const ready = delay ? await record("waited") : first
  await page.keyboard.press("Enter")
  try {
    await desk.waitFor()
  } catch (error) {
    if (error.name !== "TimeoutError") throw error
  }
  // Keep the screen after Enter even when the prompt lost focus.
  const result = await record("pressed")
  assert.equal(ready.prompt, first.prompt, "A confirmed failure became a pending download")
  assert.equal(ready.focused, true, "The focused retry button was replaced")
  assert.deepEqual([ready.navigations, ready.requests, ready.online], [1, 1, false])
  assert.deepEqual([result.navigations, result.requests, result.desk, result.prompt], [2, 2, true, null])
}

test("Immediate retry with Tab and Enter restores the phone desk", (t) => retry(t, 0))
test("Delayed retry preserves the error and keyboard focus until Enter restores the phone desk", (t) =>
  retry(t, 12_500))
