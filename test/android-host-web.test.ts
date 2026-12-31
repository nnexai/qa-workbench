import { clear, register, timekeeper } from "./android-apps-fixture.ts"
import { temp } from "./support.ts"
import { androidList } from "../src/android/registry.ts"
import { hostIssue, type EmulatorHost } from "../src/android/emulator/profile.ts"
import { accessible, fits } from "./web-checks.ts"
import assert from "node:assert/strict"
import { join } from "node:path"
import { beforeEach, test, type TestContext } from "node:test"
import axe from "axe-core"
import { launch } from "../src/browser.ts"
import { serve } from "../src/server.ts"
import { hash } from "../src/work/projects.ts"

const mac = { id: "macos-hvf", enabled: true } as const
const trust = /SDK tools run under your Mac account without a Linux sandbox\. Use trusted builds only\./
const env = "QA_ANDROID_BACKEND=macos-hvf "

// Never probe tools on the computer running this UI test. A fake Mac can
// present the same saved journeys even on a host without KVM or an SDK.
process.env.QA_ANDROID_BACKEND = "disabled"
beforeEach(clear)

// The host and emulator fields are added to real responses. No phone, SDK or Mac is used.
async function start(t: TestContext, host?: EmulatorHost, { apkImport = false } = {}) {
  const browser = await launch()
  const page = await browser.newPage({ viewport: { width: 1280, height: 850 } })
  // A plan can still be checking its tools when a test ends. Let it finish.
  t.after(() => page.unrouteAll({ behavior: "wait" }))
  t.after(() => browser.close())
  const ui = await serve(0)
  t.after(() => ui.close())
  page.setDefaultTimeout(9000)
  const errors: string[] = []
  page.on("pageerror", (e) => errors.push(e.message))
  await page.route("**/api/android/apps", async (route) => {
    const response = await route.fetch()
    const { host: _, apkImport: __, ...body } = await response.json()
    await route.fulfill({ response, json: { ...body, ...(host && { host }), ...(apkImport && { apkImport }) } })
  })
  await page.route("**/api/verify/plan", async (route) => {
    const response = await route.fetch()
    const body = await response.json()
    for (const s of body.subjects ?? []) if (s.kind === "android") {
      const problem = host && hostIssue(host)
      if (problem) {
        s.blocked = problem
        continue
      }
      const saved = androidList().journeys.find((j) => j.name === s.id)!
      delete s.blocked
      s.title = saved.title
      s.plan = { ...saved, emulator: host?.id }
    }
    await route.fulfill({ response, json: body })
  })
  await page.route("**/api/android/discovery/plan", (route) => {
    const { name, label, limit } = route.request().postDataJSON()
    return route.fulfill({ json: {
      stamp: "a".repeat(64), source: "timer", package: timekeeper, version: "0.1.0", sha256: hash("build one"), title: "Find " + label,
      goal: { action: "visible", label }, limit, saveAs: name, note: "This review started nothing.", ...(host && { emulator: host.id }),
    } })
  })
  async function look(name: string) {
    await page.evaluate(axe.source)
    await fits(page)
    for (const width of [320, 1280]) {
      await page.setViewportSize({ width, height: 850 })
      await accessible(page)
      await page.screenshot({ path: join(process.env.QA_TEST_SHOTS ?? temp, "android-host-" + name + "-" + width + ".png"),
        fullPage: !(await page.locator("dialog").count()) })
    }
  }
  const open = async (path: string) => { await page.goto("about:blank"); await page.goto(ui.url + "/" + path) }
  const text = async (selector: string) => (await page.locator(selector).innerText()).replace(/\s+/g, " ")
  return { page, open, look, text, errors }
}

test("an empty Mac explains trust before an APK is chosen", { timeout: 60000 }, async (t) => {
  const { page, open, look, text, errors } = await start(t, mac, { apkImport: true })
  await open("#runs/android")
  await page.getByRole("form", { name: "Add an app from an APK" }).waitFor()
  const note = await text(".phone-host")
  assert.match(note, /^Phones run on Apple Silicon · arm64-v8a\./)
  assert.match(note, trust)
  assert.match(note, /starts offline and can reach only the endpoints you approve/)
  // Once, and above the form.
  assert.equal(await page.getByText(trust).count(), 1)
  assert(await page.evaluate(() => !!(document.querySelector(".phone-host")!
    .compareDocumentPosition(document.querySelector(".apk-import")!) & Node.DOCUMENT_POSITION_FOLLOWING)))
  await page.getByText(/SDK tools read the APK during review\. Native libraries must include arm64-v8a/).waitFor()
  // Even below the longer Mac note, the action is on the first screen.
  await page.setViewportSize({ width: 1280, height: 840 })
  const action = (await page.getByRole("button", { name: "Review app" }).boundingBox())!
  assert(action.y + action.height <= 840, "Review app ends at " + (action.y + action.height))
  await page.getByText("Use the command line instead").click()
  for (const command of ["doctor", 'add my-app --apk app.apk --visible "Welcome"'])
    await page.getByText(env + "qa android " + command, { exact: true }).waitFor()
  await page.getByText("http://127.0.0.1:18765/qa-data").waitFor()
  await look("empty")
  assert.deepEqual(errors, [])
})

test("a Mac without the setting shows how to start it and offers no import or run", { timeout: 60000 }, async (t) => {
  register("timer")
  const { page, open, look, errors } = await start(t, { ...mac, enabled: false }, { apkImport: true })
  await open("#runs/android")
  await page.getByText("npm run android", { exact: true }).waitFor()
  await page.getByText("npm run android -- --install", { exact: true }).waitFor()
  await page.getByText(trust).waitFor()
  await page.getByText(/This installs nothing\./).waitFor()
  assert.equal(await page.getByText(/bubblewrap/).count(), 0)
  // The alternative also overrides an upload setting left in the terminal.
  const plain = page.getByText("QA_WORKBENCH_APK_IMPORT=0 " + env + "npm start", { exact: true })
  assert(!(await plain.isVisible()))
  await page.getByText("Keep APK uploads off").click()
  await plain.waitFor()
  assert.equal(await page.getByText(/Phones run on/).count(), 0)
  assert.equal(await page.getByText("New Android journey").count(), 0)
  assert.equal(await page.getByRole("link", { name: new RegExp("^" + timekeeper) }).count(), 1)
  assert.equal(await page.getByText("Add an Android app").count(), 0)
  await look("off")
  await open("#runs/android/" + timekeeper)
  await page.getByText("Move this journey to a new build").click()
  await page.getByText(env + "qa android update timer --apk new.apk --plan").waitFor()
  assert.equal(await page.locator('input[type="file"]').count(), 0)
  await open("#runs/android/timer")
  await page.getByText("Android is off on this Mac.").waitFor()
  await page.getByText("Version 0.1.0 · 5 steps · Offline").waitFor()
  assert.equal(await page.locator(".verify-issue").count(), 0)
  assert.equal(await page.getByLabel("Report title", { exact: false }).count(), 0)
  assert(await page.getByRole("button", { name: "Run journey" }).isDisabled())
  assert.equal(await page.getByRole("button", { name: "Find a route", disabled: false }).count(), 0)
  assert.equal(await page.getByText(trust).count(), 1)
  await look("off-journey")
  assert.deepEqual(errors, [])
})

test("Mac reviews name the phone, its trust and the guest address", { timeout: 60000 }, async (t) => {
  register("timer")
  register("inbox", { guest: { environment: "demo", source: "message", host: "demo.example", binding: hash("guest") } })
  const { page, open, look, text, errors } = await start(t, mac)
  await open("#runs/android/" + timekeeper)
  await page.locator(".phone-host").waitFor()
  await look("app")
  await open("#runs/android/timer")
  await page.locator(".phone-trust").waitFor()
  assert.match(await text(".verify-inspect"), /Offline emulator · Apple Silicon · arm64-v8a/)
  assert.match(await text(".phone-trust"), trust)
  assert(await page.getByRole("button", { name: "Run journey" }).isEnabled())
  await look("journey")
  await page.getByRole("button", { name: "Find a route" }).click()
  const dialog = page.getByRole("dialog", { name: "Find a route" })
  await dialog.getByLabel("Text to reach").fill("Order history")
  await dialog.getByRole("button", { name: "Review search" }).click()
  await dialog.getByRole("heading", { name: "Review before anything starts" }).waitFor()
  assert.match(await text("dialog .apk-review dl"), /Phone Apple Silicon · arm64-v8a/)
  assert.match(await text("dialog .apk-review dl"), trust)
  await look("find")
  await open("#runs/android/inbox")
  await page.getByText(/The app must read http:\/\/127\.0\.0\.1:18765\/qa-data on this phone/).waitFor()
  await look("guest")
  assert.deepEqual(errors, [])
})

test("a suite on a Mac explains trust once", { timeout: 60000 }, async (t) => {
  register("timer")
  register("export")
  const { page, open, look, errors } = await start(t, mac)
  await open("#runs/suite/android=export,timer")
  await page.locator(".suite-plan .phone-trust").first().waitFor()
  assert.equal(await page.locator(".suite-plan").getByText(/Apple Silicon · arm64-v8a/).count(), 2)
  assert.equal(await page.locator(".phone-trust:visible").count(), 1)
  await look("suite")
  assert.deepEqual(errors, [])
})

test("Linux, older servers and unsupported hosts are never taken for a Mac", { timeout: 60000 }, async (t) => {
  for (const host of [undefined, { id: "linux-kvm", enabled: true }] as const) await t.test(host?.id ?? "legacy", async (t) => {
    register("timer")
    const { page, open, look, text, errors } = await start(t, host)
    // The browser is not evidence of the host.
    await page.addInitScript(() => Object.defineProperty(navigator, "platform", { value: "MacIntel" }))
    await open("#runs/android")
    await page.getByText("Phones run on Linux KVM · x86_64", { exact: true }).waitFor()
    await page.getByText("Add an Android app").click()
    await page.getByText("This server does not accept APK files.").waitFor()
    await page.getByText("npm run android", { exact: true }).waitFor()
    await page.getByText("Use the command line instead").click()
    await page.getByText("qa android doctor", { exact: true }).waitFor()
    await look("linux")
    await open("#runs/android/timer")
    await page.locator(".verify-inspect").waitFor()
    assert.match(await text(".verify-inspect"), /Offline emulator · Linux KVM · x86_64/)
    assert(await page.getByRole("button", { name: "Run journey" }).isEnabled())
    assert.equal(await page.getByText(/Mac|macos/).count(), 0)
    assert.deepEqual(errors, [])
  })
  const { page, open } = await start(t, { id: "unsupported", enabled: false })
  await open("#runs/android")
  await page.getByText("Phones cannot run on this Workbench host.").waitFor()
  assert.equal(await page.getByText("Add an Android app").count(), 0)
})

test("a mismatched emulator setting on Linux shows a fix and keeps saved results readable", { timeout: 60000 }, async (t) => {
  register("timer")
  const { page, open, look, errors } = await start(t, { id: "linux-kvm", enabled: false })
  const command = page.getByText("npm run android", { exact: true })
  // The page that also lists websites names the problem and folds the rest.
  await open("#apps")
  await page.getByText("Android is off on this Linux host.").waitFor()
  assert(!(await command.isVisible()))
  await page.getByText("Turn on Android").press("Enter")
  await command.waitFor()
  await open("#runs/android")
  await command.waitFor()
  await page.getByText("npm run android -- --install", { exact: true }).waitFor()
  await page.getByText(/Linux also needs KVM access, bubblewrap with user namespaces and Python 3\.9 or later/).waitFor()
  await page.getByText("Keep APK uploads off").click()
  await page.getByText("QA_ANDROID_BACKEND=linux-kvm npm start", { exact: true }).waitFor()
  assert.equal(await page.getByText(/Mac|macos/).count(), 0)
  await look("linux-off")
  assert.equal(await page.getByText("Add an Android app").count(), 0)
  assert.equal(await page.getByRole("link", { name: new RegExp("^" + timekeeper) }).count(), 1)
  await open("#runs/android/timer")
  await page.getByText("Android is off on this Linux host.").waitFor()
  assert(await page.getByRole("button", { name: "Run journey" }).isDisabled())
  assert.deepEqual(errors, [])
})
