import assert from "node:assert/strict"
import { writeFileSync } from "node:fs"
import { createRequire } from "node:module"
import { join, resolve } from "node:path"
import test from "node:test"
import { pathToFileURL } from "node:url"
import { chromium } from "playwright-core"

const artifact = (name) => join(process.env.QA_ARTIFACTS, name)
const vite = createRequire(resolve("package.json")).resolve("vite")

// Inspect the game's actual paint. The orange and green text in the two
// respawn rows changes separately when a player builds a home generator.
function painted(expected) {
  const canvas = document.querySelector("#game canvas")
  const ctx = canvas?.getContext("2d")
  if (!ctx || !canvas.width || !canvas.height) return false
  function pixels(x, y, w, h, match) {
    const data = ctx.getImageData(x, y, w, h).data
    let count = 0
    for (let i = 0; i < data.length; i += 4) {
      if (match(data[i], data[i + 1], data[i + 2])) count++
    }
    return count
  }
  const rect = canvas.getBoundingClientRect()
  const bounds = { width: rect.width, height: rect.height, x: rect.x, y: rect.y }
  if (expected === "start") {
    const gold = pixels(500, 582, 340, 62, (r, g, b) => r > 230 && g > 155 && g < 210 && b < 85)
    return gold > 10000 && { bounds, gold }
  }
  const rows = [29, canvas.height - 27].map((y, player) => {
    const offline = pixels(404, y, 150, 20, (r, g, b) => r > 175 && r > g * 1.4 && g > 100 && b < 150)
    const online = pixels(404, y, 150, 20, (r, g, b) => g > 145 && g > r * 1.3 && b > r * 1.1 && b > 130)
    // Foundry starts each player facing a neighbouring home tile. Look for
    // the yellow lightning bolt there independently of the respawn label.
    const col = player ? 24 : 3
    const bolt = pixels(col * 48, 92 + 8 * 48, 48, 48, (r, g, b) => r > 160 && g > 180 && b < 140)
    const state =
      online > 35 && offline < 10 && bolt > 20
        ? "on"
        : offline > 35 && online < 10 && bolt < 10
          ? "off"
          : "unknown"
    return { state, online, offline, bolt }
  })
  const states = rows.map((row) => row.state).join("/")
  return (expected === "read" || states === expected) && { bounds, rows, states }
}

test("Space starts a local duel, E powers only P1 and Shift powers P2 on the same screen", async (t) => {
  const { preview } = await import(pathToFileURL(vite))
  const server = await preview({
    configFile: false,
    logLevel: "error",
    preview: { host: "127.0.0.1", port: 0 },
  })
  t.after(() => server.close())
  const address = server.httpServer.address()
  assert.equal(address.address, "127.0.0.1")
  // Phaser.AUTO uses its canvas renderer with WebGL disabled.
  const browser = await chromium.launch({
    executablePath: process.env.CHROME,
    args: ["--disable-webgl", "--mute-audio"],
  })
  t.after(() => browser.close())
  const page = await browser.newPage({ viewport: { width: 1344, height: 952 } })
  const errors = []
  page.on("pageerror", (error) => errors.push(error.message))
  page.on("response", (response) => {
    if (!response.ok()) errors.push(`${response.status()} ${new URL(response.url()).pathname}`)
  })
  const readings = []
  async function check(name, expected) {
    const observation = await page
      .waitForFunction(painted, expected, { timeout: 8000 })
      .then((handle) => handle.jsonValue())
      .catch((error) => {
        if (error.name !== "TimeoutError") throw error
        return page.evaluate(painted, "read")
      })
    await page.screenshot({ path: artifact(name + ".png") })
    const viewport = page.viewportSize()
    readings.push({ name, expected, viewport, observation })
    writeFileSync(artifact("controls.json"), JSON.stringify({ readings, errors }, null, 2) + "\n")
    const actual = observation?.gold ? "start" : observation?.states
    assert.equal(
      actual,
      expected,
      `Expected P1/P2 ${expected}, saw ${actual}. See ${name}.png and controls.json`,
    )
    const { x, y, width, height } = observation.bounds
    assert.ok(
      width >= 720 &&
        height >= 535 &&
        x >= -1 &&
        y >= -1 &&
        x + width <= viewport.width + 1 &&
        y + height <= viewport.height + 1,
      `The field and both HUDs must fit the viewport at ${name}`,
    )
  }
  async function press(key) {
    // Phaser polls the keyboard once per frame. Hold each key across a paint.
    await page.keyboard.down(key)
    await page.evaluate(
      () => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))),
    )
    await page.keyboard.up(key)
  }
  await page.goto(`http://127.0.0.1:${address.port}/`)
  assert.equal(await page.evaluate(() => typeof window.playtest), "undefined")
  await check("01-start", "start")
  await press("Space")
  await check("02-offline", "off/off")
  await press("e")
  await check("03-player-one", "on/off")
  await page.setViewportSize({ width: 960, height: 540 })
  await press("Shift")
  await check("04-both-online", "on/on")
  assert.deepEqual(errors, [])
})
