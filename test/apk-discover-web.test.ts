import { simulatedPhoneSuite } from "./phone-suite-fixture.ts"
import { check, clear, register } from "./android-apps-fixture.ts"
import { temp } from "./support.ts"
import { accessible, fits } from "./web-checks.ts"
import assert from "node:assert/strict"
import { randomUUID } from "node:crypto"
import { readFileSync, utimesSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { beforeEach, test, type TestContext } from "node:test"
import axe from "axe-core"
import type { Route } from "playwright-core"
import { androidList } from "../src/android/registry.ts"
import { bindStaging } from "../src/android/staging.ts"
import { launch } from "../src/browser.ts"
import { saveConfig } from "../src/local.ts"
import { configSchema } from "../src/model.ts"
import { serve } from "../src/server.ts"
import { hash } from "../src/work/projects.ts"

simulatedPhoneSuite()

const apk = "PK signed build é"
const policy = {
  format: "qa.android.staging/v1",
  routes: [{ method: "GET", path: "/catalog" }, { method: "POST", path: "/orders", body: "json", fields: ["label"] }],
  cleanup: { path: "/release", verify: { path: "/state", pointer: "/orders", equals: 0 } },
}
// The layout of the file must reach the host unchanged.
const raw = JSON.stringify(policy, null, 3) + "\n"
const stamp = "a".repeat(64)

beforeEach(() => {
  process.env.QA_WORKBENCH_APK_IMPORT = "1"
  clear()
  saveConfig(configSchema.parse({ environments: {
    demo: { url: "https://demo.example", agentCommitPaths: ["/orders", "/release"] },
    other: { url: "https://other.example" },
  } }))
})

async function start(t: TestContext) {
  const ui = await serve(0)
  t.after(() => ui.close())
  const browser = await launch()
  t.after(() => browser.close())
  const page = await browser.newPage({ viewport: { width: 1280, height: 850 } })
  page.setDefaultTimeout(9000)
  const errors: string[] = []
  const posts: string[] = []
  page.on("pageerror", (e) => errors.push(e.message))
  page.on("request", (r) => { if (r.method() === "POST") posts.push(new URL(r.url()).pathname) })
  // Playwright leaves files out of a request body, so the page reads it first.
  const calls = { plan: [] as any[], start: [] as any[] }
  await page.exposeFunction("sent", (step: "plan" | "start", count: number, body: number[]) => {
    const bytes = Buffer.from(body)
    assert.equal(bytes.subarray(count).toString(), apk)
    calls[step].push(JSON.parse(bytes.subarray(0, count).toString()))
  })
  await page.addInitScript(() => {
    const real = window.fetch
    window.fetch = async (url, init) => {
      const step = /android\/import\/discovery\/(plan|start)$/.exec(String(url))?.[1]
      if (step) await (window as any).sent(step, Number(new Headers(init!.headers).get("X-QA-APK")),
        [...new Uint8Array(await (init!.body as Blob).arrayBuffer())])
      return real(url, init)
    }
  })
  const answer: { plan?: (route: Route) => unknown; start?: (route: Route) => unknown } = {}
  await page.route("**/api/android/import/discovery/plan", (route) => {
    if (answer.plan) return answer.plan(route)
    const { trusted: _, name, label, id, staging, ...input } = calls.plan.at(-1)
    return route.fulfill({ json: {
      stamp, package: "org.qa.notes", version: "1.0", sha256: hash(apk), size: 3 * 1024 ** 2, title: "Find " + (label ?? id),
      goal: { action: "visible", ...(id ? { id } : { label }) }, ...input, saveAs: name,
      ...(staging && { staging: bindStaging({ environment: staging.environment, staging: JSON.parse(staging.policy) }) }),
      note: staging ? "Use the CLI flag." : "This review started nothing.",
    } })
  })
  await page.route("**/api/android/import/discovery/start", (route) => answer.start!(route))
  async function look(name: string) {
    await page.evaluate(axe.source)
    await fits(page)
    for (const width of [1280, 320]) {
      await page.setViewportSize({ width, height: 850 })
      await accessible(page)
      assert(await page.evaluate(() => {
        const area = document.querySelector("dialog") ?? document.querySelector(".apk-import")!
        return area.querySelectorAll(".btn.primary").length <= 1 && ![...area.querySelectorAll("*")].some((el) =>
          el.tagName !== "TEXTAREA" && el.scrollHeight > el.clientHeight + 1 && /auto|scroll/.test(getComputedStyle(el).overflowY))
      }), name + " has two main actions or a nested scroller.")
      await page.screenshot({ path: join(process.env.QA_TEST_SHOTS ?? temp, "apk-find-" + name + "-" + width + ".png"), fullPage: !(await page.locator("dialog").count()) })
    }
    await page.setViewportSize({ width: 1280, height: 850 })
  }
  const dialog = page.getByRole("dialog", { name: "Find a route" })
  const form = page.getByRole("form", { name: "Add an app from an APK" })
  const file = (body: string) => ({ name: "Notes.apk", mimeType: "application/octet-stream", buffer: Buffer.from(body) })
  return {
    page, look, dialog, form, calls, answer, errors, posts, file,
    trust: form.getByRole("checkbox", { name: /I trust this build/ }),
    next: form.getByRole("button", { name: "Choose a goal" }),
    button: (name: string) => dialog.getByRole("button", { name, exact: true }),
    heading: (name: string | RegExp) => dialog.getByRole("heading", { name }).waitFor(),
    open: async (summary = "Choose an APK", hash = "#runs/android") => {
      await page.goto("about:blank")
      await page.goto(ui.url + "/" + hash)
      await page.getByText(summary, { exact: true }).waitFor()
      if (!await form.isVisible()) await page.getByText(summary, { exact: true }).click()
      await form.getByLabel("First test").selectOption("Find a route")
    },
  }
}

test("a first offline app goes from its APK and a goal to the report of its replay", { timeout: 60_000 }, async (t) => {
  const { page, look, dialog, form, calls, answer, errors, posts, file, trust, next, button, heading, open } = await start(t)
  await open()
  assert.equal(await form.getByLabel("Exact label").count() + await form.getByLabel("Short name").count(), 0)
  await next.click()
  await form.getByText("Choose an APK file.").waitFor()
  await form.getByText(/Confirm that you trust this build/).waitFor()
  assert.equal(await dialog.count(), 0)
  await form.getByLabel("APK file").setInputFiles(file(apk))
  await trust.check()
  await look("form")
  await next.click()
  const goal = dialog.getByLabel("Text to reach")
  await goal.waitFor()
  assert(await goal.evaluate((el) => el === document.activeElement))
  assert.equal(await dialog.locator('input[type="file"]').count() + await dialog.getByLabel("Labels it may tap").count(), 0)
  await button("Review search").click()
  assert.equal(await dialog.locator('[aria-invalid="true"]').count(), 2)
  assert.deepEqual(calls.plan, [])
  await goal.fill("Order history")
  assert.equal(await dialog.locator('[aria-invalid="true"]').count(), 0)
  await dialog.getByLabel(/^Hint/).fill("Account")
  await look("goal")
  await button("Review search").click()
  await heading("Review before anything starts")
  const input = { trusted: true, name: "find-order-history", label: "Order history", limit: 6, hint: "Account", replay: true }
  assert.deepEqual(calls.plan, [input])
  const text = (await dialog.innerText()).replace(/\s+/g, " ")
  for (const part of ["Reach “Order history”", "org.qa.notes · 1.0", "3.0 MB · APK SHA-256 " + hash(apk), "Replay it once on a fresh offline phone",
    "does not prove who made the app", "This review started nothing."]) assert(text.includes(part), part + " in " + text)
  assert(!text.includes("undefined"))
  assert.equal(await dialog.getByRole("checkbox").count(), 0)
  await look("offline-review")

  let release = () => {}
  let report: ReturnType<typeof check>
  answer.start = async (route) => {
    await new Promise<void>((resolve) => { release = resolve })
    await route.fulfill({ json: { status: "saved", saved: true, name: "find-order-history", replay: { id: report.id } } })
  }
  await button("Find and verify").click()
  await heading(/Looking for “Order history”/)
  await look("searching")
  register("find-order-history")
  report = check({ "find-order-history": true })
  // The host has published the first registration but the browser hasn't
  // received its answer. A tab switch must not replace the active dialog.
  await page.evaluate(() => window.dispatchEvent(new Event("focus")))
  release()
  await page.getByRole("heading", { name: report.title, level: 1 }).waitFor()
  assert.equal(new URL(page.url()).hash, "#runs/report/" + report.id)
  assert.equal(await dialog.count(), 0)
  assert.deepEqual(calls.start, [{ input, expect: stamp }])
  assert(!posts.some((path) => path === "/api/verify/start" || /import\/(review|save)|android\/discovery/.test(path)), posts.join())
  assert.deepEqual(errors, [])
})

test("a staged search sends the raw policy and asks once for each start", { timeout: 60_000 }, async (t) => {
  register("plain")
  const { page, look, dialog, form, calls, answer, errors, posts, file, trust, next, button, heading, open } = await start(t)
  await open("Add an Android app")
  await form.getByLabel("APK file").setInputFiles(file(apk))
  await trust.check()
  const staging = form.getByLabel(/^Staging file/)
  const help = form.getByText("How do I connect a staging build?")
  await help.click()
  const endpoint = form.getByText("http://127.0.0.1:18766", { exact: true })
  await endpoint.waitFor()
  assert.equal(await endpoint.evaluate((el) => getComputedStyle(el).display), "inline")
  await look("staging-help")
  const [example] = await Promise.all([
    page.waitForEvent("download"),
    form.getByRole("link", { name: "Download an example staging file" }).click(),
  ])
  assert.equal(example.suggestedFilename(), "staging.json")
  const sample = JSON.parse(readFileSync(await example.path(), "utf8"))
  assert.deepEqual(sample.routes, [{ method: "GET", path: "/catalog" }])
  assert.equal(bindStaging({ environment: "demo", staging: sample }).requiresCommit, false)
  await help.click()
  const attach = (body: string) => staging.setInputFiles({ name: "policy.json", mimeType: "application/json", buffer: Buffer.from(body) })
  await attach("{")
  await next.click()
  await form.getByText(/not valid JSON/).waitFor()
  await form.getByText("Choose the environment this staging file is for.").waitFor()
  await attach(raw)
  await form.getByLabel("Environment").selectOption("other")
  // The staging file also serves a journey file, and only there is one needed.
  await form.getByLabel("First test").selectOption("Use a journey file")
  await form.getByLabel("Journey file").waitFor()
  assert.equal(await form.getByLabel("Environment").inputValue(), "other")
  await form.getByLabel("First test").selectOption("Find a route")
  await look("staging-form")
  await next.click()

  const taps = dialog.getByLabel("Labels it may tap")
  await dialog.getByLabel("Find by").selectOption("id")
  await dialog.getByLabel("Resource ID to reach").fill("order_placed")
  await button("Review search").click()
  await dialog.getByText("List at least one label it may tap.").waitFor()
  await taps.fill("Browse spaces\nSign in\nAllow and continue\nReserve this desk")
  assert(await taps.evaluate((el) => el.scrollHeight <= el.clientHeight + 1))
  await taps.fill("Sign in\nPlace order")
  answer.plan = (route) => route.fulfill({ status: 400, json: { error: "This request is outside the environment permissions." } })
  await button("Review search").click()
  await dialog.getByRole("alert").getByText(/outside the environment/).waitFor()
  answer.plan = undefined
  // Another environment is chosen on the page. The search keeps its fields.
  await button("Close").click()
  await dialog.waitFor({ state: "detached" })
  assert(await next.evaluate((el) => el === document.activeElement))
  await form.getByLabel("Environment").selectOption("demo")
  await next.click()
  assert.equal(await taps.inputValue(), "Sign in\nPlace order")
  await button("Review search").click()
  await heading("Review before anything starts")
  const input = {
    trusted: true, name: "find-order-placed", id: "order_placed", limit: 6, mayTap: ["Sign in", "Place order"],
    staging: { environment: "demo", policy: raw },
  }
  assert.deepEqual(calls.plan.at(-1), input)
  await dialog.getByRole("group", { name: "Staging access on demo" }).waitFor()
  assert.equal(await dialog.getByText("Use the CLI flag.").count(), 0)
  const allow = dialog.getByRole("checkbox")
  assert(await button("Find and save").isDisabled())
  await look("staging-review")
  answer.start = (route) => route.fulfill({ status: 400, json: { error: "The build changed after the review." } })
  await allow.check()
  await button("Find and save").click()
  await dialog.getByRole("alert").getByText("The build changed after the review.").waitFor()
  assert.deepEqual(calls.start, [{ input, expect: stamp, allowCommit: true }])
  await button("Review search").click()
  await heading("Review before anything starts")
  assert(!(await allow.isChecked()) && await button("Find and save").isDisabled())

  // The cleanup dialog inherits the Apps page's styles. Its expected value
  // belongs in one sentence, even beside the terminal setup instructions.
  const run = randomUUID()
  await page.route("**/api/android/cleanup/" + run, (r) => r.fulfill({ json: { state: "ready", plan: {
    run, stamp, environment: "demo", origin: "https://demo.example", cleanup: policy.cleanup,
  } } }))
  answer.start = (route) => route.fulfill({ json: { status: "inconclusive", saved: false, reason: "The goal did not appear.", staging: {
    ...bindStaging({ environment: "demo", staging: policy }), run, traffic: [{ received: 0, delivered: 0 }, { received: 1, delivered: 1 }],
    blocked: 0, errors: 0, verification: "not run", cleanup: "unconfirmed",
  } } })
  await allow.check()
  await button("Find and save").click()
  await heading("No route saved")
  await dialog.getByText(/Test data may remain on demo/).waitFor()
  await button("Review cleanup").click()
  const recovery = page.getByRole("dialog", { name: "Review cleanup" })
  const pointer = recovery.getByText("/orders", { exact: true })
  await pointer.waitFor()
  assert.equal(await pointer.evaluate((el) => getComputedStyle(el).display), "inline")
  await look("staging-recovery")
  await page.keyboard.press("Escape")
  // Open Apps closes the dialog, even though this page is Apps already.
  await dialog.getByRole("link", { name: "Open Apps" }).click()
  await dialog.waitFor({ state: "detached" })
  assert(!posts.includes("/api/verify/start"))
  assert.deepEqual(errors, [])
})

test("a stopped, unanswered or outdated upload is never reported as finished", { timeout: 60_000 }, async (t) => {
  const { page, look, dialog, form, calls, answer, errors, trust, next, button, heading, open } = await start(t)
  const path = join(temp, "Notes.apk")
  writeFileSync(path, apk)
  await open("Choose an APK", "#runs/deployment")
  await form.getByLabel("APK file").setInputFiles(path)
  await trust.check()
  await next.click()
  await dialog.getByLabel("Text to reach").fill("Done")
  // Saving alone is kept with the other fields when the search opens again.
  const verify = dialog.getByRole("checkbox", { name: /Verify the route/ })
  await verify.uncheck()
  await button("Review search").click()
  await heading("Review before anything starts")
  answer.start = () => {}
  const aborted = page.waitForEvent("requestfailed", (r) => r.url().endsWith("/discovery/start"))
  await button("Find and save").click()
  await heading(/Looking for/)
  while (!calls.start.length) await page.waitForTimeout(20)
  await page.waitForTimeout(100)
  await button("Stop search").click()
  await aborted
  await page.getByRole("status").getByText(/stopped before its result arrived/).waitFor()
  await look("stopped")

  await next.click()
  assert.equal(await dialog.getByLabel("Text to reach").inputValue(), "Done")
  assert(!(await verify.isChecked()))
  await button("Review search").click()
  answer.start = (route) => route.fulfill({ body: "<html>" })
  await button("Find and save").click()
  await heading("Result unknown")
  await button("Close").click()

  // A build made after the review was never sent, so there is no doubt.
  await next.click()
  await button("Review search").click()
  await heading("Review before anything starts")
  utimesSync(path, new Date(), new Date(Date.now() + 9000))
  await button("Find and save").click()
  await dialog.getByRole("alert").getByText(/APK file changed or moved/).waitFor()
  assert.equal(calls.start.length, 2)
  await button("Close").click()
  await form.getByLabel("APK file").setInputFiles(path)
  assert.equal(await trust.isChecked(), false)
  await trust.check()
  await next.click()
  assert.equal(await dialog.getByLabel("Text to reach").inputValue(), "")
  assert(calls.plan.every((input) => !("replay" in input)))
  assert.deepEqual(androidList().journeys, [])
  assert.deepEqual(errors, [])
})
