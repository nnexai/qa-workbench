import { simulatedPhoneSuite } from "./phone-suite-fixture.ts"
import { clear, register } from "./android-apps-fixture.ts"
import { link } from "./suite-history-fixture.ts"
import { temp } from "./support.ts"
import { accessible, fits } from "./web-checks.ts"
import assert from "node:assert/strict"
import { randomUUID } from "node:crypto"
import { mkdirSync, readFileSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { beforeEach, test, type TestContext } from "node:test"
import axe from "axe-core"
import { phoneDir, phoneResult } from "../src/android/evidence.ts"
import { androidList, configFile, configured } from "../src/android/registry.ts"
import { bindStaging } from "../src/android/staging.ts"
import type { StageProof } from "../src/android/staging-spec.ts"
import { launch } from "../src/browser.ts"
import { saveConfig, write } from "../src/local.ts"
import { configSchema } from "../src/model.ts"
import { serve } from "../src/server.ts"
import { execute } from "../src/verify/jobs.ts"
import { previewVerification } from "../src/verify/plan.ts"
import { finishRecord, forget, latestRecords, startRecord } from "../src/verify/records.ts"
import { proofFolder, totals, type Verification } from "../src/verify/result.ts"
import { capture } from "../src/verify/repeat.ts"
import { hash } from "../src/work/projects.ts"

simulatedPhoneSuite()

const site = "https://demo.example"
const auth = "https://auth.example"
const state = { path: "/state", pointer: "/orders", equals: 1 }
const cleanup = { path: "/release", verify: { ...state, equals: 0 } }
const reads = { routes: [{ method: "GET", path: "/catalog", query: ["page"], limit: 3 }] }
const changes = {
  routes: [
    ...reads.routes,
    { method: "POST", path: "/orders", body: "json", fields: ["label", "count"], bearer: true },
    { origin: auth, method: "POST", path: "/token", body: "form", fields: ["code"], required: false, limit: 2 },
  ],
  verify: state, cleanup,
}
function staged(name: string, policy: object, steps = 2) {
  register(name, { steps })
  const staging = bindStaging({ environment: "demo", staging: { format: "qa.android.staging/v1", ...policy } })
  write(configFile(name), { ...configured(name), staging })
}
beforeEach(() => {
  clear()
  for (const { id } of latestRecords(500)) forget(id)
  saveConfig(configSchema.parse({ environments: {
    demo: { url: site, agentCommitPaths: ["/orders", "/release"], commitOrigins: [auth], screenshots: true },
  } }))
})

type Outcome = Partial<Pick<StageProof, "blocked" | "errors" | "verification" | "cleanup" | "traffic" | "problem">>
// A stored report with a real receipt and a reusable selection. No phone runs.
async function report(name: string, marks: ("pass" | "fail")[], outcome: Outcome = {}, previous?: Verification) {
  const input = { format: "qa.verify/v1", android: name }
  const preview = await previewVerification(input)
  const plan = androidList().journeys.find((j) => j.name === name)!
  const id = randomUUID(), started = new Date().toISOString(), run = randomUUID()
  mkdirSync(phoneDir(id), { recursive: true })
  const { target } = phoneResult(id, plan, {
    observations: marks.map((status, index) => ({
      index, title: plan.steps[index]!.title, status, reason: status === "pass" ? "Observed control." : "The control did not appear.",
    })),
    staging: {
      ...plan.staging!, run, blocked: 0, errors: 0, traffic: plan.staging!.policy.routes.map((r) => ({ received: Number(r.required), delivered: Number(r.required) })),
      verification: plan.staging!.policy.verify ? "matched" : "not requested",
      cleanup: plan.staging!.policy.cleanup ? "verified" : "not requested", ...outcome,
    },
  }, proofFolder(0))
  const result: Verification = {
    format: "qa.verification/v1", id, started, title: target.title, stamp: preview.stamp, ended: new Date().toISOString(),
    previous: previous && link(previous), ...totals([target]), items: [target],
  }
  startRecord({ id, started, title: result.title, stamp: result.stamp,
    targets: [{ kind: "android", id: name, title: target.title, phase: "measured" }] }, capture(id, input, preview))
  finishRecord(id, result)
  return { id, run, result }
}

async function start(t: TestContext) {
  const ui = await serve(0)
  t.after(() => ui.close())
  const browser = await launch()
  t.after(() => browser.close())
  const page = await browser.newPage({ viewport: { width: 1280, height: 850 }, acceptDownloads: true })
  page.setDefaultTimeout(9000)
  const errors: string[] = []
  page.on("pageerror", (e) => errors.push(e.message))
  // Nothing here may start a phone. Keep each request and refuse it.
  const starts: any[] = []
  await page.route("**/api/verify/start", (route) => {
    starts.push(route.request().postDataJSON())
    return route.fulfill({ status: 400, json: { error: "Refused by this test." } })
  })
  // Set QA_TEST_SHOTS to keep images for a visual review.
  async function look(name: string) {
    await page.evaluate(axe.source)
    await fits(page)
    for (const width of [1280, 360]) {
      await page.setViewportSize({ width, height: 850 })
      await accessible(page)
      await page.screenshot({ path: join(process.env.QA_TEST_SHOTS ?? temp, name + "-" + width + ".png"), fullPage: true })
    }
    await page.setViewportSize({ width: 1280, height: 850 })
  }
  const open = async (path: string) => { await page.goto("about:blank"); await page.goto(ui.url + "/" + path) }
  const button = (name: string) => page.getByRole("button", { name, exact: true })
  const allow = page.getByRole("checkbox", { name: /for one run/ })
  const refused = () => page.getByRole("alert").getByText("Refused by this test.").waitFor()
  return { page, look, open, button, allow, starts, refused, errors, base: ui.url }
}

test("a staging journey shows its exact access and needs a new approval for each start", { timeout: 60000 }, async (t) => {
  staged("orders", changes)
  register("plain")
  const { page, look, open, button, allow, starts, refused, errors } = await start(t)
  await open("#runs/android/orders")
  const review = page.getByRole("group", { name: "Staging access on demo" })
  const text = (await review.innerText()).replace(/\s+/g, " ")
  assert.match(text, /https:\/\/demo\.example Port 18766 on the phone GET \/catalog Required · up to 3 requests · query: page/)
  assert.match(text, /POST \/orders Required · up to 1 request · JSON: label, count May send the app’s Bearer credentials/)
  assert.match(text, /https:\/\/auth\.example Port 18767 on the phone POST \/token Optional · up to 2 requests · form: code/)
  assert.match(text, /GET \/state after the steps and expects \/orders to be 1/)
  assert.match(text, /POST \/release, then expects \/orders to be 0 at GET \/state/)
  assert.match(text, /Screenshots Off\..*synthetic data only/i)
  assert.equal(await page.getByText(/Offline emulator/).count(), 0)
  // The offline editor cannot copy it.
  assert.equal(await page.getByRole("link", { name: /New journey/ }).count(), 0)
  const run = button("Run journey")
  assert(await run.isDisabled())
  await look("staging-review")
  await allow.check()
  assert(await run.isEnabled())
  // An edit withdraws it at once, and the new preview does not restore it.
  await page.getByLabel(/Report title/).fill("Build 7")
  assert(!(await allow.isChecked()))
  await page.waitForFunction(() => !document.querySelector<HTMLInputElement>("[data-approval]")!.disabled)
  assert(await run.isDisabled())
  await allow.check()
  // Refreshing gives the same stamp, but it is a different review.
  const again = page.waitForResponse("**/api/verify/plan")
  await button("Refresh build").click()
  await again
  await page.waitForFunction(() => !document.querySelector<HTMLInputElement>("[data-approval]")!.disabled)
  assert(!(await allow.isChecked()))
  await allow.check()
  await run.click()
  await refused()
  const input = { format: "qa.verify/v1", android: "orders", title: "Build 7" }
  const { stamp } = await previewVerification(input)
  assert.deepEqual(starts, [{ input, expect: stamp, allowCommit: true }])
  assert(!(await allow.isChecked()))
  // The local API needs the same two values. Neither alone starts anything.
  await assert.rejects(execute({ input, expect: stamp }), /staging changes/)
  await assert.rejects(execute({ input, allowCommit: true }), /staging changes/)
  assert.equal(latestRecords().length, 0)
  assert.deepEqual(errors, [])
})

test("a long policy folds its route details while changes and exact WebView targets stay visible", { timeout: 60000 }, async (t) => {
  staged("desk", { ...changes, routes: [
    ...changes.routes, { method: "GET", path: "/terms", expectStatus: 404 }, { method: "GET", path: "/availability" },
  ] })
  const app = configured("desk")
  app.journey.steps[0] = { action: "webTap", title: "Choose a desk", id: "reserve", path: "/catalog" }
  write(configFile("desk"), app)
  const { page, open, look, allow, button } = await start(t)
  await open("#runs/android/desk")
  const review = page.getByRole("group", { name: "Staging access on demo" })
  const summary = review.getByText("Review 4 routes · 1 POST · 1 with Bearer credentials · 1 with an expected status")
  await summary.waitFor()
  await page.getByText(/WebView https:\/\/demo\.example\/catalog#reserve/).waitFor()
  const terms = review.getByText("/terms", { exact: true })
  assert.equal(await terms.count(), 1)
  assert.ok(await terms.isHidden())
  const approval = page.getByRole("region", { name: "Staging approval" })
  assert.match(await approval.innerText(), /POST demo\.example\/orders\s+POST auth\.example\/token · up to 2\s+POST demo\.example\/release · cleanup/)
  const run = button("Run journey")
  assert.ok(await run.isDisabled())
  await look("staging-compact")
  await summary.press("Enter")
  await terms.waitFor()
  await review.getByText("Required · up to 1 request · expects HTTP 404 every time").waitFor()
  await summary.press("Enter")
  assert.ok(await terms.isHidden())
  assert.ok(await run.isDisabled())
  await allow.check()
  assert.ok(await run.isEnabled())
})

test("reads need no approval, and Apps tells offline, guest and staging journeys apart", { timeout: 60000 }, async (t) => {
  staged("browse", { ...reads, screenshots: true })
  register("inbox", { guest: { environment: "demo", source: "message", host: "demo.example", binding: hash("guest") } })
  const { page, look, open, button, allow, starts, refused, errors } = await start(t)
  await open("#runs/android")
  const row = page.getByRole("link", { name: /^com\.example\.timekeeper/ })
  assert.match(await row.innerText(), /2 journeys · Staging/)
  // Neither of these can be copied by the offline editor.
  assert.equal(await page.getByRole("link", { name: "New Android journey" }).count(), 0)
  register("plain")
  await open("#runs/android/com.example.timekeeper")
  await page.getByRole("link", { name: "New journey", exact: true }).waitFor()
  const list = await page.locator(".phone-journeys").innerText()
  assert.match(list, /browse · 2 steps · Staging · demo/)
  assert.match(list, /inbox · 5 steps · Guest API/)
  assert.match(list, /plain · 5 steps\n/)
  await look("staging-app")
  await open("#runs/android/browse")
  await page.getByText("No approval needed").waitFor()
  await page.getByText("On. Each step’s screen is saved in the report.").waitFor()
  assert.equal(await allow.count(), 0)
  await button("Run journey").click()
  await refused()
  await open("#runs/android/plain")
  await page.getByText(/Offline emulator/).waitFor()
  await button("Run journey").click()
  await refused()
  // The backend refuses an approval that nothing needs, so it is never sent.
  assert.deepEqual(starts.map((s) => Object.keys(s)), [["input", "expect"], ["input", "expect"]])
  assert.deepEqual(errors, [])
})

test("a suite and a loaded request ask once per start and never save the approval", { timeout: 60000 }, async (t) => {
  staged("orders", changes)
  staged("returns", { ...changes, verify: undefined })
  staged("browse", reads)
  const { page, look, open, button, allow, starts, refused, errors } = await start(t)
  await open("#runs/suite/android=orders,returns,browse")
  const box = page.getByRole("region", { name: "Staging approval" })
  await box.waitFor()
  assert.deepEqual(await box.locator("li > b").allInnerTexts(), ["orders", "returns"])
  assert.match(await box.innerText(), /POST demo\.example\/orders\s+POST auth\.example\/token · up to 2\s+POST demo\.example\/release · cleanup/)
  await look("staging-suite")
  const run = button("Run in background")
  assert(await run.isDisabled())
  await allow.check()
  const event = page.waitForEvent("download")
  await button("Download selection").click()
  const file = await (await event).path()
  assert.doesNotMatch(readFileSync(file, "utf8"), /allowCommit/)
  assert.doesNotMatch(await page.evaluate(() => JSON.stringify([{ ...sessionStorage }, { ...localStorage }])), /allowCommit|approv/)
  await run.click()
  await refused()
  assert(!(await allow.isChecked()) && await run.isDisabled())
  await allow.check()
  await button("Refresh preview").click()
  await button("Refresh preview").waitFor({ state: "detached" })
  assert(!(await allow.isChecked()))
  // Going back to the selection and forward again is a new review.
  await allow.check()
  await button("Change selection").click()
  await page.getByLabel(/Report title/).fill("Release 7")
  await button("Review suite").click()
  await box.waitFor()
  assert(!(await allow.isChecked()))

  await open("#projects/verify")
  await button("Load request").waitFor()
  await page.getByLabel("Request JSON file").setInputFiles(file)
  await page.getByText("Approve the staging changes above to start.").waitFor()
  assert(await button("Run verification").isDisabled())
  await look("staging-request")
  await allow.check()
  await button("Run verification").click()
  await refused()
  assert(!(await allow.isChecked()))
  const { stamp } = await previewVerification(JSON.parse(readFileSync(file, "utf8")))
  assert.equal(starts.length, 2)
  for (const sent of starts) {
    assert.deepEqual([sent.expect, sent.allowCommit], [stamp, true])
    assert.doesNotMatch(JSON.stringify(sent.input), /allowCommit/)
  }
  assert.deepEqual(errors, [])
})

test("a report shows what reached staging, and its repeat asks again", { timeout: 60000 }, async (t) => {
  staged("orders", changes)
  const { id, run } = await report("orders", ["pass", "pass"])
  const { page, look, open, button, allow, starts, refused, errors } = await start(t)
  await open("#runs/report/" + id)
  const outcome = page.getByRole("region", { name: "Staging result on demo" })
  const text = (await outcome.innerText()).replace(/\s+/g, " ")
  assert.match(text, /Requests 2 of 2 delivered Backend check Matched · \/orders is 1 Cleanup Confirmed on the backend/)
  assert.equal(await page.getByText(/First staging problem/).count(), 0)
  await outcome.getByText("Requests by route").click()
  await outcome.getByText("Optional, not sent · limit 2").waitFor()
  await outcome.getByText(run).waitFor()
  await page.getByText(/Result verified · screenshots off/).waitFor()
  assert.equal(await page.getByText(/0 screenshots|could not be verified/).count(), 0)
  await look("staging-passed")
  await button("Run again").click()
  const dialog = page.getByRole("dialog")
  const go = dialog.getByRole("button", { name: "Start run" })
  assert(await go.isDisabled())
  // The dialog opens at its start, not at the approval below the review.
  assert(!(await allow.evaluate((el) => el === document.activeElement)))
  assert.equal(await dialog.evaluate((el) => el.scrollTop), 0)
  await look("staging-repeat")
  await allow.check()
  await dialog.getByRole("button", { name: "Cancel" }).click()
  await button("Run again").click()
  assert(!(await allow.isChecked()))
  await allow.check()
  await go.click()
  await refused()
  assert(!(await allow.isChecked()) && await go.isDisabled())
  const [sent] = starts
  assert.deepEqual([sent.repeat, sent.allowCommit, /^[0-9a-f]{64}$/.test(sent.expect), "input" in sent], [id, true, true, false])
  assert.deepEqual(errors, [])
})

test("refused traffic, hidden screens and unconfirmed cleanup stay visible with a way to recover", { timeout: 60000 }, async (t) => {
  staged("orders", changes)
  const none = { received: 0, delivered: 0 }
  const failed = await report("orders", ["pass", "fail"], {
    blocked: 2, errors: 1, verification: "not run", cleanup: "unconfirmed",
    traffic: [{ received: 2, delivered: 1 }, none, none], problem: { kind: "query", route: 0 },
  })
  const wrong = await report("orders", ["pass", "pass"], { verification: "mismatch" })
  const { page, look, open, button, errors } = await start(t)
  await open("#runs/report/" + failed.id)
  const outcome = page.getByRole("region", { name: "Staging result on demo" })
  const text = (await outcome.innerText()).replace(/\s+/g, " ")
  assert.match(text, /1 of 2 delivered · 2 blocked · 1 failed · 1 required route not completed/)
  await outcome.getByRole("note").getByText(/^First staging problem · GET \/catalog had a query key that is unlisted/).waitFor()
  assert.equal(await page.getByText(/^First staging problem/).count(), 1)
  assert.match(text, /Not run\. Every step and request has to succeed first/)
  assert.match(text, /Test data may remain on demo\.example/)
  await outcome.getByText("qa android cleanup " + failed.run + " --plan", { exact: true }).waitFor()
  await outcome.getByText("qa android cleanup " + failed.run + " --expect STAMP --allow-commit", { exact: true }).waitFor()
  assert.equal(await page.getByText(failed.run + " --plan").count(), 1)
  // The failed step leads even though its screen was hidden on purpose.
  assert.match(await page.locator(".verify-lead").innerText(), /2\. [\s\S]*The control did not appear\.[\s\S]*Screenshots are off/)
  assert.equal(await page.getByRole("link", { name: "Open screenshot" }).count(), 0)
  assert.doesNotMatch(await button("Run again").getAttribute("class") ?? "", /primary/)
  await look("staging-unconfirmed")
  await button("Run again").click()
  await page.getByRole("dialog").getByText(/Cleanup after this report is unconfirmed/).waitFor()
  // Two runs without screens still compare by outcome.
  const repeated = await report("orders", ["pass", "pass"], {}, failed.result)
  await open("#runs/phone-diff/" + repeated.id + "/android-orders")
  await page.getByText(/Neither run kept screenshots/).waitFor()
  await page.getByText("1 of 2 with a changed outcome.").waitFor()
  await look("staging-compare")
  await open("#runs/report/" + wrong.id)
  await page.getByText("Did not match. Expected /orders to be 1").waitFor()
  assert.match(await button("Run again").getAttribute("class") ?? "", /primary/)
  // Lost evidence is still reported as lost, not as hidden.
  writeFileSync(join(phoneDir(wrong.id), "receipt.json"), "{}")
  await button("Recheck evidence").click()
  await page.getByText(/Android evidence is missing or changed/).waitFor()
  assert.equal(await page.getByText(/screenshots off/).count(), 0)
  assert.deepEqual(errors, [])
})

test("an expected rejection is visible before a run and beside its route afterwards", { timeout: 60000 }, async (t) => {
  staged("declined", { ...changes, routes: [changes.routes[0], { ...changes.routes[1], expectStatus: 409 }] })
  const passed = await report("declined", ["pass", "pass"])
  const surprised = await report("declined", ["pass", "pass"], {
    errors: 1, verification: "not run", traffic: [{ received: 1, delivered: 1 }, { received: 1, delivered: 0 }],
    problem: { kind: "status", route: 1, status: 200 },
  })
  assert.deepEqual([passed.result.verdict, surprised.result.verdict], ["pass", "inconclusive"])
  const { page, look, open, errors } = await start(t)
  await open("#runs/android/declined")
  const review = page.getByRole("group", { name: "Staging access on demo" })
  assert.match((await review.innerText()).replace(/\s+/g, " "),
    /GET \/catalog Required · up to 3 requests · query: page POST \/orders Required · up to 1 request · expects HTTP 409 every time · JSON/)
  await look("staging-expected-review")
  const outcome = page.getByRole("region", { name: "Staging result on demo" })
  await open("#runs/report/" + passed.id)
  await outcome.getByText("Requests by route").click()
  await outcome.getByText("1 of 1 delivered · limit 3", { exact: true }).waitFor()
  await outcome.getByText("1 of 1 delivered · expected HTTP 409 · limit 1", { exact: true }).waitFor()
  await look("staging-expected-result")
  await open("#runs/report/" + surprised.id)
  await outcome.getByText(/POST \/orders returned HTTP 200, but this route expects exactly HTTP 409 on every call/).waitFor()
  await outcome.getByText("Requests by route").click()
  await outcome.getByText("0 of 1 delivered · expected HTTP 409 · limit 1", { exact: true }).waitFor()
  assert.deepEqual(errors, [])
})
