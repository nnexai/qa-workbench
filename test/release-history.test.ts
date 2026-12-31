import { temp } from "./support.ts"
import assert from "node:assert/strict"
import { execFile } from "node:child_process"
import { randomUUID } from "node:crypto"
import { once } from "node:events"
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { createServer } from "node:http"
import { join } from "node:path"
import { DatabaseSync } from "node:sqlite"
import { test, type TestContext } from "node:test"
import axe from "axe-core"
import { PNG } from "pngjs"
import { phoneDir, phoneResult } from "../src/android/evidence.ts"
import { emulatorId } from "../src/android/emulator/profile.ts"
import type { AndroidPlan } from "../src/android/registry.ts"
import { journeySchema, stepTitle } from "../src/android/spec.ts"
import { launch } from "../src/browser.ts"
import { storeTest } from "../src/collections.ts"
import { configDir, init, removeCase, root, runPath, saveConfig, write } from "../src/local.ts"
import { editMarker } from "../src/marker.ts"
import { configSchema } from "../src/model.ts"
import { frozen, plan } from "../src/plan.ts"
import { history as runs } from "../src/run.ts"
import { serve } from "../src/server.ts"
import { execute } from "../src/verify/jobs.ts"
import { finishRecord, forget, latestRecords, startRecord, updateRecord } from "../src/verify/records.ts"
import { historySubjects, releaseHistory } from "../src/verify/release-history.ts"
import { totals, type Target } from "../src/verify/result.ts"
import type { Progress } from "../src/verify/run.ts"
import { workDir } from "../src/work/artifacts.ts"
import { hash } from "../src/work/projects.ts"
import { accessible, fits } from "./web-checks.ts"

init()
const read = (id: string) => releaseHistory({ kind: "environment", id })
const byId = (h: ReturnType<typeof releaseHistory>, id: string) => h.tests.find((t) => t.id === id)!

async function website(t: TestContext, name: string) {
  const state: Record<string, unknown> = {}
  const calls: string[] = []
  const site = createServer((req, res) => {
    calls.push(req.url!)
    res.setHeader("Content-Type", "application/json")
    res.end(JSON.stringify(state))
  })
  site.listen(0, "127.0.0.1")
  await once(site, "listening")
  t.after(() => {
    site.closeAllConnections()
    site.close()
  })
  const address = site.address()
  assert(address && typeof address !== "string")
  const url = "http://127.0.0.1:" + address.port + "/state"
  saveConfig(configSchema.parse({ environments: { [name]: { url } } }))
  async function save(id: string, title = id) {
    const p = await plan({
      target: name,
      goal: "Check " + id,
      probes: [{ id, title, read: { source: "entry", op: "equals", path: "/" + id, value: true } }],
      responseOnly: true,
      usePi: false,
    })
    storeTest([id, frozen(p), p.revision])
  }
  async function deploy(values: Record<string, boolean>, title?: string, tests?: string[]) {
    Object.assign(state, values)
    const { result } = await execute({ input: { format: "qa.verify/v1", environment: name, title, tests } })
    return result
  }
  return { state, calls, url, save, deploy }
}

const steps = [
  { action: "tap", label: "Start" },
  { action: "visible", label: "Welcome" },
  { action: "visible", label: "Ready" },
]
const journeyOf = (extra: object[] = []) =>
  journeySchema.parse({ title: "First launch", package: "com.example.app", steps: [...steps, ...extra] })
function phonePlan(version: string, journey = journeyOf()): AndroidPlan {
  const emulator = emulatorId()
  return {
    ...(emulator && { emulator }),
    name: "first-launch",
    title: journey.title,
    package: journey.package,
    version,
    sha256: hash("apk " + version),
    size: 100,
    identity: hash(JSON.stringify(journey)),
    steps: journey.steps.map((step) => ({ action: step.action, title: stepTitle(step) })),
  }
}
// Use the real receipt, screenshots and ledger. Only the emulator is absent.
function phoneReport(app: AndroidPlan, passed: number, title = "Phone") {
  const id = randomUUID()
  mkdirSync(phoneDir(id), { recursive: true })
  const image = PNG.sync.write(new PNG({ width: 540, height: 1140 }))
  const observations = app.steps.slice(0, passed + 1).map((step, index) => {
    const file = String(index + 1).padStart(2, "0") + ".png"
    writeFileSync(join(phoneDir(id), file), image)
    const status = index < passed ? ("pass" as const) : ("fail" as const)
    return { index, title: step.title, status, reason: status === "pass" ? "Observed." : "Not visible.", image: file }
  })
  const p: Progress = {
    id,
    started: new Date().toISOString(),
    title,
    stamp: hash(id),
    targets: [{ kind: "android", id: app.name, title: app.title, phase: "running" }],
  }
  startRecord(p)
  const { target } = phoneResult(id, app, { observations }, "proof/01/")
  p.targets[0]!.phase = "measured"
  updateRecord(p)
  const items: Target[] = [JSON.parse(JSON.stringify(target))]
  finishRecord(id, {
    format: "qa.verification/v1",
    id,
    title,
    stamp: p.stamp,
    started: p.started,
    ended: new Date().toISOString(),
    ...totals(items),
    items,
  })
  return id
}
function interrupted(kind: "environment" | "android", id: string, title: string) {
  const p: Progress = {
    id: randomUUID(),
    started: new Date().toISOString(),
    title,
    stamp: hash(randomUUID()),
    targets: [{ kind, id, title, phase: "running" }],
  }
  startRecord(p)
  finishRecord(p.id, undefined, "Stopped while reading " + temp + "/private")
  return p.id
}

test("website history compares only matching definitions with evidence that still holds", { timeout: 60000 }, async (t) => {
  const { save, deploy, calls } = await website(t, "stage")
  for (const id of ["cart", "login", "flaky", "legacy", "edited", "extra"]) await save(id)
  const base = { cart: true, login: false, flaky: true, legacy: false, edited: true, extra: true }
  const first = await deploy(base, "Release 1")
  let h = read("stage")
  assert.equal(h.answer, "failing")
  assert.deepEqual(h.count, { ...h.count, unmatched: 2, first: 4, regressed: 0, recovered: 0, steady: 0 })
  assert.equal(h.reports[0]!.compared, 0)
  await deploy({ flaky: false }, "Release 2")
  assert.equal(byId(read("stage"), "flaky").state, "regressed")
  await deploy({ flaky: true }, "Release 3")
  // One break and one fix is an ordinary release cycle.
  assert.equal(byId(read("stage"), "flaky").state, "recovered")
  const fourth = await deploy({ flaky: false }, "Release 4")
  await save("edited", "Changed expectation")
  const five = ["cart", "login", "flaky", "legacy", "edited"]
  const last = await deploy({ cart: false, login: true, flaky: true, edited: false }, "Release 5", five)
  const visits = calls.length
  const recorded = runs().length
  h = read("stage")
  assert.equal(h.answer, "regressed")
  const state = () => Object.fromEntries(read("stage").tests.map((t) => [t.id, t.state]))
  assert.deepEqual(state(), {
    cart: "regressed",
    legacy: "failing",
    edited: "unmatched",
    flaky: "unreliable",
    extra: "absent",
    login: "recovered",
  })
  assert.deepEqual(h.tests.map((t) => t.state), ["regressed", "failing", "unmatched", "unreliable", "absent", "recovered"])
  const run = (report: typeof last, id: string) => report.items[0]!.rows.find((r) => r.id === id)!.run!
  assert.equal(byId(h, "cart").before?.run, run(fourth, "cart"))
  assert.equal(byId(h, "cart").points[0]!.run, run(last, "cart"))
  assert.equal(byId(h, "legacy").failingSince?.report, first.id)
  assert.equal(byId(h, "legacy").lastPass, undefined)
  assert.equal(byId(h, "flaky").changes, 4)
  assert.deepEqual(byId(h, "edited").points.map((p) => p.comparable), [true, false, false, false, false])
  assert.equal(byId(h, "extra").before?.outcome, "pass")
  assert.deepEqual(h.affected, ["cart", "legacy", "edited", "flaky", "extra"])
  const [newest, prior] = h.reports
  assert.deepEqual(newest!.regressed, ["cart"])
  assert.deepEqual(newest!.recovered, ["login"])
  assert.deepEqual(newest!.changed, ["edited"])
  assert.deepEqual(newest!.omitted, ["extra"])
  assert.deepEqual(prior!.regressed, ["flaky"])

  // A withdrawn expectation is neither a regression nor a recovery.
  editMarker({ id: run(last, "cart"), correction: { reason: "wrong-expectation" } })
  assert.equal(byId(read("stage"), "cart").state, "gap")
  assert.match(byId(read("stage"), "cart").points[0]!.reason!, /withdrawn/)
  assert.equal(read("stage").answer, "failing")
  editMarker({ id: run(last, "cart"), correction: null })

  // Altered or missing evidence cannot serve as a baseline.
  const findings = join(runPath(run(fourth, "cart")), "findings.json")
  const original = readFileSync(findings, "utf8")
  writeFileSync(findings, original.replace('"pass"', '"fail"'))
  h = read("stage")
  assert.equal(byId(h, "cart").points[1]!.outcome, "gap")
  assert.equal(byId(h, "cart").points[1]!.recorded, "pass")
  assert.equal(byId(h, "cart").before?.report, h.reports[2]!.id)
  assert.equal(h.reports[1]!.unverified, 1)
  writeFileSync(findings, original)
  rmSync(runPath(run(last, "login")), { recursive: true })
  assert.equal(byId(read("stage"), "login").state, "gap")
  assert.equal(read("stage").count.recovered, 0)

  // The current saved definition is separate from the recorded comparison.
  assert.equal(byId(h, "cart").saved, "current")
  await save("cart", "New cart expectation")
  assert.equal(byId(read("stage"), "cart").saved, "changed")
  assert.equal(byId(read("stage"), "cart").state, "regressed")
  assert.deepEqual(read("stage").edited, ["cart"])
  await save("brand-new")
  assert.deepEqual(read("stage").unchecked, ["brand-new"])
  assert(read("stage").affected.includes("brand-new"))
  removeCase("extra")
  assert.equal(byId(read("stage"), "extra").state, "retired")
  removeCase("legacy")
  assert.equal(byId(read("stage"), "legacy").saved, "removed")
  assert.equal(read("stage").affected.includes("legacy"), false)

  // A newer attempt with no result must not hide behind the older answer.
  const broken = interrupted("environment", "stage", "Release 6")
  h = read("stage")
  assert.equal(h.attempt?.id, broken)
  assert.equal(h.latest, last.id)
  assert.equal(h.reports[0]!.phase, "interrupted")
  assert.equal(JSON.stringify(h).includes(temp), false)

  // A changed ledger entry is named, never compared.
  const db = new DatabaseSync(join(workDir, "verifications.sqlite"))
  db.prepare("UPDATE verification SET result=replace(result,'fail','pass') WHERE id=?").run(fourth.id)
  db.close()
  h = read("stage")
  assert.match(h.reports.find((r) => r.id === fourth.id)!.issue!, /changed since completion/)
  assert.equal(byId(h, "cart").points.some((p) => p.report === fourth.id), false)
  forget(last.id)
  assert.equal(read("stage").latest, fourth.id)
  assert.equal(read("stage").answer, "unknown")

  assert.equal(calls.length, visits)
  assert.equal(runs().length, recorded - 1)
  const cli = (...args: string[]) =>
    new Promise<{ status: unknown; data: any }>((resolve) =>
      execFile(process.execPath, [join(root, "src/cli.ts"), "verify", "--history", ...args, "--json"], (error, stdout) =>
        resolve({ status: error?.code ?? 0, data: JSON.parse(stdout) }),
      ),
    )
  const [one, all, both, mixed] = await Promise.all([
    cli("--environment", "stage"),
    cli(),
    cli("--environment", "stage", "--android", "app"),
    cli("--environment", "stage", "--plan"),
  ])
  assert.deepEqual(one, { status: 0, data: JSON.parse(JSON.stringify(read("stage"))) })
  assert.equal(all.data.subjects[0].id, "stage")
  assert.equal(both.status, 2)
  assert.equal(mixed.status, 2)
})

test("Android history separates a new build, the same APK and a changed journey", () => {
  const phone = () => releaseHistory({ kind: "android", id: "first-launch" })
  phoneReport(phonePlan("1.0"), 3)
  assert.equal(phone().answer, "unknown")
  assert.equal(phone().configured, false)
  phoneReport(phonePlan("1.1"), 1)
  let h = phone()
  assert.deepEqual(h.tests.map((t) => [t.id, t.state]), [["step-02", "regressed"], ["step-03", "gap"], ["step-01", "steady"]])
  assert.equal(h.reports[0]!.build?.same, false)
  assert.equal(h.answer, "regressed")
  // The same file with another result is unstable. Its code did not change.
  phoneReport(phonePlan("1.1"), 3)
  h = phone()
  assert.equal(byId(h, "step-02").state, "unreliable")
  assert.equal(byId(h, "step-03").state, "steady")
  assert.equal(h.reports[0]!.build?.same, true)
  assert.equal(h.answer, "unreliable")
  const fixed = phoneReport(phonePlan("1.2"), 3)
  assert.equal(phone().answer, "clear")

  const next = phonePlan("1.3")
  mkdirSync(join(configDir, "android"), { recursive: true })
  const { package: name, version, sha256, size } = next
  write(join(configDir, "android", "first-launch.json"), {
    name: "first-launch",
    info: { package: name, version, sha256, size, activity: "Main" },
    journey: journeyOf(),
  })
  assert.deepEqual(phone().untested, { version: "1.3", sha256, journey: false })
  assert.equal(phone().configured, true)
  // The tested build is clear. The registered build has no result yet.
  assert.equal(phone().answer, "partial")

  rmSync(join(phoneDir(fixed), "02.png"))
  h = phone()
  assert.equal(h.answer, "unknown")
  assert.deepEqual(new Set(h.tests.map((t) => t.state)), new Set(["gap"]))
  assert.equal(h.reports[0]!.unverified, 3)

  phoneReport(phonePlan("1.3", journeyOf([{ action: "visible", label: "Settings" }])), 1)
  h = phone()
  assert.deepEqual(h.tests.map((t) => t.points.length), [1, 1, 1, 1])
  assert.equal(byId(h, "step-02").state, "unmatched")
  assert.equal(h.reports[0]!.changed.length, 4)
  assert.deepEqual(h.reports[0]!.regressed, [])
  assert.equal(h.untested?.journey, true)
})

test("Runs answers whether a deployment regressed and only previews the next check", { timeout: 90000 }, async (t) => {
  for (const { id } of latestRecords(500)) forget(id)
  const { save, deploy, calls } = await website(t, "shop")
  const ui = await serve(0)
  t.after(() => ui.close())
  const browser = await launch()
  t.after(() => browser.close())
  const page = await browser.newPage({ viewport: { width: 320, height: 825 } })
  page.setDefaultTimeout(9000)
  const errors: string[] = []
  page.on("pageerror", (e) => errors.push(e.message))
  const link = (name: string | RegExp) => page.getByRole("link", { name, exact: typeof name === "string" })
  async function check() {
    await page.evaluate(axe.source)
    await accessible(page)
    await fits(page)
    await accessible(page)
    await page.setViewportSize({ width: 320, height: 825 })
  }
  await page.goto(ui.url + "/#runs/history")
  await page.getByRole("heading", { name: "No deployment reports yet" }).waitFor()
  await check()

  for (const id of ["checkout", "sign-in", "search", "a-very-long-saved-test-name-for-small-screens"]) await save(id)
  const long = "a-very-long-saved-test-name-for-small-screens"
  await deploy({ checkout: true, "sign-in": false, search: true, [long]: true }, "Release 17")
  await deploy({ checkout: false, "sign-in": true }, "Release 18", ["checkout", "sign-in", "search"])
  phoneReport(phonePlan("1.0"), 3)
  phoneReport(phonePlan("1.1"), 1, "Phone release")
  await deploy({}, "Release 18 again", ["checkout", "sign-in", "search"])
  const visits = calls.length

  await page.goto(ui.url + "/#runs")
  await link("Deployment history").click()
  await page.getByRole("heading", { name: "1 test is failing" }).waitFor()
  await check()
  const answer = page.getByRole("region", { name: "Latest comparison" })
  assert.match(await answer.innerText(), /1 gap leaves the answer incomplete/)
  const failing = page.getByRole("region", { name: "Failing" })
  assert.match(await failing.innerText(), /Failing since .* It last passed on/)
  const pass = failing.getByRole("link", { name: "Earlier pass for checkout" })
  const shop = read("shop")
  assert.equal(await pass.getAttribute("href"), "#runs/" + byId(shop, "checkout").lastPass!.run)
  await page.getByRole("img", { name: "Oldest to newest. Passed. Failed. Failed" }).waitFor()
  const timeline = page.getByRole("complementary", { name: "Reports" })
  assert.match(await timeline.innerText(), /Regressed · checkout[\s\S]*Recovered · sign-in/)

  // Keyboard users can open a group, its exact results and the picker.
  const jump = answer.getByRole("button", { name: "1 Gaps" })
  await jump.focus()
  await page.keyboard.press("Enter")
  assert.equal(await page.evaluate(() => document.activeElement?.getAttribute("aria-label")), "Gaps")
  await failing.locator("summary").focus()
  await page.keyboard.press("Enter")
  await failing.getByRole("link", { name: /^Passed · / }).waitFor()
  await check()
  const picker = page.getByRole("combobox", { name: "Deployment" })
  assert.equal(await picker.inputValue(), "environment/shop")
  await picker.focus()
  // Select “First launch” by its initial. On macOS an arrow opens the
  // native picker without committing a selection.
  await page.keyboard.press("f")
  await page.getByRole("heading", { name: "1 step regressed" }).waitFor()
  assert(await picker.evaluate((e) => document.activeElement === e))
  assert.equal(page.url(), ui.url + "/#runs/history/android/first-launch")
  await page.getByText(/Different APK/).waitFor()
  await check()
  await page.reload()
  await page.getByRole("heading", { name: "1 step regressed" }).waitFor()

  // Lost evidence changes the answer after an explicit recheck.
  const screen = join(phoneDir(releaseHistory({ kind: "android", id: "first-launch" }).latest!), "01.png")
  rmSync(screen)
  await page.getByRole("button", { name: "Recheck evidence" }).click()
  await page.getByText(/Evidence checked again/).waitFor()
  await page.getByRole("heading", { name: "The latest report cannot answer this" }).waitFor()

  await page.goto(ui.url + "/#runs/history/environment/shop")
  await link("Preview 2 affected tests").click()
  await page.getByText("2 of 4 selected").waitFor()
  assert(await page.getByRole("checkbox", { name: "checkout" }).isChecked())
  assert(!(await page.getByRole("checkbox", { name: "search" }).isChecked()))
  await page.getByText("2 of 2 ready").waitFor()
  await check()
  await page.goto(ui.url + "/#runs/deployment/shop/checkout,missing")
  await page.getByText(/Some requested tests are no longer available/).waitFor()
  await page.getByText("0 of 4 selected").waitFor()
  assert(await page.getByRole("button", { name: "Run checks" }).isDisabled())
  await page.getByRole("checkbox", { name: "checkout" }).check()
  await page.getByText("1 of 1 ready").waitFor()
  await link("Compare deployments").click()
  await link("Release 18 again").first().click()
  await link("Deployment history").click()
  await page.getByRole("heading", { name: "1 test is failing" }).waitFor()

  await deploy({ checkout: true }, "Release 19")
  await page.getByRole("button", { name: "Recheck evidence" }).click()
  await page.getByRole("heading", { name: "No regression in 4 compared tests" }).waitFor()
  await page.getByText("No follow-up is needed for these tests.").waitFor()
  await save("search", "Edited after the report")
  await page.getByRole("button", { name: "Recheck evidence" }).click()
  await page.getByText(/1 saved test changed or was added after the last matching result/).waitFor()
  await page.getByText("Close the gaps before treating every test as checked.").waitFor()
  interrupted("environment", "shop", "Release 20")
  await page.getByRole("button", { name: "Recheck evidence" }).click()
  await page.getByText(/newer check was interrupted/).waitFor()
  await check()
  await page.goto(ui.url + "/#runs/history/environment/unknown-site")
  await page.getByRole("heading", { name: "No deployment reports yet" }).waitFor()
  assert.equal(calls.length, visits + 4)
  assert.equal(historySubjects().subjects.length, 2)
  const denied = await fetch(ui.url + "/api/verify/history")
  assert.equal(denied.status, 403)
  assert.deepEqual(errors, [])
})
