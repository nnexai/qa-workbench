import "./support.ts"
import assert from "node:assert/strict"
import { linkSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { test, type TestContext } from "node:test"
import axe from "axe-core"
import { editorApps, editorStart, reviewJourney, saveJourney } from "../src/android/editor.ts"
import {
  mayRepeat, problems, reviewNotes, startingSteps, type EditorInput, type EditorReview,
} from "../src/android/journey-edit.ts"
import { androidList, preparedPhone, removeAndroid } from "../src/android/registry.ts"
import { journeySchema, type Step } from "../src/android/spec.ts"
import { launch } from "../src/browser.ts"
import { configDir, dataDir, init, read, write } from "../src/local.ts"
import { InputError } from "../src/model.ts"
import { serve } from "../src/server.ts"
import { hash } from "../src/work/projects.ts"
import { accessible, fits } from "./web-checks.ts"

init()
const registry = join(configDir, "android")
const builds = join(dataDir, "android", "builds")
const config = (name: string) => join(registry, name + ".json")
const secret = "Quillfern 83"
const original: Step[] = [
  { action: "permission", choice: "deny", optional: true },
  { action: "tap", id: "note_title", title: "Open the title", timeoutMs: 4500 },
  { action: "type", text: secret },
  { action: "tap", label: "Save" },
  { action: "visible", label: "Saved " + secret, title: "Find quillfern" },
  { action: "relaunch" },
  { action: "visible", label: secret },
]

// The editor never reads an APK manifest, so fixture bytes stand in for a
// build that the CLI has already verified. No SDK or phone is needed.
function register(t: TestContext, name: string, { bytes = "apk of " + name, steps = original, extra = {} } = {}) {
  const sha256 = hash(bytes)
  const apk = join(builds, name + "-" + sha256 + ".apk")
  const app = {
    name,
    info: { package: "org.example.notes", version: "2.1", activity: "org.example.notes.Main", sha256, size: bytes.length },
    journey: { title: "Keep a new entry", package: "org.example.notes", steps },
    ...extra,
  }
  mkdirSync(builds, { recursive: true, mode: 0o700 })
  writeFileSync(apk, bytes, { mode: 0o600 })
  write(config(name), app)
  t.after(() => {
    for (const dir of [registry, builds]) for (const file of readdirSync(dir)) rmSync(join(dir, file))
  })
  return { app, apk, bytes }
}
const steps: Step[] = [
  { action: "tap", label: "New note" },
  { action: "type", text: "Test note 17" },
  { action: "tap", label: "Save" },
  { action: "visible", label: "Test note 17" },
]
const input = (from: string, name: string, change: Partial<EditorInput> = {}): EditorInput => ({
  source: editorStart(from).source, name, title: "Save another note", steps, ...change,
})
const save = (value: EditorInput) => saveJourney({ ...value, expect: reviewJourney(value).expect })
const rejects = (work: () => unknown, reason: RegExp) =>
  assert.rejects(async () => work(), (e: unknown) => {
    assert(e instanceof InputError, String(e))
    assert.match(e.message, reason)
    assert.doesNotMatch(e.message, /quillfern|\.apk/i)
    return true
  })

test("starting steps keep safe labels, IDs and options but never repeat earlier typed text", (t) => {
  register(t, "notes")
  const start = editorStart("notes")
  assert.doesNotMatch(JSON.stringify([start, editorApps()]), /quillfern|83"/i)
  assert.deepEqual(start.steps.map((s) => s.action), original.map((s) => s.action))
  assert.deepEqual(JSON.parse(JSON.stringify(start.steps)), [
    { action: "permission", choice: "deny", optional: true, blank: [] },
    { action: "tap", id: "note_title", title: "Open the title", timeoutMs: 4500, blank: [] },
    { action: "type", blank: ["text"] },
    { action: "tap", label: "Save", blank: [] },
    { action: "visible", blank: ["title", "label"] },
    { action: "relaunch", blank: [] },
    { action: "visible", blank: ["label"] },
  ])
  // The unfinished copy cannot pass as a journey until its blanks are filled.
  const copied = start.steps.map(({ blank, ...step }) => step)
  const parsed = journeySchema.safeParse({ title: "Copy", package: "org.example.notes", steps: copied })
  assert(!parsed.success)
  assert.deepEqual(problems(parsed.error).map((p) => p.step), [2, 4, 6])
  for (const label of ["QUILLFERN", "Hello, Quillfern!", "quill", "Total 83", "quillfern83", "Ｑuillfern"])
    assert(mayRepeat(label, [secret]), label)
  for (const label of ["Save", "New note", "Öffnen", "+"]) assert(!mayRepeat(label, [secret]), label)
  // Two inputs shown on one line are both withheld. An input entered later counts too.
  const two = startingSteps(journeySchema.parse({
    title: "Two", package: "org.example.notes",
    steps: [{ action: "visible", label: "Later" }, { action: "type", text: "First" }, { action: "type", text: "later" },
      { action: "visible", label: "First Later" }],
  }))
  assert.deepEqual([two[0]!.blank, two[3]!.blank], [["label"], ["label"]])
})

test("saving copies the pinned build into an independent registration and leaves the source untouched", async (t) => {
  const { apk, app, bytes } = register(t, "notes")
  const before = readFileSync(config("notes"), "utf8")
  const value = input("notes", "second-note", { title: "  Save another note " })
  const review = reviewJourney(value)
  assert.equal(review.journey.title, "Save another note")
  assert.deepEqual(review.journey.steps, steps)
  assert.deepEqual(readdirSync(registry), ["notes.json"])
  assert.deepEqual(await saveJourney({ ...value, expect: review.expect }), { name: "second-note" })
  assert.equal(readFileSync(config("notes"), "utf8"), before)
  const plan = androidList().journeys.find((j) => j.name === "second-note")!
  assert.equal(plan.sha256, app.info.sha256)
  const phone = preparedPhone(plan)
  assert.notEqual(phone.apk, apk)
  assert.deepEqual(phone.journey, { title: "Save another note", package: app.info.package, steps })
  assert.equal(readFileSync(phone.apk, "utf8"), bytes)
  assert.equal(statSync(phone.apk).nlink, 1)
  if (process.platform !== "win32") assert.equal(statSync(phone.apk).mode & 0o777, 0o600)
  assert.equal(readdirSync(builds).length, 2)
  // Removing either registration must not affect the other build.
  const preview = removeAndroid("notes") as { revision: string }
  removeAndroid("notes", preview.revision)
  assert.equal(readFileSync(phone.apk, "utf8"), bytes)
})

test("stale, substituted and altered builds are refused without leaving a copy", async (t) => {
  const { app, apk, bytes } = register(t, "notes")
  const value = input("notes", "derived")
  const reviewed = { ...value, expect: reviewJourney(value).expect }
  const unchanged = () => {
    assert(!readdirSync(registry).includes("derived.json"))
    assert(!readdirSync(registry).some((f) => /lock|tmp/.test(f)))
    assert.deepEqual(readdirSync(builds).filter((f) => !f.startsWith("notes-")), [])
  }
  for (const change of [{ sha256: "0".repeat(64) }, { identity: "1".repeat(64) }, { package: "org.example.other" }])
    await rejects(() => reviewJourney({ ...value, source: { ...value.source, ...change } }), /changed/)
  write(config("notes"), { ...app, journey: { ...app.journey, steps: original.slice(-1) } })
  await rejects(() => saveJourney(reviewed), /journey changed/)
  unchanged()
  // Same size, different bytes. Only the full digest can notice this.
  write(config("notes"), app)
  writeFileSync(apk, "X" + bytes.slice(1))
  await rejects(() => saveJourney(reviewed), /missing or changed/)
  unchanged()
  writeFileSync(apk, bytes)
  linkSync(apk, join(builds, "notes-link"))
  await rejects(() => saveJourney(reviewed), /missing or changed/)
  rmSync(join(builds, "notes-link"))
  await rejects(() => saveJourney(reviewed, AbortSignal.abort()), /cancelled/)
  unchanged()
  // A replacement during the copy is noticed before publishing.
  const pending = assert.rejects(saveJourney(reviewed), /changed/)
  register(t, "notes", { bytes: "a newer build" })
  await pending
  unchanged()
  rmSync(apk)
  write(config("notes"), app)
  await rejects(() => editorStart("notes"), /missing or changed/)
})

test("names, approvals and instructions stay bounded and existing journeys cannot be overwritten", async (t) => {
  register(t, "notes")
  register(t, "live", { extra: { backend: "live" } })
  const value = input("notes", "derived")
  await rejects(() => reviewJourney({ ...value, name: "notes" }), /name is taken/)
  writeFileSync(config("broken"), "{")
  await rejects(() => reviewJourney({ ...value, name: "broken" }), /name is taken/)
  assert.equal(readFileSync(config("broken"), "utf8"), "{")
  assert.deepEqual(editorApps().apps.map((a) => a.source.name), ["notes"])
  assert.throws(() => editorStart("live"), InputError)
  const { expect } = reviewJourney(value)
  await rejects(() => saveJourney({ ...value, steps: steps.slice(2), expect }), /Review it again/)
  await rejects(() => saveJourney({ ...value, name: "other", expect }), /Review it again/)
  for (const change of [{ apk: "/tmp/app.apk" }, { package: "org.example.notes" }, { replace: true }, { name: "../notes" }])
    assert.throws(() => reviewJourney({ ...value, ...change }))
  await rejects(() => reviewJourney({ ...value, steps: steps.slice(0, 3) }), /Finish with a visible check/)
  await rejects(() => reviewJourney({ ...value, steps: [] }), /1 to 24/)
  await rejects(() => reviewJourney({ ...value, steps: [{ action: "type", text: "a;b" }, steps[3]!] }), /Step 1 · Enter 1 to 64/)
  await rejects(() => reviewJourney({ ...value, steps: [{ action: "shell", command: "x" } as never, steps[3]!] }), /Step 1/)
  assert.throws(() => reviewJourney({ ...value, steps: Array(25).fill(steps[3]) }))
  // Only one of two simultaneous saves can own a name.
  const race = await Promise.allSettled([save(value), save(value)])
  assert.deepEqual(race.map((r) => r.status).sort(), ["fulfilled", "rejected"])
  assert.equal(readdirSync(builds).filter((f) => f.startsWith("derived-")).length, 1)
  assert.equal(readdirSync(builds).length, 3)
})

test("review notes point out checks that can pass without the outcome", () => {
  const notes = (...steps: Step[]) => reviewNotes({ title: "T", package: "org.example.notes", steps }).join(" ")
  assert.equal(notes(...steps), "")
  assert.match(notes(steps[3]!), /only checks the opening screen/)
  assert.match(notes({ action: "tap", label: "Start" }, { action: "visible", label: "Start" }), /tapped in step 1/)
  assert.match(notes(...steps.slice(0, 2), steps[3]!), /text field itself/)
  assert.match(notes({ action: "type", text: "Note" }, { action: "tap", label: "Go" }, steps[3]!), /without a tap/)
  const email = (text: string) => notes(steps[0]!, { action: "type", text }, ...steps.slice(2))
  assert.match(email("someone@mail.org"), /example.com/)
  assert.equal(email("someone@example.com"), "")
})

async function open(t: TestContext) {
  const ui = await serve(0)
  t.after(() => ui.close())
  const browser = await launch()
  t.after(() => browser.close())
  const page = await browser.newPage({ viewport: { width: 320, height: 825 } })
  const errors: string[] = []
  const received: string[] = []
  page.on("pageerror", (e) => errors.push(e.message))
  page.on("response", async (r) => {
    if (r.url().includes("/api/android/editor")) received.push(await r.text().catch(() => ""))
  })
  page.setDefaultTimeout(9000)
  const button = (name: string | RegExp) => page.getByRole("button", { name, exact: true })
  const step = (n: number) => page.getByRole("group", { name: "Step " + n, exact: true })
  const final = page.getByRole("group", { name: /^Final check/ })
  const focused = (name: string) =>
    page.waitForFunction((name) => document.activeElement?.getAttribute("aria-label") === name, name)
  return { ui, page, errors, received, button, step, final, focused, base: ui.url + "/#runs/" }
}

test("a tester builds a new journey on a small screen, reviews exact actions and saves it", { timeout: 60000 }, async (t) => {
  register(t, "notes")
  const { page, errors, button, step, final, focused, base } = await open(t)
  await page.goto(base + "deployment")
  await page.getByRole("link", { name: "New Android journey" }).click()
  await page.getByRole("link", { name: /Keep a new entry/ }).waitFor()
  await page.evaluate(axe.source)
  await accessible(page)
  await fits(page)
  await page.setViewportSize({ width: 320, height: 825 })
  await page.getByRole("link", { name: /Keep a new entry/ }).click()
  await button("Review journey").click()
  await page.getByRole("alert").getByText("Check the highlighted fields.").waitFor()
  const title = page.getByLabel("Journey title")
  assert(await title.evaluate((e) => document.activeElement === e && e.getAttribute("aria-invalid") === "true"))
  await accessible(page)
  await title.fill("A second note stays")
  assert.equal(await page.getByLabel("Short name").inputValue(), "a-second-note-stays")
  await button("Add step").click()
  assert(await step(1).getByLabel("Action").evaluate((e) => document.activeElement === e))
  await step(1).getByLabel("Exact label").fill("Save")
  await button("Add step").click()
  await step(2).getByLabel("Action").selectOption("type")
  await step(2).getByLabel("Invented text").fill("bad; text")
  await button("Add a step after step 2").click()
  await step(3).getByLabel("Find by").selectOption("id")
  await step(3).getByRole("textbox", { name: "Resource ID" }).fill("new_note")
  // Put the last step first, then the second one last.
  await button("Move step 3 up").press("Enter")
  await focused("Move step 2 up")
  await page.keyboard.press("Enter")
  await focused("Move step 1 down")
  await button("Move step 2 down").click()
  await focused("Move step 3 up")
  assert.equal(await step(1).getByRole("textbox", { name: "Resource ID" }).inputValue(), "new_note")
  assert.equal(await step(3).getByLabel("Exact label").inputValue(), "Save")
  await button("Remove step 3").click()
  await button("Undo").click()
  assert.equal(await step(3).getByLabel("Exact label").inputValue(), "Save")
  await final.getByLabel("Exact label").fill("Test note 17")
  await final.getByText("Step options").click()
  await final.getByLabel(/Wait up to/).fill("31")
  await button("Review journey").click()
  await step(2).getByText(/Enter 1 to 64 letters/).waitFor()
  await final.getByText(/0.5 to 30 seconds/).waitFor()
  assert(await step(2).getByLabel("Invented text").evaluate((e) => document.activeElement === e))
  await accessible(page)
  await step(2).getByLabel("Invented text").fill("Test note 17")
  await final.getByLabel(/Wait up to/).fill("20")
  await button("Review journey").click()
  const panel = page.getByRole("complementary", { name: "Journey review" })
  await button("Save journey").waitFor()
  assert(await panel.evaluate((e) => document.activeElement === e))
  assert.deepEqual(await panel.getByRole("listitem").allInnerTexts(), [
    "Tap resource ID new_note", "Type “Test note 17”", "Tap label “Save”",
    "Check that label “Test note 17” is visible\nWaits up to 20 seconds",
  ])
  await accessible(page)
  await fits(page)
  if (process.env.QA_TEST_SHOTS) {
    await page.screenshot({ path: join(process.env.QA_TEST_SHOTS, "wide.png"), fullPage: true })
    await page.setViewportSize({ width: 320, height: 825 })
    await page.screenshot({ path: join(process.env.QA_TEST_SHOTS, "small.png"), fullPage: true })
  }
  // An edit withdraws the approval. The name of an existing journey is refused.
  await page.getByLabel("Short name").fill("notes")
  assert.equal(await button("Save journey").count(), 0)
  await button("Review journey").click()
  await page.getByText(/name is taken/).first().waitFor()
  await page.getByLabel("Short name").fill("second-note")
  assert(!readdirSync(registry).includes("second-note.json"))
  // Unfinished work survives a look at the original journey.
  await page.getByRole("link", { name: "notes", exact: true }).click()
  await page.getByRole("link", { name: "New journey for this app" }).click()
  assert.equal(await step(2).getByLabel("Invented text").inputValue(), "Test note 17")
  await button("Review journey").click()
  await button("Save journey").click()
  await page.getByRole("heading", { name: "Journey · second-note" }).waitFor()
  assert(page.url().endsWith("#runs/android/second-note"))
  assert.deepEqual(read(config("second-note")).journey, {
    title: "A second note stays", package: "org.example.notes",
    steps: [
      { action: "tap", id: "new_note" }, { action: "type", text: "Test note 17" }, { action: "tap", label: "Save" },
      { action: "visible", label: "Test note 17", timeoutMs: 20000 },
    ],
  })
  // The finished draft is gone, so another journey begins empty.
  await page.goto(base + "android-journey/notes")
  await button("Copy 7 steps").waitFor()
  assert.deepEqual(errors, [])
})

test("copied steps ask for fresh data and a changed build needs another review", { timeout: 60000 }, async (t) => {
  const { app } = register(t, "notes")
  const { page, errors, received, button, step, final, base } = await open(t)
  await page.goto(base + "android-journey/notes")
  await button("Copy 7 steps").click()
  await page.getByText("7 steps copied. Enter new values in steps 3, 5, 7.").waitFor()
  assert.equal(await step(3).getByLabel("Invented text").inputValue(), "")
  assert.equal(await step(2).getByRole("textbox", { name: "Resource ID" }).inputValue(), "note_title")
  assert.equal(await step(2).getByLabel(/Wait up to/).inputValue(), "4.5")
  await step(5).getByText(/old label may repeat private typed text/).waitFor()
  await step(5).getByText(/old name was left out/).waitFor()
  await page.evaluate(axe.source)
  await accessible(page)
  await fits(page)
  assert.doesNotMatch(await page.content(), /quillfern/i)
  await page.getByLabel("Journey title").fill("Keep fresh text")
  await button("Review journey").click()
  assert.equal(await page.locator('[aria-invalid="true"]').count(), 3)
  await step(3).getByLabel("Invented text").fill("Fresh 9")
  await step(5).getByLabel("Exact label").fill("Saved Fresh 9")
  await final.getByLabel("Exact label").fill("Fresh 9")
  await button("Review journey").click()
  await button("Save journey").waitFor()
  register(t, "notes", { bytes: "the next build" })
  await button("Save journey").click()
  await page.getByRole("alert").getByText(/build or its journey changed/).waitFor()
  assert.equal(await button("Save journey").count(), 0)
  assert(await button("Review journey").isDisabled())
  await button("Load current app").click()
  await button("Review journey").click()
  await page.getByText(hash("the next build")).waitFor()
  assert.equal(await page.getByText(app.info.sha256).count(), 0)
  assert.equal(await step(3).getByLabel("Invented text").inputValue(), "Fresh 9")
  await button("Save journey").click()
  await page.getByRole("heading", { name: "Journey · keep-fresh-text" }).waitFor()
  assert.equal(read(config("keep-fresh-text")).info.sha256, hash("the next build"))
  assert(received.length >= 5)
  assert.doesNotMatch(received.join(), /quillfern/i)
  await page.goto(base + "android-journey/unknown")
  await page.getByRole("alert").getByText(/Register an Android journey/).waitFor()
  assert.deepEqual(errors, [])
})

test("editor requests need the local page and expose no file or replacement option", async (t) => {
  register(t, "notes")
  const { ui, page } = await open(t)
  await page.goto(ui.url)
  const key = await page.locator('meta[name="qa-key"]').getAttribute("content")
  const value = input("notes", "through-http")
  const send = (path: string, body: unknown, headers: Record<string, string> = {}) =>
    fetch(ui.url + "/api/android/editor" + path, {
      method: "POST", body: JSON.stringify(body),
      headers: { "Content-Type": "application/json", "X-QA-Key": key!, Origin: ui.url, ...headers },
    })
  assert.equal((await send("/review", value, { "X-QA-Key": "wrong" })).status, 403)
  assert.equal((await send("/review", value, { Origin: "http://localhost:1" })).status, 403)
  assert.equal((await send("/save", value)).status, 400)
  assert.equal((await send("/import", value)).status, 400)
  assert.equal((await send("/review", { ...value, apk: "/etc/passwd" })).status, 400)
  const review = (await (await send("/review", value)).json()) as EditorReview
  assert.equal((await send("/save", { ...value, expect: review.expect })).status, 200)
  assert.equal((await send("/save", { ...value, expect: review.expect })).status, 400)
  assert.deepEqual(readdirSync(registry), ["notes.json", "through-http.json"])
})

test("a scroll step is built by keyboard at 320 pixels, aligned, checked and saved as reviewed", { timeout: 60000 }, async (t) => {
  register(t, "notes", {
    steps: [
      { action: "tap", label: "All notes" },
      { action: "scroll", direction: "up", id: "note_12", maxScrolls: 4, within: "note_list" },
      { action: "visible", label: "Note 12" },
    ],
  })
  const { page, errors, button, step, final, base } = await open(t)
  await page.goto(base + "android-journey/notes")
  await button("Copy 3 steps").click()
  // A copy keeps every scroll option and shows the ones kept under options.
  assert.equal(await step(2).getByLabel("Action").inputValue(), "scroll")
  assert.equal(await step(2).getByLabel("Direction").inputValue(), "up")
  assert.equal(await step(2).getByRole("textbox", { name: "Resource ID" }).inputValue(), "note_12")
  assert.equal(await step(2).getByLabel(/Scroll limit/).inputValue(), "4")
  assert.equal(await step(2).getByLabel(/Scrolling area ID/).inputValue(), "note_list")
  assert(await step(2).getByLabel(/Scrolling area ID/).isVisible())
  await button("Clear steps").click()
  await page.getByLabel("Journey title").fill("Open a note far down")

  await button("Add step").press("Enter")
  await page.keyboard.type("Scroll")
  assert.equal(await step(1).getByLabel("Action").inputValue(), "scroll")
  const focused = (name: RegExp) => step(1).getByLabel(name).evaluate((e) => document.activeElement === e)
  for (const [name, text] of [[/Direction/, ""], [/Find by/, ""], [/Scroll limit/, "50"], [/Exact label/, "Note 31"]] as const) {
    await page.keyboard.press("Tab")
    assert(await focused(name), String(name))
    if (text) await page.keyboard.type(text)
  }
  await page.keyboard.press("Tab")
  await page.keyboard.press("Enter")
  await page.keyboard.press("Tab")
  await page.keyboard.press("Tab")
  assert(await focused(/Scrolling area ID/))
  await page.keyboard.type("app:id/list")
  assert.equal(await step(1).getByLabel(/Wait up to/).count(), 0)
  assert.equal(await final.getByLabel(/Direction|Scroll limit/).count(), 0)
  await final.getByLabel("Exact label").fill("Note 31")
  await button("Review journey").click()
  await step(1).getByText("Choose a whole number from 1 to 20.").waitFor()
  await step(1).getByText(/resource name of the scrolling area alone/).waitFor()
  assert(await focused(/Scroll limit/))
  await page.evaluate(axe.source)
  await accessible(page)
  await fits(page)
  // Paired controls share one line and one size at every width with two columns.
  for (const width of [320, 390, 812, 1024, 1320]) {
    await page.setViewportSize({ width, height: 825 })
    const boxes = await step(1).locator(".phone-fields").first().locator("select, input").evaluateAll((all) =>
      all.map((e) => { const { x, y, width, height } = e.getBoundingClientRect(); return { x, y, width, height } }))
    assert.equal(boxes.length, 4)
    for (const [a, b] of width > 540 ? [[0, 1], [2, 3]] : [])
      assert(Math.abs(boxes[a!]!.y - boxes[b!]!.y) < 1, JSON.stringify([width, boxes]))
    for (const key of ["width", "height"] as const)
      assert(Math.max(...boxes.map((b) => b[key])) - Math.min(...boxes.map((b) => b[key])) < 1.5, JSON.stringify([width, key, boxes]))
  }
  const shot = async (name: string, width: number) => {
    if (!process.env.QA_TEST_SHOTS) return
    await page.setViewportSize({ width, height: 825 })
    await page.screenshot({ path: join(process.env.QA_TEST_SHOTS, name), fullPage: true })
  }
  await shot("scroll-errors-small.png", 320)
  await step(1).getByLabel(/Scroll limit/).fill("12")
  await step(1).getByLabel(/Scrolling area ID/).fill("note_list")
  await button("Review journey").click()
  await button("Save journey").waitFor()
  assert.deepEqual(await page.getByRole("complementary", { name: "Journey review" }).getByRole("listitem").allInnerTexts(), [
    "Scroll down inside resource ID note_list until label “Note 31” is visible, up to 12 scrolls",
    "Check that label “Note 31” is visible",
  ])
  await page.getByText(/only checks the opening screen/).waitFor()
  await accessible(page)
  await page.setViewportSize({ width: 1320, height: 825 })
  // The review stays within reach as the page scrolls. Compare the tops
  // at their natural starting position, then verify the sticky position.
  await page.evaluate(() => window.scrollTo(0, 0))
  const top = (e: Element) => e.getBoundingClientRect().top
  assert.equal(await page.locator(".phone-review").evaluate(top), await page.locator(".phone-form").evaluate(top))
  await page.evaluate(() => window.scrollBy(0, 420))
  const reviewTop = await page.locator(".phone-review").evaluate(top)
  assert(reviewTop >= 0 && reviewTop < 50)
  await shot("scroll-review-wide.png", 1320)
  await shot("scroll-review-small.png", 320)
  // Nothing in the editor or its review scrolls inside the page.
  for (const size of [{ width: 320, height: 500 }, { width: 1024, height: 400 }]) {
    await page.setViewportSize(size)
    assert.deepEqual(await page.locator(".phone-editor, .phone-editor *").evaluateAll((all) =>
      all.filter((e) => /auto|scroll/.test(getComputedStyle(e).overflowY) && e.scrollHeight > e.clientHeight + 1).map((e) => e.className)), [])
  }
  await button("Save journey").click()
  await page.getByRole("heading", { name: "Journey · open-a-note-far-down" }).waitFor()
  await page.getByText("Scroll down to “Note 31”").waitFor()
  assert.deepEqual(read(config("open-a-note-far-down")).journey.steps, [
    { action: "scroll", direction: "down", label: "Note 31", maxScrolls: 12, within: "note_list" },
    { action: "visible", label: "Note 31" },
  ])
  assert.deepEqual(errors, [])
})
