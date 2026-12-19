import "./support.ts"
import { test } from "node:test"
import assert from "node:assert/strict"
import { once } from "node:events"
import { createServer } from "node:http"
import { existsSync, readFileSync, readdirSync } from "node:fs"
import { join } from "node:path"
import { spawnSync } from "node:child_process"
import type { Browser } from "playwright-core"
import {
  authDir,
  init,
  root,
  config,
  configPath,
  saveConfig,
  loadCase,
  saveCase,
  removeCase,
  write,
} from "../src/local.ts"
import { configSchema } from "../src/model.ts"
import { removeEntry, saveData } from "../src/setup.ts"
import { dataContext, selectedValues } from "../src/test-data.ts"
import { sameSelection } from "../src/data-selection.ts"
import { plan, frozen, resolve } from "../src/plan.ts"
import { start } from "../src/run.ts"
import { handoff } from "../src/handoff.ts"
import { launch } from "../src/browser.ts"
import { SignIn } from "../src/sign-in.ts"
import { accountStorage } from "../src/accounts.ts"
import { serve } from "../src/server.ts"

init()
const target = "preview"
const entry = { target, goal: "Check rendering", checks: ["render"] }
function fixtureSite(url = "https://preview.invalid") {
  saveConfig(configSchema.parse({ environments: { preview: { url, screenshots: true, widths: [390] } } }))
}

test("users can mix saved data, update only selected fields and keep values private", async () => {
  fixtureSite()
  const original = await plan(entry)
  const person = saveData({
    target,
    info: { title: "Passenger A", kind: "person" },
    values: { "first-name": "FirstCanary", email: "private@example.invalid" },
  })
  assert.equal(person.name, "passenger-a")
  const car = saveData({
    target,
    info: { title: "Véhicule 1", kind: "vehicle" },
    values: { "vehicle-id": "VehicleCanary" },
  })
  assert.equal(car.name, "vehicule-1")
  const card = saveData({
    target,
    info: { title: "Sandbox card", kind: "payment", preset: "test-visa" },
    values: {},
  })
  assert.equal(readFileSync(configPath, "utf8").includes("42424242"), false)
  assert.deepEqual(card.fields, ["card-number", "card-expiry", "card-cvc"])
  const choice = [person.name, car.name, card.name]
  const set = await plan({ ...entry, fixture: choice })
  const env = resolve(target)
  const context = dataContext(env.profile, choice, ["email"], (s) => s)
  assert.deepEqual(context.testData?.fields, [
    "first-name",
    "vehicle-id",
    "card-number",
    "card-expiry",
    "card-cvc",
  ])
  const values = selectedValues(env.profile, choice)
  assert.equal(values["vehicle-id"], "VehicleCanary")
  assert.equal(values["card-number"]?.length, 16)
  assert.equal(values["first-name"], "FirstCanary")
  assert.equal(set.effect, "inspect")
  assert.equal((await plan(entry)).revision, original.revision)
  assert.deepEqual(frozen(set).fixture, choice)
  assert(sameSelection(choice, choice.slice().reverse()))
  assert(!sameSelection(choice, person.name))
  assert.doesNotMatch(
    JSON.stringify([env.env, set, context, frozen(set), car, person, card]),
    /Canary|private@example|42424242/,
  )
  const solo = await plan({ ...entry, fixture: person.name })
  saveData({
    target,
    name: person.name,
    replace: true,
    info: { kind: "person", title: "Different display name" },
    keep: person.fields,
    values: {},
  })
  assert.equal((await plan({ ...entry, fixture: choice.slice().reverse() })).revision, set.revision)
  saveData({
    target,
    info: { title: "Passenger B", kind: "person" },
    values: { "first-name": "SecondCanary" },
    makeDefault: true,
  })
  assert.equal((await plan({ ...entry, fixture: person.name })).revision, solo.revision)
  assert.equal((await plan({ ...entry, fixture: choice })).revision, set.revision)
  await assert.rejects(plan({ ...entry, fixture: [person.name, "passenger-b"] }), /both supply/)
  await assert.rejects(plan({ ...entry, fixture: ["unknown"] }), /unavailable/)
  await assert.rejects(plan({ ...entry, fixture: [person.name, person.name] }))
  assert.throws(
    () => saveData({ target, info: { kind: "person", title: "A" }, values: { password: "private" } }),
    /password/,
  )
  assert.throws(
    () =>
      saveData({
        target,
        info: { kind: "payment", title: "A" },
        values: { "payment-method": "1234 5678 9012 3456" },
      }),
    /card/,
  )
  assert.throws(
    () => saveData({ target, info: { kind: "custom", title: "A" }, values: { "card-number": "private" } }),
    /card/,
  )
  assert.throws(
    () =>
      saveData({
        target,
        info: { kind: "payment", title: "A", preset: "test-visa" },
        values: {},
        makeDefault: true,
      }),
    /separately/,
  )
  saveData({
    target,
    name: person.name,
    replace: true,
    keep: ["email"],
    values: { "first-name": "NewCanary" },
    info: { kind: "person", title: "Revised" },
    makeDefault: true,
  })
  const current = config().environments.preview!
  assert.equal(current.fixtures[person.name]?.email, "private@example.invalid")
  assert.equal(current.fixture, person.name)
  assert.notEqual((await plan({ ...entry, fixture: choice })).revision, set.revision)
  assert.deepEqual((await plan({ ...entry, fixture: [] })).fixture, [])
  assert.throws(() => start(set), /changed/)
})

test("agents can set up and combine named test data through stdin without printing the values", () => {
  fixtureSite()
  const cli = (args: string[], input?: string) => {
    const child = spawnSync(process.execPath, [join(root, "src/cli.ts"), ...args, "--json"], {
      input,
      encoding: "utf8",
      timeout: 12000,
    })
    assert.equal(child.status, 0, child.stdout.slice(0, 200))
    assert.doesNotMatch(child.stdout + child.stderr, /HiddenValue|42424242/)
    return JSON.parse(child.stdout)
  }
  cli(
    ["data", "add", target, "driver", "--kind", "person", "--label", "Test driver", "--file", "-"],
    JSON.stringify({ "first-name": "HiddenValue" }),
  )
  cli(["data", "add", target, "pay", "--test-visa"])
  assert.equal(cli(["data", "list", target]).length, 2)
  assert.deepEqual(
    cli(["plan", target + " for render", "--checks", "render", "--fixture", "driver,pay"]).fixture,
    ["driver", "pay"],
  )
  const remove = ["data", "remove", target, "driver"]
  const preview = cli(remove)
  assert.equal(preview.removed, false)
  assert.equal(cli(["data", "list", target]).length, 2)
  assert.equal(cli([...remove, "--confirm", preview.revision]).removed, true)
  assert.deepEqual(
    cli(["data", "list", target]).map((d: { name: string }) => d.name),
    ["pay"],
  )
})

test("removal previews usage, rejects a stale confirmation and leaves saved tests intact", (t) => {
  fixtureSite()
  const driver = { target, name: "driver", info: { kind: "person", title: "Driver" }, makeDefault: true }
  saveData({ ...driver, values: { "first-name": "FirstCanary" } })
  saveCase("kept", { ...entry, fixture: ["driver", "car"] }, "preview")
  t.after(() => removeCase("kept"))
  const remove = { target, name: "driver", kind: "data" }
  const first = removeEntry(remove)
  assert.equal(first.uses, 1)
  assert.equal(first.removed, false)
  assert.doesNotMatch(JSON.stringify(first), /FirstCanary/)
  assert(!first.removed && first.revision)
  saveData({ ...driver, replace: true, values: { "first-name": "OtherCanary" } })
  assert.throws(() => removeEntry({ ...remove, revision: first.revision }), /changed/)
  assert.equal(config().environments.preview!.fixtures.driver!["first-name"], "OtherCanary")
  const updated = removeEntry(remove)
  assert(!updated.removed)
  saveCase("also-kept", { ...entry, fixture: "driver" }, "preview")
  t.after(() => removeCase("also-kept"))
  assert.throws(() => removeEntry({ ...remove, revision: updated.revision }), /changed/)
  const second = removeEntry(remove)
  assert.equal(second.uses, 2)
  assert(!second.removed && second.revision)
  assert.equal(removeEntry({ ...remove, revision: second.revision }).removed, true)
  const site = config().environments.preview!
  assert.deepEqual(site.fixtures, {})
  assert.equal(site.fixture, undefined)
  assert.equal(site.dataInfo, undefined)
  assert.deepEqual(loadCase("kept").request.fixture, ["driver", "car"])
  assert.throws(() => removeEntry(remove), /no longer available/)
})

async function bookingSite(t: import("node:test").TestContext) {
  const app = createServer((req, res) => {
    const signed = req.headers.cookie?.includes("demo=private-canary")
    if (req.url === "/join") {
      res.writeHead(303, { "Set-Cookie": "demo=private-canary; HttpOnly; Path=/", Location: "/" })
      return res.end()
    }
    res.writeHead(200, { "Content-Type": "text/html", "Set-Cookie": "visitor=demo; Path=/" })
    res.end(
      "<main><h1>Browse</h1>" +
        (signed
          ? "<strong>My bookings</strong><button>Sign out</button>"
          : '<a href="/join">Test sign in</a>') +
        '<input id="name" aria-label="Driver"><select id="vehicle" aria-label="Vehicle"><option value="">Choose</option><option>VehicleCanary</option></select>' +
        '<button id="pick" aria-pressed="false" onclick="this.ariaPressed=true">ChoiceCanary</button><p>Book a vehicle</p></main>',
    )
  })
  app.listen(0, "127.0.0.1")
  await once(app, "listening")
  t.after(() => {
    app.closeAllConnections()
    app.close()
  })
  const addr = app.address()
  assert(addr && typeof addr !== "string")
  fixtureSite("http://127.0.0.1:" + addr.port)
}

test("the guided account window verifies a new session, rejects a guest label and can be cancelled", async (t) => {
  await bookingSite(t)
  let window: Browser | undefined
  const flow = new SignIn(async () => (window = await launch()))
  t.after(() => flow.close())
  const session = await flow.open({ target, title: "Returning passenger" })
  await assert.rejects(flow.open({ target, title: "Second" }), /already open/)
  await assert.rejects(flow.save({ id: session.id, text: "Browse" }), /Guests/)
  assert.equal(readdirSync(authDir).length, 0)
  assert.deepEqual(config().environments.preview!.accounts, {})
  const browser = window!
  const tab = browser.contexts()[0]!.pages()[0]!
  await tab.getByRole("link", { name: "Test sign in" }).click()
  await tab.getByText("My bookings").waitFor()
  await tab
    .context()
    .addCookies([{ url: "https://other.invalid", name: "unrelated", value: "never-save-me" }])
  const result = await flow.save({ id: session.id })
  assert.equal(result.name, "returning-passenger")
  assert(!browser.isConnected())
  const file = join(authDir, config().environments.preview!.accounts[result.name]!)
  assert.doesNotMatch(readFileSync(file, "utf8"), /other\.invalid|never-save-me/)
  const setup = resolve(target).env
  assert.equal(setup.accountNames?.[result.name], "Returning passenger")
  assert.doesNotMatch(JSON.stringify(setup), /private-canary|Sign out|\.json/)
  await assert.rejects(flow.save({ id: session.id }), /closed/)
  const second = await flow.open({ target, title: "Another account" })
  await flow.cancel(second.id)
  await assert.rejects(flow.save({ id: second.id, text: "My bookings" }), /closed/)
  assert.equal(readdirSync(authDir).length, 1)
  saveData({ target, info: { kind: "person", title: "Driver" }, values: { "first-name": "DriverCanary" } })
  saveData({
    target,
    info: { kind: "vehicle", title: "Car" },
    values: { "vehicle-id": "VehicleCanary", "vehicle-choice": "ChoiceCanary" },
  })
  const p = await plan({
    target,
    goal: "Test the saved booking inputs.",
    account: result.name,
    screenshots: true,
    fixture: ["driver", "car"],
    usePi: false,
    recording: {
      actions: [
        { op: "checkpoint", id: "bookings", state: "visible", selector: "strong" },
        { op: "fill", selector: "#name", from: "first-name" },
        { op: "checkpoint", id: "name", state: "value", selector: "#name", from: "first-name" },
        { op: "select", selector: "#vehicle", from: "vehicle-id" },
        { op: "checkpoint", id: "vehicle", state: "selected", selector: "#vehicle", from: "vehicle-id" },
        { op: "click_text", from: "vehicle-choice" },
        { op: "checkpoint", id: "picked", state: "active", selector: "#pick" },
      ],
      checkpoints: ["bookings", "name", "vehicle", "picked"].map((id) => ({
        id,
        title: id,
        expected: "Recorded successfully.",
      })),
    },
  })
  assert.equal(p.screenshots, false)
  const run = await start(p).done
  assert.equal(run.verdict, "pass", JSON.stringify(run.rows.map((r) => [r.id, r.status, r.actual])))
  assert.equal(run.coverage.reached, 4)
  assert.match(
    run.rows.find((row) => row.id === "vehicle")!.actual,
    /selected option matched the supplied vehicle id/i,
  )
  assert(!run.rows.some((row) => row.actual.includes(" characters")))
  assert.doesNotMatch(
    JSON.stringify([p, run, handoff(run)]),
    /DriverCanary|VehicleCanary|ChoiceCanary|private-canary/,
  )
  const removal = { target, kind: "account", name: result.name }
  const preview = removeEntry(removal)
  assert(!preview.removed && preview.removeFile && existsSync(file))
  assert.equal(removeEntry({ ...removal, revision: preview.revision }).removed, true)
  assert(!existsSync(file))
  assert.deepEqual(config().environments.preview!.accounts, {})
  assert.equal(config().environments.preview!.accountInfo, undefined)
  await assert.rejects(plan({ ...entry, account: result.name }), /saved sign-in/)
})

test("forgetting an account keeps shared and independently managed sessions on disk", () => {
  const file = "preview_reader.json"
  saveConfig(
    configSchema.parse({
      environments: {
        preview: { url: "https://preview.invalid", accounts: { reader: file } },
        second: { url: "https://second.invalid", accounts: { archive: file } },
      },
    }),
  )
  write(join(authDir, file), { cookies: [], origins: [] })
  const remove = { target, kind: "account", name: "reader" }
  assert.throws(() => accountStorage(target, "reader", true), /Another account/)
  const first = removeEntry(remove)
  assert(!first.removed && !first.removeFile)
  assert.equal(removeEntry({ ...remove, revision: first.revision }).removed, true)
  assert.equal(config().environments.second!.accounts.archive, file)
  assert(existsSync(join(authDir, file)))
  const archive = { target: "second", kind: "account", name: "archive" }
  const second = removeEntry(archive)
  assert(!second.removed && !second.removeFile)
  assert.equal(removeEntry({ ...archive, revision: second.revision }).removed, true)
  assert(existsSync(join(authDir, file)))
})

test("phone setup carries a signed-in user, vehicle and test payment into an existing request", async (t) => {
  await bookingSite(t)
  let window: Browser | undefined
  const flow = new SignIn(async () => (window = await launch()))
  const ui = await serve(0, flow)
  t.after(() => ui.close())
  const browser = await launch()
  t.after(() => browser.close())
  const page = await browser.newPage({ viewport: { width: 390, height: 820 }, hasTouch: true })
  const errors: string[] = []
  page.setDefaultTimeout(5000)
  page.on("pageerror", (err) => errors.push(err.message))
  await page.goto(ui.url + "/#environments")
  await page.getByRole("button", { name: "Test setup", exact: true }).click()
  await page.waitForURL(/#environments\/preview$/)
  await page.reload()
  const direct = page.getByRole("dialog", { name: "Test setup · preview" })
  await direct.getByRole("button", { name: "New test with setup" }).click()
  await page.waitForURL(/#environments$/)
  await page.getByRole("dialog", { name: "New test" }).getByRole("button", { name: "Cancel" }).click()
  await page.getByRole("button", { name: "Test here", exact: true }).first().click()
  const draft = page.getByRole("dialog", { name: "New test" })
  const description = draft.getByRole("textbox", { name: "What should we test?" })
  const goal = 'heading "Browse"'
  await description.fill(goal)
  await draft.getByRole("button", { name: /^Test setup/ }).click()
  const choose = page.getByRole("dialog", { name: /^Test setup/ })
  const layout = async () => {
    for (const width of [320, 390, 1280]) {
      await page.setViewportSize({ width, height: 820 })
      const overflow = await page
        .locator("dialog[open]")
        .last()
        .evaluate((d) => d.scrollWidth - d.clientWidth)
      assert(overflow <= 1, "Dialog overflow at " + width + " by " + overflow)
    }
    await page.setViewportSize({ width: 390, height: 820 })
  }
  await choose.waitFor()
  await layout()
  const button = (name: string) => page.getByRole("button", { name, exact: true })
  await choose.getByRole("button", { name: /^Test person/ }).click()
  await button("Use sample details").click()
  assert.equal(await page.getByLabel("First name", { exact: true }).inputValue(), "Sam")
  await page.getByLabel("First name", { exact: true }).fill("UserCanary")
  await layout()
  await button("Save test person").click()
  await choose.getByRole("checkbox", { name: /Adult passenger/ }).waitFor()
  await choose.getByRole("button", { name: /^Vehicle/ }).click()
  await button("Use sample details").click()
  await layout()
  await button("Save vehicle").click()
  await choose.getByRole("button", { name: /^Test payment/ }).click()
  await page.getByLabel("Name in Workbench").fill("Test card")
  await page.getByLabel("Payment option").selectOption("card")
  await button("Save test payment").click()
  await choose.getByRole("button", { name: /^Account/ }).click()
  const signIn = page.getByRole("dialog", { name: "Add account" })
  await signIn.getByLabel("Account name").fill("Weekend driver")
  await layout()
  await signIn.getByRole("button", { name: "Open sign-in window" }).click()
  await button("Verify and save").waitFor()
  const tab = window!.contexts()[0]!.pages()[0]!
  await tab.getByRole("link", { name: "Test sign in" }).click()
  await tab.getByText("My bookings").waitFor()
  await button("Verify and save").click()
  await choose.getByText("Sign-in verified and saved.").waitFor()
  assert.equal(await choose.getByRole("combobox").inputValue(), "weekend-driver")
  assert.equal(await choose.locator("input:checked").count(), 3)
  await layout()
  await button("Edit Adult passenger").click()
  assert.equal(await page.getByLabel(/^First name/).inputValue(), "")
  await page.getByLabel(/^Last name/).fill("ChangedCanary")
  await button("Save changes").click()
  await choose.getByText("Saved on this computer.").waitFor()
  const saved = config().environments.preview?.fixtures["adult-passenger"]!
  assert.equal(saved["first-name"], "UserCanary")
  assert.equal(saved["last-name"], "ChangedCanary")
  await choose.getByRole("button", { name: /^Bookable item/ }).click()
  await button("Use sample details").click()
  await button("Save bookable item").click()
  await button("Edit Meeting room").click()
  await page.getByLabel("Name in Workbench").fill("Unsaved draft")
  await button("Remove saved data").click()
  const confirm = page.getByRole("dialog", { name: "Remove saved data?" })
  const remove = confirm.getByRole("button", { name: "Remove data" })
  await remove.waitFor()
  await layout()
  await confirm.getByRole("button", { name: "Cancel" }).click()
  assert.equal(await page.getByLabel("Name in Workbench").inputValue(), "Unsaved draft")
  assert(config().environments.preview!.fixtures["meeting-room"])
  await button("Remove saved data").click()
  await remove.click()
  await choose.getByText("Saved data removed.").waitFor()
  assert(!config().environments.preview!.fixtures["meeting-room"])
  assert.equal(await choose.locator("input:checked").count(), 3)
  await button("Use in test").click()
  assert.equal(await description.inputValue(), goal)
  await draft.getByText(/Weekend driver .* Adult passenger .* Station car .* Test card/).waitFor()
  const request = page.waitForRequest((r) => r.url().endsWith("/api/plan"))
  await draft.getByRole("button", { name: "Preview plan" }).click()
  const data = (await request).postDataJSON().input
  assert.deepEqual(data.fixture, ["adult-passenger", "station-car", "test-card"])
  assert.equal(data.account, "weekend-driver")
  assert.equal(data.screenshots, false)
  assert(!data.allowCommit)
  const review = page.getByRole("dialog", { name: "Review test plan" })
  await review.waitFor()
  await review.getByText("Weekend driver", { exact: true }).waitFor()
  await review.getByText("Adult passenger, Station car, Test card", { exact: true }).waitFor()
  const catalog = await page.evaluate(async () => await (await fetch("/api/catalog")).text())
  assert.doesNotMatch(catalog + (await review.innerText()), /Canary|42424242|private-canary|\.json/)
  const session = join(authDir, config().environments.preview!.accounts["weekend-driver"]!)
  await page.goto(ui.url + "/#environments/preview")
  await choose.getByLabel("Sign in as").selectOption("weekend-driver")
  await choose.getByRole("button", { name: "Manage sign-in" }).click()
  const manage = page.getByRole("dialog", { name: "Manage sign-in" })
  await manage.getByRole("button", { name: "Forget sign-in" }).click()
  const forget = page.getByRole("dialog", { name: "Forget this sign-in?" })
  await forget.getByRole("button", { name: "Forget sign-in" }).click()
  await choose.getByText("Sign-in forgotten on this computer.").waitFor()
  assert(!existsSync(session))
  await choose.getByText(/Tests start as a guest/).waitFor()
  assert.equal(await choose.getByRole("combobox").count(), 0)
  assert.deepEqual(errors, [])
})

test("pasted URLs take guided one-run details with no saved environment or cross-site carryover", async (t) => {
  saveConfig(configSchema.parse({}))
  const ui = await serve(0)
  t.after(() => ui.close())
  const browser = await launch()
  t.after(() => browser.close())
  const page = await browser.newPage({ viewport: { width: 320, height: 780 } })
  page.setDefaultTimeout(5000)
  const errors: string[] = []
  page.on("pageerror", (e) => errors.push(e.message))
  await page.route("**/api/catalog", async (route) => {
    const response = await route.fetch()
    await route.fulfill({
      response,
      json: { ...(await response.json()), pi: true, models: { planner: { model: "example/test" } } },
    })
  })
  // Inspect the request without sending test data to a provider.
  await page.route("**/api/plan", (route) =>
    route.fulfill({ status: 400, json: { error: "Stopped at preview." } }),
  )
  await page.goto(ui.url)
  const button = (name: string) => page.getByRole("button", { name, exact: true })
  await page.getByRole("banner").getByRole("button", { name: "New test" }).click()
  const url = page.getByLabel("URL or environment")
  await url.fill("https://book.example.invalid")
  await page
    .getByLabel("What should we test?")
    .fill("Check the driver and vehicle details. Stop before booking.")
  await page.getByText("Test data for this run").click()
  await button("Test person").click()
  await page.getByLabel("First name", { exact: true }).fill("GuestCanary")
  await button("Use sample details").click()
  assert.equal(await page.getByLabel("First name", { exact: true }).inputValue(), "GuestCanary")
  await button("Vehicle").click()
  await page.getByLabel("Vehicle ID").fill("CarCanary")
  await button("Bookable item").click()
  await page.getByLabel("Item name").fill("DiscardCanary")
  await button("Remove bookable item").click()
  assert.equal(await page.getByLabel("Field name 1").count(), 0)
  for (const width of [320, 390, 1280]) {
    await page.setViewportSize({ width, height: 800 })
    assert(await page.locator("dialog").evaluate((d) => d.scrollWidth <= d.clientWidth + 1))
  }
  async function capture() {
    const wait = page.waitForRequest((r) => r.url().endsWith("/api/plan"))
    await button("Preview plan").click()
    await page.getByText("Stopped at preview.").waitFor()
    return (await wait).postDataJSON()
  }
  const sent = await capture()
  assert.equal(sent.values["first-name"], "GuestCanary")
  assert.equal(sent.values["vehicle-id"], "CarCanary")
  assert.equal(sent.values["last-name"], "River")
  assert(!sent.input.screenshots && !sent.input.account && !sent.input.fixture)
  assert(!JSON.stringify(sent).includes("DiscardCanary"))
  assert(!JSON.stringify(sent.input).includes("Canary"))
  await url.fill("https://second.example.invalid")
  const next = await capture()
  assert(!next.values)
  assert(!JSON.stringify(next).includes("Canary"))
  assert.deepEqual(config().environments, {})
  assert.deepEqual(errors, [])
})
