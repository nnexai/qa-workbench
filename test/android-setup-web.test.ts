import { clear, register } from "./android-apps-fixture.ts"
import { temp } from "./support.ts"
import assert from "node:assert/strict"
import { once } from "node:events"
import { createServer, type IncomingMessage, type ServerResponse } from "node:http"
import type { AddressInfo } from "node:net"
import { join } from "node:path"
import { beforeEach, test, type TestContext } from "node:test"
import axe from "axe-core"
import type { Route } from "playwright-core"
import type { SampleResult } from "../src/android/doctor-http.ts"
import { macos } from "../src/android/emulator/macos.ts"
import { trouble } from "../src/android/emulator/probes.ts"
import type { EmulatorHost } from "../src/android/emulator/profile.ts"
import { runReadiness } from "../src/android/emulator/tools.ts"
import { smokeJourney } from "../src/android/smoke.ts"
import { stepTitle } from "../src/android/spec.ts"
import { launch } from "../src/browser.ts"
import { serve } from "../src/server.ts"
import { accessible, fits } from "./web-checks.ts"

process.env.QA_ANDROID_BACKEND = "disabled"
beforeEach(clear)

const linux: EmulatorHost = { id: "linux-kvm", enabled: true }
const good = { ok: true, issues: [] }
const java = { ok: false, issues: ["Set JAVA_HOME to a local JDK 21."] }
const titles = smokeJourney.steps.map(stepTitle)
const sample = (status: SampleResult["smoke"]["status"], reason?: string, marks: string[] = titles.map(() => "pass")) =>
  ({ ...good, ok: status === "pass", smoke: { status, reason, seconds: 61, steps: titles.map((title, i) => ({ title, status: marks[i] ?? "not-run" })) } })

// Every reply comes from here, so no tool, build or phone can start.
async function start(t: TestContext, host = linux) {
  const browser = await launch()
  const page = await browser.newPage({ viewport: { width: 1280, height: 850 } })
  t.after(() => browser.close())
  const ui = await serve(0)
  t.after(() => ui.close())
  page.setDefaultTimeout(9000)
  const errors: string[] = []
  page.on("pageerror", (e) => errors.push(e.message))
  await page.route("**/api/android/apps", async (route) => {
    const response = await route.fetch()
    await route.fulfill({ response, json: { ...await response.json(), host } })
  })
  const sent: unknown[] = []
  const stopped: unknown[] = []
  // A missing reply leaves the request open until the page stops it.
  // An address answers in place of Workbench, so a test can send phases.
  const replies: (object | string | undefined)[] = []
  await page.route("**/api/android/doctor", async (route: Route) => {
    sent.push(route.request().postDataJSON())
    const json = replies.shift()
    if (typeof json === "string") await route.continue({ url: json })
    else if (json) await route.fulfill({ status: "error" in json ? 400 : 200, json })
  })
  page.on("requestfailed", (r) => { if (r.url().endsWith("/doctor")) stopped.push(r.postDataJSON()) })
  const button = (name: string) => page.getByRole("button", { name, exact: true })
  const panel = page.getByRole("group", { name: "Emulator setup" })
  const status = (text: string) => panel.getByRole("status").getByText(text).waitFor()
  async function look(name: string) {
    await page.evaluate(axe.source)
    await fits(page)
    for (const width of [320, 1280]) {
      await page.setViewportSize({ width, height: 850 })
      await accessible(page)
      await page.screenshot({ path: join(process.env.QA_TEST_SHOTS ?? temp, "android-setup-" + name + "-" + width + ".png"), fullPage: true })
    }
  }
  await page.goto(ui.url + "/#runs/android")
  return { page, ui, errors, sent, stopped, replies, button, panel, status, look }
}

test("setup is checked only on request, then the sample is a second choice", { timeout: 60000 }, async (t) => {
  register("timer")
  const { page, errors, sent, replies, button, panel, status, look } = await start(t)
  await button("Check setup").waitFor()
  await page.waitForLoadState("networkidle")
  assert.deepEqual(sent, [])
  assert.equal(await page.getByText("Check setup").count(), 1)
  replies.push(java, good, sample("pass"))
  await button("Check setup").press("Enter")
  await status("Fix this setup before running a phone.")
  assert.equal(await button("Check setup").count(), 0, "the only setup action is Check again")
  await panel.getByText("npm run android -- --install", { exact: true }).waitFor()
  assert.equal(await button("Run sample").count(), 0)
  assert(await panel.evaluate((e) => e.contains(document.activeElement)), "the keyboard stays with the result")
  const reason = panel.getByText(java.issues[0]!)
  assert(!(await reason.isVisible()))
  await panel.getByText("What the check found").press("Enter")
  await reason.waitFor()
  await look("issues")
  await button("Check again").click()
  await status("The emulator tools checked out. No phone was started.")
  await panel.getByText(/builds a small bundled app, tests it in six steps on a temporary phone, then removes both/).waitFor()
  assert.deepEqual(sent, [{}, {}])
  await look("ready")
  await button("Run sample").click()
  await status("The sample passed.")
  assert.deepEqual(sent, [{}, {}, { smoke: true }])
  assert.deepEqual(await panel.locator("ol li > span:last-child").allInnerTexts(), titles)
  assert.equal(await panel.getByRole("img", { name: "Passed" }).count(), 6)
  await look("passed")
  await button("Dismiss").click()
  await panel.getByText("The sample passed.").waitFor({ state: "detached" })
  assert.equal((await panel.innerText()).trim(), "")
  await page.waitForFunction(() => document.activeElement?.textContent === "Check setup")
  await look("dismissed")
  assert.deepEqual(errors, [])
})

test("a failed check offers a download only for missing tools and keeps every reason", { timeout: 60000 }, async (t) => {
  const { page, errors, replies, panel, status, look } = await start(t)
  const steps = panel.locator(":scope > ul > li")
  const reasons = panel.locator("details li")
  const install = panel.getByText("npm run android -- --install", { exact: true })
  const jail = "Enable private bubblewrap user, PID and network namespaces."
  const kvm = "Enable KVM and give this account read and write access to /dev/kvm."
  const python = "Install Python 3.9 or later."
  const sdk = "The Android SDK needs emulator/emulator."
  const check = async (...issues: string[]) => {
    replies.push({ ok: false, issues })
    await page.getByRole("button", { name: /^Check (setup|again)$/ }).click()
  }
  // Host permissions and Python on Linux are the operator's own steps.
  await check(jail, kvm, python)
  await panel.getByText("Install bubblewrap and allow unprivileged user namespaces").waitFor()
  await status("Fix this setup before running a phone.")
  assert.equal(await steps.count(), 3)
  assert.equal(await install.count(), 0)
  assert.deepEqual(await reasons.allTextContents(), [jail, kvm, python])

  await check(sdk, kvm)
  await panel.getByText("After the steps above, stop this server").waitFor()
  assert(await install.isVisible())
  assert.equal(await steps.count(), 1)
  assert(!(await reasons.first().isVisible()))
  await panel.getByText("What the check found").click()
  assert.deepEqual(await reasons.allTextContents(), [sdk, kvm])
  assert(await reasons.first().isVisible())
  await look("mixed")

  const hypervisor = "Use an x86_64 Android Emulator that can open KVM. Check emulator -accel-check."
  await check(hypervisor)
  await panel.getByText("The emulator cannot use hardware virtualization.").waitFor()
  assert.equal(await install.count(), 0)
  assert.deepEqual(await reasons.allTextContents(), [hypervisor])

  // A slow, broken or unknown tool keeps the server's own words in plain view.
  for (const [issue, headline] of [
    [trouble("emulator", "slow"), "The setup check did not finish."],
    [trouble("adb", "start"), "Fix this setup before running a phone."],
    ["A new kind of problem.", "Fix this setup before running a phone."],
  ] as const) {
    await check(issue)
    await panel.getByText(issue).waitFor()
    await status(headline)
    assert.equal(await install.count(), 0)
    assert.equal(await reasons.count(), 0)
  }
  assert.deepEqual(errors, [])
})

test("failed, unclear and refused samples say why and can run again", { timeout: 60000 }, async (t) => {
  const { errors, replies, button, panel, status, look } = await start(t)
  replies.push(good, sample("fail", "Step 2: Not shown.", ["pass", "fail"]),
    { ok: false, issues: [], smoke: { status: "inconclusive", reason: "Could not build the bundled sample.", seconds: 2 } },
    { error: "The sample is already running on this server. Wait for it to finish." },
    { ...java, smoke: { status: "not-run", reason: "Fix the listed issues first.", seconds: 0 } })
  await button("Check setup").click()
  await button("Run sample").click()
  await status("A phone started, but the sample failed.")
  await panel.getByText("Step 2: Not shown.").waitFor()
  assert.equal(await panel.getByRole("img", { name: "Failed" }).count(), 1)
  assert.equal(await panel.getByText("Not run", { exact: true }).count(), 4)
  await look("failed")
  await button("Run sample again").click()
  await status("The sample gave no clear result.")
  await panel.getByText("Could not build the bundled sample.").waitFor()
  await button("Run sample again").click()
  await status("The sample is already running on this server.")
  await button("Try again").click()
  await status("The sample did not run. Fix this setup first.")
  await button("Check again").waitFor()
  assert.equal(await panel.getByText(/passed|checked out/).count(), 0)
  assert.deepEqual(errors, [])
})

test("waiting can be cancelled, and leaving the page stops the request", { timeout: 60000 }, async (t) => {
  const { page, errors, sent, stopped, replies, button, panel, status, look } = await start(t)
  const ended = async (count: number) => {
    for (let i = 0; i < 40 && stopped.length < count; i++) await page.waitForTimeout(50)
  }
  await button("Check setup").click()
  await status("Checking the emulator tools…")
  assert.equal(await button("Check setup").count(), 0)
  await button("Cancel").click()
  await page.waitForFunction(() => document.activeElement?.textContent === "Check setup")
  replies.push(good)
  await button("Check setup").click()
  await button("Run sample").click()
  await status("Building and running the sample…")
  await panel.getByText(/This can take several minutes\. Leaving this page stops it\. 0:0[1-9] elapsed\./).waitFor()
  await look("waiting")
  await button("Cancel").click()
  await status("Sample cancelled. Workbench is stopping it and removing its files.")
  await ended(2)
  assert.deepEqual(stopped, [{}, { smoke: true }])
  await button("Run sample again").click()
  await status("Building and running the sample…")
  await page.evaluate(() => { location.hash = "#runs" })
  await panel.waitFor({ state: "detached" })
  await ended(3)
  assert.equal(stopped.length, 3)
  assert.equal(sent.length, 4)
  assert.deepEqual(errors, [])
})

test("each phase shows when it starts, and a broken response never passes", { timeout: 60000 }, async (t) => {
  const { page, errors, replies, button, panel, status, look } = await start(t)
  const phone = createServer()
  phone.listen(0, "127.0.0.1")
  await once(phone, "listening")
  t.after(() => { phone.closeAllConnections(); phone.close() })
  const address = "http://127.0.0.1:" + (phone.address() as AddressInfo).port
  const event = (data: object) => Buffer.from("data: " + JSON.stringify(data) + "\n\n")
  async function begin(name: string) {
    replies.push(address)
    const request = once(phone, "request") as Promise<[IncomingMessage, ServerResponse]>
    await button(name).click()
    const [req, res] = await request
    assert.equal(req.headers.accept, "text/event-stream")
    await status("Building and running the sample…")
    res.writeHead(200, { "Content-Type": "text/event-stream" })
    res.write(event({ progress: "Building the bundled sample" }))
    await status("Building the bundled sample…")
    return res
  }
  replies.push(good)
  await button("Check setup").click()
  const res = await begin("Run sample")
  await panel.getByText(/0:0[2-9] elapsed\./).waitFor()
  // A phase can arrive in pieces, even within one character.
  const step = event({ progress: "Step 4 of 6 · " + titles[3] })
  const cut = step.indexOf("·") + 1
  await button("Cancel").focus()
  res.write(step.subarray(0, cut))
  await page.waitForTimeout(50)
  await status("Building the bundled sample…")
  res.write(step.subarray(cut))
  await status("Step 4 of 6 · " + titles[3] + "…")
  assert.equal(await page.evaluate(() => document.activeElement?.textContent), "Cancel")
  assert.equal(await panel.getByText(/0:0[01] elapsed\./).count(), 0, "a phase does not restart the clock")
  await look("phase")
  await page.evaluate(() => (document.activeElement as HTMLElement).blur())
  res.write(event({ progress: "Step 5 of 6 · " + titles[4] }))
  await status("Step 5 of 6 · " + titles[4] + "…")
  assert(await page.evaluate(() => document.activeElement === document.body), "a phase never takes the focus")
  res.end(event({ result: sample("pass") }))
  await status("The sample passed.")

  ;(await begin("Run sample again")).end()
  await status("Workbench stopped answering.")
  ;(await begin("Try again")).destroy()
  await status("Workbench stopped answering.")
  ;(await begin("Try again")).end("data: incomplete secret text\n\n")
  await status("Workbench stopped answering.")
  assert.equal(await panel.getByText(/secret text/).count(), 0)
  ;(await begin("Try again")).end(event({ result: { ok: true } }))
  await status("Workbench stopped answering.")
  ;(await begin("Try again")).end(event({ result: { ok: true, smoke: { status: "pass", steps: [] } } }))
  await status("Workbench stopped answering.")
  assert.equal(await panel.getByText(/passed/).count(), 0)
  const cancelled = await begin("Try again")
  const closed = once(cancelled, "close")
  await button("Cancel").click()
  await status("Sample cancelled.")
  await closed
  const left = await begin("Run sample again")
  const stopped = once(left, "close")
  await page.evaluate(() => { location.hash = "#runs" })
  await stopped
  assert.deepEqual(errors, [])
})

test("a Mac has the same flow, and a host that is off offers no check", { timeout: 60000 }, async (t) => {
  await t.test("Apple Silicon", async (t) => {
    const { page, replies, button, panel, status, look } = await start(t, { id: "macos-hvf", enabled: true })
    // The real reasons for a Mac without tools. With no files there is nothing to start.
    const { issues } = await runReadiness(macos, { sdk: join(temp, "no-sdk"), java: "", pythons: [] })
    assert(issues.length > 3)
    replies.push({ ok: false, issues }, good)
    await button("Check setup").click()
    await panel.getByText("npm run android -- --install", { exact: true }).waitFor()
    assert.equal(await panel.locator(":scope > ul").count(), 0, "every reason is a missing tool")
    assert.deepEqual(await panel.locator("details li").allTextContents(), issues)
    await panel.getByText("What the check found").click()
    await look("mac-missing")
    await button("Check again").click()
    await status("The emulator tools checked out. No phone was started.")
    await button("Run sample").waitFor()
    assert.equal(await page.getByText(/without a Linux sandbox/).count(), 1)
    await look("mac")
  })
  for (const host of [{ id: "macos-hvf", enabled: false }, { id: "linux-kvm", enabled: false }, { id: "unsupported", enabled: false }] as const)
    await t.test(host.id + " off", async (t) => {
      const { page, sent, button } = await start(t, host)
      await page.locator(".phone-host").waitFor()
      assert.equal(await button("Check setup").count(), 0)
      assert.deepEqual(sent, [])
    })
})
