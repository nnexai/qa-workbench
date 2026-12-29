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
const proof = (name) => join(process.env.QA_ARTIFACTS, name)
const shot = (page, name) => page.screenshot({ path: proof("ferry-" + name + ".png") })
const key = (page, action) => page.locator('[data-do="' + action + '"]:visible').first()

test("Two desks add a ferry stop, split one fee and open the booth for a stranger at print time", async (t) => {
  // Tonight's published and proposed sailings are both direct. Both clerks
  // step out together, long enough for two guests to compare their forms.
  const world = "00000023-0000-4000-8000-000000000000"
  const opening = 1_700_002_080_000
  let time = opening - 90_000
  const dataDir = await mkdtemp(join(tmpdir(), "eastport-ferry-"))
  settle(dataDir, world, time)
  const app = server({ dataDir, now: () => time })
  let browser
  const pages = []
  const errors = []
  const stages = []
  t.after(async () => {
    try {
      // Capture the passenger's actual outcome, including a booth that stays shut.
      if (stages.length) await shot(pages[2], "outcome")
      if (!t.passed)
        for (const [i, page] of pages.slice(0, 2).entries()) await shot(page, "stopped-" + i).catch(() => {})
    } finally {
      await browser?.close()
      if (app.listening) await new Promise((resolve) => app.close(resolve))
      await rm(dataDir, { recursive: true, force: true })
    }
  })
  app.listen(0, "127.0.0.1")
  await once(app, "listening")
  const url = "http://127.0.0.1:" + app.address().port
  const endpoint = url + "/api/network"
  browser = await chromium.launch({ executablePath: process.env.CHROME })
  for (let i = 0; i < 3; i++) {
    const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, reducedMotion: "reduce" })
    page.setDefaultTimeout(7500)
    page.on("pageerror", (e) => errors.push(e.name))
    pages.push(page)
  }
  const [hall, port, passenger] = pages
  async function read(page) {
    const result = await page.context().request.get(endpoint)
    assert.equal(result.status(), 200)
    return result.json()
  }
  async function send(page, type, fields) {
    const { version } = await read(page)
    const result = await page.context().request.post(endpoint, { data: { version, type, ...fields } })
    const frame = await result.json()
    assert.equal(result.status(), 200, type + " · " + (frame.error ?? "request refused"))
    return frame
  }
  async function job(page, tool, target) {
    const { call } = await send(page, "run", { tool, target })
    time = call.jobs.find((j) => j.tool === tool).end
  }
  async function press(page, action) {
    const [result] = await Promise.all([
      page.waitForResponse((r) => r.url() === endpoint && r.request().method() === "POST"),
      key(page, action).click(),
    ])
    assert.equal(result.request().postDataJSON().type, action)
    assert.equal(result.status(), 200, action + " was refused")
  }

  // Fetch two independent copies of Westbay's bids through the game's
  // versioned player endpoint. No balances, agreements or routes are seeded.
  for (const page of [hall, port]) {
    await send(page, "connect", { host: "westbay", via: ["van"] })
    await job(page, "link", "westbay")
    await job(page, "take", "westbay/file1")
    await job(page, "erase", "van")
    await send(page, "cut")
  }
  assert.ok(time < opening)
  time = opening
  for (const [page, host] of [
    [hall, "hall"],
    [port, "westbay"],
  ]) {
    await send(page, "connect", { host, via: ["van"] })
    await job(page, "scan", host)
    await send(page, "sit", { room: "office", method: "share" })
  }
  await Promise.all(pages.map((page) => page.goto(url)))
  await passenger.locator('[data-do="plan"][data-id="meridian"]:visible').first().click()
  const booth = passenger.locator('.nx-stops [data-do="relay"][data-id="westbay"]')
  const van = passenger.locator('.nx-stops [data-id="van"]')
  await van.filter({ hasText: "2 other callers" }).waitFor()
  await booth.filter({ hasText: "Shut until a ferry calls" }).waitFor()
  assert.ok(await booth.isDisabled())
  for (const page of [hall, port]) {
    await page.locator('[data-do="tab"][data-id="files"]:visible').first().click()
    await page.locator(".sp-tab").filter({ hasText: "Night ferry" }).click()
    await page.locator(".sp-now").filter({ hasText: "Westbay direct" }).waitFor()
  }

  async function write(page) {
    await page.locator(".sp-slip").filter({ hasText: "Via Market Steps" }).click()
    await press(page, "splice")
    time = (await read(page)).call.terminal.seat.write.end
    await page.locator(".sp-now").filter({ hasText: "Via Market Steps" }).waitFor()
  }
  await write(hall)
  const incoming = port.locator(".sp-voice").filter({ hasText: "Via Market Steps" })
  await incoming.waitFor()
  await shot(port, "incoming")
  const order = (await read(port)).call.terminal.windows.find((w) => w.title === "Night ferry")
  assert.equal(order.incoming.name, "Via Market Steps")
  assert.equal(await incoming.locator("b").innerText(), order.incoming.value)
  await write(port)
  assert.ok(time < order.incoming.until)
  for (const page of [hall, port]) {
    const { callbacks } = await send(page, "cut")
    assert.equal(callbacks[0].phase, "printing")
    assert.equal(callbacks[0].due, order.closes)
  }

  const evidence = { world, opening, publication: order.closes, desks: ["hall", "port", "passenger"], stages }
  async function inspect(phase, published) {
    const [a, b, rider] = await Promise.all(pages.map(read))
    assert.equal(new Set([a.handle, b.handle, rider.handle]).size, 3)
    const story = rider.news.find((n) => n.title === "Westbay adds a stop at Market Steps")
    const row = {
      phase,
      time: rider.time,
      balances: [a.credits, b.credits, rider.credits],
      shares: [a, b, rider].map((p) => p.paid.filter((r) => r.id === "settled/" + order.id).map((r) => r.pay)),
      notice: rider.nodes.find((n) => n.id === "westbay").notices[0].title,
      available: rider.relays.find((r) => r.id === "westbay").available,
      people: story?.people,
      privateNameSent: [a, b].some((p) => JSON.stringify(rider).includes(p.handle)),
      route: rider.call?.relays.map((r) => r.name),
    }
    stages.push(row)
    await writeFile(proof("ferry.json"), JSON.stringify(evidence, null, 2) + "\n")
    assert.equal(row.time, time)
    assert.equal(row.privateNameSent, false)
    assert.deepEqual(rider.callbacks, [])
    assert.equal(row.available, published, phase + " · Market Steps booth availability")
    assert.equal(row.notice, published ? "South Bank via Market Steps" : "South Bank direct")
    assert.equal(row.people, published ? 2 : undefined)
    if (published) {
      assert.equal(story.by, null)
      assert.equal(story.claim, null)
    }
    return row
  }
  time = order.closes - 1
  await inspect("agreed, still unpublished", false)
  // The passenger's open planner must see the operators hang up, then
  // the public booth open on a later poll, without a reload.
  await van.filter({ hasNotText: "other caller" }).waitFor()
  assert.ok(await booth.isDisabled())
  await shot(passenger, "closed")
  time = order.closes
  const poll = await passenger.waitForResponse((r) => r.url() === endpoint && r.request().method() === "GET")
  assert.ok(poll.ok())
  await inspect("published", true)
  await passenger.locator('.nx-stops [data-id="westbay"]:enabled').waitFor()
  await booth.click()
  await passenger.locator('.nx-stops [data-id="westbay"][aria-pressed=true]').waitFor()
  await shot(passenger, "route")
  await press(passenger, "connect")
  await key(passenger, "cut").waitFor()
  await passenger.locator('[data-station="westbay"][aria-label="Market Steps booth"]').waitFor()
  assert.deepEqual((await inspect("passenger connected", true)).route, ["Market Steps booth"])
  for (const row of stages) {
    const paid = row.time >= order.closes
    assert.deepEqual(row.balances, paid ? [340, 340, 0] : [0, 0, 0], row.phase + " · balances")
    assert.deepEqual(row.shares, paid ? [[340], [340], []] : [[], [], []], row.phase + " · shares")
  }
  assert.deepEqual(errors, [])
})
