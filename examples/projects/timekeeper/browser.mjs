import { once } from "node:events"
import { readFileSync, realpathSync } from "node:fs"
import { createServer } from "node:http"
import { extname, join, sep } from "node:path"
import { chromium } from "playwright-core"

export const artifact = (file) => join(process.env.QA_ARTIFACTS, file)
const types = {
  ".js": "text/javascript",
  ".html": "text/html",
  ".wasm": "application/wasm",
  ".json": "application/json",
  ".ttf": "font/ttf",
  ".otf": "font/otf",
  ".png": "image/png",
}

export async function launchTimekeeper(t) {
  const root = realpathSync("build/qa-timekeeper")
  const server = createServer((request, response) => {
    try {
      const path = decodeURIComponent(new URL(request.url, "http://127.0.0.1").pathname)
      const file = realpathSync(join(root, path === "/" ? "index.html" : path))
      if (!file.startsWith(root + sep)) return response.writeHead(403).end()
      const data = readFileSync(file)
      response.setHeader("Content-Type", types[extname(file)] ?? "application/octet-stream")
      response.end(data)
    } catch {
      response.writeHead(404).end()
    }
  })
  server.listen(0, "127.0.0.1")
  t.after(() => server.close())
  await once(server, "listening")
  const origin = "http://127.0.0.1:" + server.address().port
  const browser = await chromium.launch({
    executablePath: process.env.CHROME,
    chromiumSandbox: true,
    timeout: 15_000,
  })
  t.after(() => browser.close())
  return async () => openPage(t, browser, origin)
}

async function openPage(t, browser, origin) {
  const page = await browser.newPage({
    viewport: { width: 430, height: 860 },
    hasTouch: true,
    locale: "en-US",
    timezoneId: "Europe/Berlin",
    serviceWorkers: "block",
    acceptDownloads: true,
  })
  page.setDefaultTimeout(10_000)
  page.on("pageerror", (error) => t.diagnostic(error.message.slice(0, 300)))
  await page.route("**/*", (route) =>
    new URL(route.request().url()).origin === origin ? route.continue() : route.abort(),
  )
  await page.clock.install({ time: new Date("2027-01-05T12:00:00Z") })
  await page.addInitScript(() => {
    window.addEventListener(
      "flutter-first-frame",
      () => {
        window.qaFirstFrame = true
      },
      { once: true },
    )
  })
  await page.goto(origin)
  await page.waitForFunction(() => window.qaFirstFrame)
  return page
}

export async function enableSemantics(page) {
  // Flutter paints into a canvas and supplies an activation control for its accessibility tree.
  await page
    .locator("flt-semantics-placeholder")
    .first()
    .evaluate((element) => element.click())
  await page.locator("flt-semantics").first().waitFor({ state: "attached" })
}
