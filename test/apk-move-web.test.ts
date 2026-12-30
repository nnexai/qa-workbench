import { check, clear } from "./android-apps-fixture.ts"
import { bytes, journey, notes, ready, scratch, shared, site, stored, until, versions } from "./apk-move-fixture.ts"
import { temp } from "./support.ts"
import { accessible, fits } from "./web-checks.ts"
import assert from "node:assert/strict"
import { randomUUID } from "node:crypto"
import { writeFileSync } from "node:fs"
import { join } from "node:path"
import { beforeEach, test, type TestContext } from "node:test"
import axe from "axe-core"
import { launch } from "../src/browser.ts"
import { serve } from "../src/server.ts"
import { makeBundle, verifyPackage } from "../src/verify/bundle.ts"
import { reopen } from "../src/verify/reopen.ts"
import { forget, latestRecords, record, startRecord } from "../src/verify/records.ts"
import { hash } from "../src/work/projects.ts"

beforeEach(() => {
  process.env.QA_WORKBENCH_APK_IMPORT = "1"
  clear()
  for (const { id } of latestRecords(500)) forget(id)
})
async function start(t: TestContext) {
  const ui = await serve(0)
  t.after(() => ui.close())
  // Chrome's socket path has a length limit that a nested folder can exceed.
  if (shared) process.env.TMPDIR = shared
  else delete process.env.TMPDIR
  const browser = await launch()
  process.env.TMPDIR = temp
  t.after(() => browser.close())
  const page = await browser.newPage({ viewport: { width: 320, height: 800 } })
  page.setDefaultTimeout(9000)
  const errors: string[] = []
  const sent: string[] = []
  page.on("pageerror", (e) => errors.push(e.message))
  page.on("request", (r) => { if (r.method() === "POST") sent.push(r.url().slice(ui.url.length)) })
  async function look(name: string) {
    await page.evaluate(axe.source)
    await fits(page)
    for (const width of [1280, 320]) {
      await page.setViewportSize({ width, height: 800 })
      await accessible(page)
      await page.screenshot({ path: join(process.env.QA_TEST_SHOTS ?? temp, "move-" + name + "-" + width + ".png"), fullPage: true })
    }
  }
  const button = (name: string) => page.getByRole("button", { name, exact: true })
  const focused = () => page.evaluate(() => (document.activeElement as HTMLElement).innerText || (document.activeElement as HTMLInputElement).type)
  const file = page.getByLabel("New APK file").filter({ visible: true })
  const trust = page.getByRole("checkbox", { name: /I trust this build/ })
  const open = async (path = notes) => { await page.goto("about:blank"); await page.goto(ui.url + "/#runs/android/" + path) }
  const expand = () => page.getByText(/^Move (these journeys|this journey) to a new build$/).click()
  async function choose(path: string) {
    await file.setInputFiles(path)
    assert(!(await trust.isChecked()))
    await trust.check()
  }
  return { page, errors, sent, look, button, focused, file, trust, open, expand, choose }
}
const release = join(temp, "release.apk")
const old = bytes("1.0")

test("without the opt-in the disclosure keeps only its CLI instructions", { ...ready, timeout: 90_000 }, async (t) => {
  delete process.env.QA_WORKBENCH_APK_IMPORT
  for (const name of ["add", "edit"]) journey(name, "1.0")
  const { page, open, expand, file, button } = await start(t)
  await open()
  await expand()
  await page.getByText("All 2 journeys on this APK will move and must be run again.").waitFor()
  await page.getByText("qa android update add --apk new.apk --plan").waitFor()
  assert.deepEqual([await file.count(), await button("Review move").count()], [0, 0])
  await open("add")
  await button("Refresh build").waitFor()
  assert.equal(await page.getByRole("link", { name: "Move to a new build" }).count(), 0)
})

test("journeys are reviewed and moved together in the browser and nothing runs", { ...ready, timeout: 90_000 }, async (t) => {
  for (const name of ["add", "edit"]) journey(name, "1.0")
  journey("beta", "0.9")
  const report = check({ add: true, edit: 1 })
  const before = stored()
  const { page, errors, sent, look, button, focused, file, trust, open, choose } = await start(t)
  await open()
  const card = page.getByRole("region", { name: "Version 1.0" })
  await card.getByText("Move these journeys to a new build").click()
  await card.getByText("Use the command line instead").click()
  await card.getByText("qa android update add --apk new.apk --plan").waitFor()
  await card.getByText("Use the command line instead").click()
  await button("Review move").click()
  await page.getByRole("alert").getByText("Check the highlighted fields.").waitFor()
  assert.equal(await focused(), "file")
  assert.deepEqual(sent, [])
  await look("errors")

  // The same version is pointed out, and a review alone changes nothing.
  writeFileSync(release, old + "rebuilt\n")
  await choose(release)
  await button("Review move").click()
  await page.getByText(/Both builds report the same version/).waitFor()
  await button("Choose another APK").click()
  assert.equal(await focused(), "file")

  writeFileSync(release, bytes("2.0", "slowly\n"))
  await choose(release)
  await button("Review move").click()
  await page.getByRole("status").getByText(/Sending the APK/).waitFor()
  assert.equal(await focused(), "Cancel")
  await until(() => scratch().length)
  await button("Cancel").click()
  await page.getByText("Cancelled. No journey was changed.").waitFor()
  assert.equal(await focused(), "Review move")
  await until(() => !scratch().length && stored().length === before.length)

  writeFileSync(release, bytes("2.0"))
  // The same path is another file and needs its own trust. Closing the file
  // picker without a choice keeps both.
  await choose(release)
  await file.dispatchEvent("cancel")
  assert(await trust.isChecked())
  await button("Review move").click()
  await page.getByRole("heading", { name: "Review this move" }).waitFor()
  assert.equal(await focused(), "Review this move")
  const review = page.locator(".apk-review")
  const text = await review.innerText()
  for (const part of [notes, "Version 1.0", "Version 2.0", hash(old), hash(bytes("2.0")), "2 journeys will move"]) assert(text.includes(part), part)
  assert.deepEqual(await page.getByRole("list", { name: "Journeys that will move" }).getByRole("listitem").allInnerTexts(),
    ["Check add\nadd · 2 steps", "Check edit\nedit · 2 steps"])
  assert.match(await page.getByRole("list", { name: "Journeys that stay on their build" }).innerText(), /^beta\nDifferent build · Version 0\.9/)
  assert.deepEqual(stored(), before)
  await look("review")

  // Someone edits a journey after the review. The approval is dropped.
  journey("edit", "1.0", "", { steps: 3 })
  await button("Move 2 journeys").click()
  await page.getByRole("alert").getByText(/changed since the preview. No journey was changed/).waitFor()
  assert.equal(await focused(), "Review move")
  assert.deepEqual([await review.count(), versions()], [0, { add: "1.0", beta: "0.9", edit: "1.0" }])
  await button("Review move").click()
  await page.getByText("edit · 3 steps").last().waitFor()

  // The file is rebuilt after the review. It must be chosen and trusted again.
  writeFileSync(release, bytes("2.0", "rebuilt later\n"))
  await button("Move 2 journeys").click()
  await page.getByRole("alert").getByText(/choose it again.*still on version 1\.0/).waitFor()
  assert.equal(await focused(), "file")
  assert.equal(await page.getByLabel("New APK file").filter({ visible: true }).inputValue(), "")
  assert(!(await trust.isChecked()))
  assert.deepEqual(versions(), { add: "1.0", beta: "0.9", edit: "1.0" })
  await look("refused")

  await choose(release)
  await button("Review move").click()
  await button("Move 2 journeys").click()
  const outcome = page.locator(".phone-moved")
  await outcome.getByText(/2 journeys moved to version 2\.0 · APK \w{10}\. Nothing was run\. Earlier results stay/).waitFor()
  assert.match(await focused(), /2 journeys moved/)
  assert.deepEqual(versions(), { add: "2.0", beta: "0.9", edit: "2.0" })
  const moved = page.getByRole("region", { name: "Version 2.0" })
  await moved.getByText("Not tested on this build").waitFor()
  await moved.getByRole("link", { name: "Review 2 journeys" }).waitFor()
  assert.equal(await moved.locator("a[href*='" + report.id + "']").count(), 2)
  assert.equal(await card.count(), 0)
  await look("done")
  assert.deepEqual(latestRecords().map((r) => r.id), [report.id])
  assert(sent.every((path) => /^\/api\/android\/import\/move\/(review|apply)$/.test(path)), sent.join())
  assert.deepEqual(errors, [])
})

test("a second tab learns that its move was overtaken and a move back keeps its results", { ...ready, timeout: 90_000 }, async (t) => {
  for (const name of ["add", "edit"]) journey(name, "1.0")
  const { id } = check({ add: true, edit: true })
  const evidence = () => makeBundle(reopen(record(id).result!), "evidence")
  const before = evidence()
  assert(verifyPackage(before).intact)
  const { page, errors, button, focused, look, open, expand, choose } = await start(t)
  const outcome = page.locator(".phone-moved")
  const review = async (version: string) => {
    const file = join(temp, "tab-" + version + ".apk")
    writeFileSync(file, bytes(version))
    await expand()
    await choose(file)
    await button("Review move").click()
    await page.getByRole("heading", { name: "Review this move" }).waitFor()
  }
  const overtaken = /journeys on version 1\.0 · APK \w{10} left that build before this move was confirmed, so it was closed/

  // The other tab finishes first. The refusal must outlive the form it closes.
  await open()
  await review("3.0")
  for (const name of ["add", "edit"]) journey(name, "2.0")
  await button("Move 2 journeys").click()
  await outcome.getByText(overtaken).waitFor()
  assert.match(await focused(), overtaken)
  assert.deepEqual(versions(), { add: "2.0", edit: "2.0" })
  await page.getByRole("region", { name: "Version 2.0" }).getByText("Passed on 1.0").first().waitFor()
  await look("overtaken")

  // Returning to a tab with an open review closes it with the same reason.
  for (const name of ["add", "edit"]) journey(name, "1.0")
  await open()
  await review("3.0")
  for (const name of ["add", "edit"]) journey(name, "2.0")
  await page.evaluate(() => dispatchEvent(new Event("focus")))
  await outcome.getByText(overtaken).waitFor()
  assert.equal(await page.locator(".apk-review").count(), 0)

  // Moving back returns to results of that exact APK. It is not untested.
  await open()
  await review("1.0")
  await button("Move 2 journeys").click()
  await outcome.getByText(/2 journeys moved to version 1\.0/).waitFor()
  assert.doesNotMatch(await outcome.innerText(), /has run|not tested/i)
  const card = page.getByRole("region", { name: "Version 1.0" })
  assert.equal(await card.locator("a[href*='" + id + "']").count(), 2)
  assert.equal(await card.getByText("Not tested on this build").count(), 0)
  assert.deepEqual(evidence(), before)
  assert.deepEqual(errors, [])
})

test("one journey reaches the move from its own page and an unclear end is checked", { ...ready, timeout: 90_000 }, async (t) => {
  journey("add", "1.0")
  const { page, errors, button, look, open, expand, choose } = await start(t)
  await open("add")
  await page.getByRole("link", { name: "Move to a new build" }).click()
  await expand()
  writeFileSync(release, bytes("2.0", "briefly\n"))
  await choose(release)
  await button("Review move").click()
  await button("Move 1 journey").click()
  await until(() => scratch().length)
  // Returning to the window must not remove the form while it waits.
  await page.evaluate(() => dispatchEvent(new Event("focus")))
  await button("Cancel").click()
  await page.getByText("Cancelled. The journeys were still on version 1.0 when this page refreshed.").waitFor()
  await until(() => !scratch().length)
  assert.deepEqual(versions(), { add: "1.0" })

  // The switch finishes but its answer never arrives.
  await page.route("**/move/apply", async (route) => { await route.fetch(); await route.abort() })
  await button("Review move").click()
  await button("Move 1 journey").click()
  await page.locator(".phone-moved").getByText(/no longer use version 1\.0.*may have finished/).waitFor()
  assert.deepEqual(versions(), { add: "2.0" })
  await page.getByRole("region", { name: "Version 2.0" }).waitFor()
  await page.unroute("**/move/apply")

  // A running check is pointed out, because its next journeys would be blocked.
  startRecord({ id: randomUUID(), started: new Date().toISOString(), title: "Nightly", stamp: hash("nightly"),
    targets: [{ kind: "android", id: "add", title: "add", phase: "pending" }] })
  await open()
  await expand()
  writeFileSync(release, bytes("3.0"))
  await choose(release)
  await button("Review move").click()
  await page.getByText(/A check is running on the current build/).waitFor()
  await button("Move 1 journey").waitFor()

  // A changed guest source leaves nothing to confirm.
  clear()
  journey("add", "1.0")
  journey("live", "1.0", "", { guest: site() })
  site("/other")
  await open()
  await expand()
  writeFileSync(release, bytes("2.0"))
  await choose(release)
  await button("Review move").click()
  await page.getByRole("alert").getByText(/No journey can move yet\. live: /).waitFor()
  assert.equal(await page.getByRole("button", { name: /^Move \d/ }).count(), 0)
  await look("blocked")
  await button("Back").click()
  await button("Review move").waitFor()
  assert.deepEqual(errors, [])
})
