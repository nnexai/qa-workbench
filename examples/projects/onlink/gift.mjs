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
const world = "00000017-0000-4000-8000-000000000000"
const proof = (name) => join(process.env.QA_ARTIFACTS, name)
const shot = (page, name) => page.screenshot({ path: proof(name + ".png") })
const key = (page, action) => page.locator(`[data-do="${action}"]`).filter({ visible: true }).first()
const board = (frame) => frame.rig.catalog.find((part) => part.id === "chip")
const friends = (frame) => frame.phone.calls.filter((call) => call.partner)

test("Only consenting neighbours share a number and a paid board works after both desks return", async (t) => {
  const dataDir = await mkdtemp(join(tmpdir(), "eastport-gift-"))
  let time = 1_700_001_120_000
  const ledger = { world, start: time, order: ["giver", "recipient", "bystander"], observations: [] }
  const record = () => writeFile(proof("gift.json"), JSON.stringify(ledger, null, 2) + "\n")
  const errors = []
  let app, browser, url, pages, giver, owner, witness
  async function close() {
    await browser?.close()
    if (app?.listening) await new Promise((resolve) => app.close(resolve))
  }
  t.after(async () => {
    try {
      if (!t.passed && pages)
        for (const [i, page] of pages.entries()) {
          if (!page.isClosed()) await shot(page, "stopped-" + (i + 1)).catch(() => {})
        }
    } finally {
      await close()
      await rm(dataDir, { recursive: true, force: true })
    }
  })

  // The game's own fixture selects only the world ID and starting clock.
  // The game creates the accounts, the deals and every change to the desks.
  settle(dataDir, world, time)
  async function open(cookies = [[], [], []]) {
    app = server({ dataDir, now: () => time })
    app.listen(0, "127.0.0.1")
    await once(app, "listening")
    url = "http://127.0.0.1:" + app.address().port
    browser = await chromium.launch({ executablePath: process.env.CHROME })
    pages = []
    for (const jar of cookies) {
      const context = await browser.newContext({
        viewport: { width: 1440, height: 900 },
        serviceWorkers: "block",
        reducedMotion: "reduce",
        storageState: { cookies: jar, origins: [] },
      })
      const page = await context.newPage()
      page.setDefaultTimeout(7500)
      page.on("pageerror", (error) => errors.push(error.name))
      page.on("response", (res) => {
        if (!res.ok()) errors.push(res.status())
      })
      pages.push(page)
    }
    ;[giver, owner, witness] = pages
  }
  async function restart() {
    const jars = await Promise.all(pages.map((page) => page.context().cookies(url)))
    await close()
    time += 60_000
    await open(jars)
    await Promise.all(pages.map((page) => page.goto(url)))
  }

  // Drive setup and the final two live signals through the same versioned
  // player endpoint as the desktop. Never retain cookies or raw replies.
  async function read(page) {
    const response = await page.context().request.get(url + "/api/network")
    assert.equal(response.status(), 200)
    return response.json()
  }
  async function send(page, command) {
    const { version } = await read(page)
    const response = await page
      .context()
      .request.post(url + "/api/network", { data: { version, ...command } })
    const frame = await response.json()
    assert.equal(response.status(), 200, command.type + " · " + (frame.error ?? "request refused"))
    return frame
  }
  async function patch(page, destination, source, tool, setting) {
    const { key: expected } = (await read(page)).call.board.destinations.find((d) => d.id === destination)
    return send(page, { type: "patch", destination, source, tool, setting, expected })
  }
  async function click(page, button) {
    const [result] = await Promise.all([
      page.waitForResponse((r) => r.url() === url + "/api/network" && r.request().method() === "POST"),
      button.click(),
    ])
    assert.equal(result.status(), 200, "The desk should accept " + result.request().postDataJSON().type)
  }

  await open()
  const handles = []
  for (const page of pages) handles.push((await read(page)).handle)
  assert.equal(new Set(handles).size, 3)
  async function observe(phase, acquainted) {
    const frames = await Promise.all(pages.map(read))
    const reports = await Promise.all(
      frames.map(async (frame, i) => {
        const page = pages[i]
        const hidden = handles.filter((_, n) => n !== i && (!acquainted || i === 2 || n === 2))
        const wire = JSON.stringify(frame)
        await page.locator(".os-identity").filter({ hasText: frame.handle }).waitFor()
        const screen = await page
          .locator("body")
          .evaluate((root) =>
            [
              root.innerText,
              ...[...root.querySelectorAll("[aria-label],[title]")].map((el) =>
                [el.getAttribute("aria-label"), el.title].join(" "),
              ),
            ].join("\n"),
          )
        return {
          sameDesk: frame.handle === handles[i],
          credits: frame.credits,
          lines: frame.rig.sockets,
          inUse: frame.socketsInUse,
          free: frame.phone.free,
          offers: friends(frame).filter((c) => c.gift).length,
          owned: board(frame).owned,
          fitted: board(frame).fitted,
          friends: friends(frame).length,
          privateNameSent: hidden.some((h) => wire.includes(h)),
          privateNameShown: hidden.some((h) => screen.includes(h)),
        }
      }),
    )
    ledger.observations.push({ phase, elapsed: time - ledger.start, desks: reports })
    await record()
    assert.ok(
      reports.every((r) => r.sameDesk),
      phase + " · a returning player lost their desk",
    )
    assert.ok(
      reports.every((r) => !r.privateNameSent && !r.privateNameShown),
      phase + " · an unshared name reached another desk",
    )
    assert.deepEqual(
      reports.map((r) => r.friends),
      acquainted ? [1, 1, 0] : [0, 0, 0],
      phase + " · wrong contacts",
    )
    if (acquainted) for (const i of [0, 1]) assert.ok(friends(frames[i])[0].caller === handles[1 - i])
    return frames
  }

  // Earn the fee by changing the Meridian lights. Nobody signs a public claim.
  await send(giver, { type: "connect", host: "meridian", via: [] })
  await patch(giver, "out", "input/2", "trip", 50)
  time += 8000
  await send(giver, { type: "cut" })
  for (const m of (await read(giver)).mail.filter((m) => m.ready))
    await send(giver, { type: "deliver", letter: m.id })
  for (const page of pages) await send(page, { type: "connect", host: "westbay", via: [] })
  await Promise.all(pages.map((page) => page.goto(url)))
  for (const page of pages) await click(page, key(page, "knock"))
  time += 6100 // let the last knock finish sounding on every desk
  await click(giver, key(giver, "swapNumbers"))
  const first = await observe("one offer", false)
  assert.ok(first[0].credits >= 180)
  const doors = first.map((f) => f.nextDoor.find((d) => d.at === "westbay"))
  assert.ok(doors.every((d) => d.count === 2 && d.names.length === 0))
  assert.deepEqual(
    doors.map((d) => d.swap),
    ["asked", "open", "open"],
  )
  await click(owner, key(owner, "swapNumbers"))
  await giver
    .locator(".os-toast")
    .filter({ hasText: handles[1] + " left a message." })
    .waitFor()
  await key(witness, "swapNumbers").waitFor()
  await shot(witness, "01-bystander")
  await observe("two acceptances", true)
  for (const page of pages) await click(page, key(page, "cut"))

  await key(owner, "phone").click()
  await click(owner, owner.locator(".nf-ask"))
  await key(giver, "phone").click()
  const buy = giver.locator(".nf-gift")
  await buy.filter({ hasText: "180 CR" }).click()
  await buy.filter({ hasText: "Theirs to keep" }).waitFor()
  const pending = await observe("before confirmation", true)
  assert.deepEqual(
    pending.map((f) => friends(f).filter((c) => c.gift).length),
    [1, 0, 0],
  )
  assert.equal(pending[0].credits, first[0].credits)
  assert.equal(board(pending[1]).owned, false)
  await shot(giver, "02-confirm")
  await owner.close()
  await click(giver, buy)
  await giver.getByText("You got this caller a 2 MB board.").waitFor()
  const charged = pending[0].credits - (await read(giver)).credits
  ledger.payment = { agreed: 180, charged }
  await record()
  assert.equal(charged, 180, `Confirmed a 180 CR board. The giver was charged ${charged} CR.`)
  await giver
    .locator(".os-identity")
    .filter({ hasText: first[0].credits - 180 + " CR" })
    .waitFor()

  await restart()
  const tag = owner.locator('.nd-price[aria-label*="2 MB board"]')
  await tag.waitFor()
  const returned = await observe("gift received offline", true)
  assert.deepEqual(
    returned.map((f) => f.credits),
    [first[0].credits - 180, first[1].credits, first[2].credits],
  )
  assert.deepEqual(
    returned.map((f) => board(f).owned),
    [false, true, false],
  )
  assert.ok(!board(returned[1]).fitted && board(returned[1]).from === handles[0])
  assert.equal(returned[1].rig.sockets, 1)
  await tag.click()
  await owner
    .locator(".nr-part[aria-pressed=true]")
    .filter({ hasText: "From " + handles[0] })
    .waitFor()
  await shot(owner, "03-return")
  await click(owner, owner.locator(".nr-action").filter({ hasText: "Fit part" }))
  const receipt = handles[1] + " fitted the 2 MB board you got them."
  await giver.locator(".os-toast").filter({ hasText: receipt }).waitFor()

  await restart()
  const final = await observe("after fitting and returning", true)
  assert.deepEqual(
    final.map((f) => f.credits),
    returned.map((f) => f.credits),
  )
  assert.deepEqual(
    final.map((f) => board(f).fitted),
    [false, true, false],
  )
  assert.deepEqual(
    final.map((f) => f.rig.sockets),
    [1, 2, 1],
  )
  assert.deepEqual(
    final.map((f) => f.log.filter((e) => e.text === receipt).length),
    [1, 0, 0],
  )
  await send(owner, { type: "connect", host: "westbay", via: [] })
  const work = await send(owner, { type: "run", tool: "link", target: "westbay" })
  time = work.call.jobs.find((j) => j.tool === "link").end + 20
  await patch(owner, "meter", "input/0", "direct", 50)
  await patch(owner, "out", "input/0", "hold", 100)
  await owner.reload()
  await owner.locator('.nx-lines[aria-label="Live lines · 2 of 2 in use"]').waitFor()
  await shot(owner, "04-two-lines")
  const [, active] = await observe("both lines in use", true)
  assert.equal(active.socketsInUse, 2)
  assert.equal(active.phone.free, 0)
  assert.deepEqual(errors, [])
})
