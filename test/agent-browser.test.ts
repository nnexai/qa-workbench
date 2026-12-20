import "./support.ts"
import { test } from "node:test"
import assert from "node:assert/strict"
import { randomUUID } from "node:crypto"
import { workshop } from "./fixture-spa.ts"
import { configSchema, MAX_STEPS, type Finding } from "../src/model.ts"
import { init, saveConfig } from "../src/local.ts"
import type { Assertion } from "../src/actions.ts"
import { entry, launch, openPage, permitted, settle, blockedLocation } from "../src/browser.ts"
import { plan, resolve } from "../src/plan.ts"
import { overview } from "../src/overview.ts"
import { groups } from "../src/results.ts"
import { start } from "../src/run.ts"
import { BrowserSession } from "../src/session.ts"
import { QualityMonitor } from "../src/quality.ts"
import { measure } from "../src/measure.ts"
import { Observation } from "../src/observation.ts"
import { wordingExample } from "../src/criteria.ts"
import { Prices } from "../src/prices.ts"
import { scrubber, LimitReached } from "../src/pi.ts"
import { Scratch, runtimes } from "../src/scratch.ts"
import { probe, type Kit } from "../src/checks.ts"
init()

test("layout catches a one-pixel scrollbar in a tab strip even when the page fits", async (t) => {
  const b = await launch()
  t.after(() => b.close())
  const page = await b.newPage({ viewport: { width: 390, height: 800 } })
  await page.setContent(`<!doctype html><style>
    section { display:flex; overflow-x:auto; }
    button { position:relative; border:none; height:40px; }
    button::after { content:""; position:absolute; bottom:-1px; left:0; right:0; height:2px; background:blue; }
    nav { overflow:auto; height:20px; }
    nav div {height:140px;}
  </style>
  <section role="tablist"><button>Checks</button><button>Plan</button></section>
  <nav><div>Scrollable menu</div></nav>`)
  const audit = () => probe(page, "layout", { exceptions: 0, failures: 0, denied: 0, blockedDetails: [] })
  const bad = await audit()
  assert.equal(bad.status, "review")
  assert.match(bad.actual, /tablist .*1 px vertical/)
  await page.addStyleTag({ content: "button::after { bottom:0 }" })
  assert.equal((await audit()).status, "pass")
  await page.addStyleTag({ content: "section { width: 900px }" })
  assert.match((await audit()).actual, /Overflow of/)
})

test("accessible names preserve punctuation and use the label instead of the visible caption", async (t) => {
  const b = await launch()
  t.after(() => b.close())
  const page = await b.newPage()
  await page.setContent(`<button id="order" aria-pressed="true">Sort: Newest</button>
    <button id="filter" aria-label="Owner's filter: &quot;Archived&quot;">Show</button>
    <button id="unnamed"><span aria-hidden="true">Show</span></button>
    <div id="container"><button>First</button><button>Second</button></div>`)
  const clean = (s: string) => s
  const view = new Observation(page, resolve("sample"), clean)
  const check = (selector: string, text: string) =>
    measure(
      { op: "checkpoint", id: "label", selector, state: "accessible-name", text },
      view,
      {},
      clean,
      new Prices(),
    )
  assert.equal((await check("#order", "Sort: Newest")).status, "pass")
  const expected = `Owner's filter: "Archived"`
  assert.equal((await check("#filter", expected)).status, "pass")
  const mismatch = await check("#filter", "Show")
  assert.equal(mismatch.status, "fail")
  assert(mismatch.actual.includes(expected))
  assert.match(mismatch.actual, /Expected “Show”/)
  assert(!mismatch.actual.includes("#filter"))
  assert.equal((await check("#unnamed", "Show")).status, "fail")
  assert.equal((await check("#container", "First")).status, "fail")
})

test("wording evidence quotes public names and protects private controls, labels and fixtures", async (t) => {
  const b = await launch()
  t.after(() => b.close())
  const page = await b.newPage()
  const res = resolve("sample")
  await page.goto(entry(res))
  await page.setContent(
    '<button id="submit" aria-label="Send">→</button>' +
      '<div role="alert" id="notice">Choose a publication date</div>' +
      '<button id="private" class="mask" aria-label="MaskedCanary">SilentCanary</button>' +
      '<span class="mask" id="label" hidden>SecretCanary</span><button aria-labelledby="label" id="linked">→</button>' +
      '<input id="pass" type="password" aria-label="PasswordCanary">' +
      '<button id="fixture">FixtureCanary</button><button id="email">alex@example.invalid</button>' +
      '<button id="unnamed"><span aria-hidden="true">→</span></button>',
  )
  const fixture = { data: "FixtureCanary", short: "Li" }
  const clean = scrubber(fixture)
  res.profile.masks = [".mask"]
  const view = new Observation(page, res, clean)
  assert.doesNotMatch(JSON.stringify(await view.snapshot()), /MaskedCanary|SecretCanary|SilentCanary/)
  const check = (id: string, args: Partial<Assertion> = {}, example?: string) =>
    measure(
      { op: "checkpoint", id, selector: "#" + id, state: "accessible-name", ...args },
      view,
      fixture,
      clean,
      new Prices(),
      example,
    )
  const same = await check("submit", { text: "Send" })
  assert.equal(same.status, "pass")
  assert.equal(same.actual, "The accessible name was “Send”.")
  assert.equal((await check("submit")).status, "review")
  assert.equal((await check("unnamed")).status, "fail")
  await assert.rejects(check("notice"), /Read the message with state text/)
  assert.equal((await check("notice", { state: "text" })).wording, "Choose a publication date")
  assert.equal((await check("notice", { strictTarget: true })).status, "fail")
  assert.equal((await check("notice", { text: "Error" })).status, "fail")
  for (const id of ["private", "linked", "pass", "fixture", "email"]) {
    assert.equal((await check(id)).wording, undefined)
    const row = await check(id, { text: "Send" })
    assert.equal(row.status, "fail")
    assert.match(row.actual, /privacy/)
    assert.doesNotMatch(row.actual, /Canary|@|characters/)
  }
  const alias = await check("fixture", { from: "data" })
  assert.equal(alias.status, "pass")
  assert(!alias.actual.includes(fixture.data))
  const example = wordingExample("A Spanish name such as « Enviar ».", "Enviar")
  assert.equal(example, "Enviar")
  assert.equal(wordingExample("Use exactly “Send”", "Send"), undefined)
  assert.equal(wordingExample("For items such as “Posts” use exactly “Send”.", "Send"), undefined)
  assert.equal(wordingExample("For items such as “Posts” use “Send”.", "Send"), undefined)
  assert.equal(wordingExample("Use a verb, e.g. Send.", "Send"), "Send")
  const different = await check("submit", { text: "Enviar" }, example)
  assert.equal(different.status, "review")
  assert.equal(different.wording, "Send")
  assert.match(different.actual, /“Send”/)
  assert.equal((await check("submit", { text: "Send" }, example)).status, "review")
  await page.locator("#submit").evaluate((e) => e.setAttribute("aria-label", "Mandar"))
  assert.equal((await check("submit", { text: "Enviar" }, example)).status, "review")
  assert.equal((await check("submit", { text: "Enviar" })).status, "fail")
  await page.locator("#submit").evaluate((e) => e.setAttribute("aria-label", "Enviar"))
  assert.equal((await check("submit", {}, example)).status, "pass")
  await page.locator("#submit").evaluate((e) => e.setAttribute("aria-label", "Li"))
  assert.match((await check("submit")).actual, /privacy/)
  assert.equal((await check("submit")).wording, undefined)
  await page.locator("#submit").evaluate((e) => (e.textContent = "Saved."))
  assert.equal((await check("submit", { state: "text" })).actual, "The visible text was “Saved.”")
  assert.equal(
    (await check("submit", { state: "text", text: "Done" })).actual,
    "The visible text was “Saved.” Expected “Done”.",
  )
})

function workspace(url: string) {
  return configSchema.parse({
    models: { executor: { model: "example/test", thinking: "low" } },
    environments: {
      studio: {
        url,
        ready: "#choose",
        readPaths: ["/bootstrap"],
        writePaths: ["/pay"],
        agentWritePaths: ["/drafts/"],
        allowModels: true,
        masks: ["#mask"],
        widths: [390],
        fixtures: { pair: { first: "SampleFirst", second: "SampleSecond" } },
        fixture: "pair",
      },
    },
  })
}
test("a typed browser session explores a custom picker, handles a form and records evidence without exposing fixture data", async (t) => {
  const app = await workshop()
  t.after(app.close)
  const cfg = workspace(app.url)
  const aims = [
    { id: "blocked", title: "Incomplete pair", expected: "Review is disabled." },
    { id: "details", title: "Review details", expected: "Two participants at 11:00 with fabric." },
    { id: "total", title: "Price", expected: "Two places cost €24." },
  ]
  const p = await plan(
    {
      target: "studio",
      goal: "Verify a pair booking",
      agentPlan: { strategy: "Review the booking", steps: ["Check price."], checkpoints: aims },
      usePi: true,
    },
    cfg,
  )
  const res = resolve(p.target, cfg)
  const browser = await launch()
  t.after(() => browser.close())
  const { page, traffic } = await openPage(browser, p, res, p.checks[0]!, 390)
  const rows: Finding[] = []
  const fixture = res.profile.fixtures.pair!
  const kit: Kit = {
    page,
    width: 390,
    fixture,
    record: (f) => rows.push(f),
    capture: async () => undefined,
    settle: () => settle(page),
    step: () => {},
    audit: async () => {},
  }
  const signal = new AbortController().signal
  const clean = scrubber(fixture)
  const scratch = new Scratch(clean)
  const opts = { kit, signal, scratch, plan: p, res, traffic, id: randomUUID(), clean }
  const audit = new QualityMonitor(
    kit,
    traffic,
    () => true,
    () => {},
  )
  const context = new BrowserSession({ ...opts, quality: audit })
  // Page timing can already be available after the async bootstrap.
  assert(!context.state.qualityAlreadyReported?.some((s) => s.includes("1 button")))
  await page.evaluate(() => {
    const icon = document.createElement("button")
    icon.id = "unnamed"
    icon.style.cssText = "position:fixed;left:2px;top:2px"
    document.body.append(icon)
  })
  await audit.sample([])
  const inspected = await context.inspect()
  assert(inspected.qualityAlreadyReported?.some((s) => s.includes("1 button")))
  assert.deepEqual(context.state.qualityAlreadyReported, inspected.qualityAlreadyReported)
  assert(!JSON.stringify(inspected.qualityAlreadyReported).includes("masked-canary"))
  const observations: Finding[] = []
  const observer = new BrowserSession({
    ...opts,
    kit: { ...kit, issue: (f) => observations.push(f), capture: async () => "shot-1.png" },
  })
  const note = {
    op: "observe",
    impact: "A screen reader cannot identify the action.",
    title: "Control label",
    expected: "A named action",
    actual: "The action has no name.",
  }
  await observer.dispatch({ ...note, id: "issue", selector: "#unnamed" })
  await observer.dispatch({ ...note, id: "general" })
  await observer.dispatch({ ...note, id: "missing", selector: "#gone" })
  assert.equal(observations[0]?.regions?.length, 1)
  assert.equal(observations[1]?.regions, undefined)
  assert.equal(observations[2]?.regions, undefined)
  await page.locator("#unnamed").evaluate((el) => el.remove())
  const session = new BrowserSession(opts)
  const view = await session.inspect()
  assert(scratch.files["page.json"])
  const status = {
    op: "checkpoint",
    id: "title-visible",
    title: "Title",
    expected: "Workshop is visible.",
    state: "visible",
    selector: 'div:text-is("Printmaking workshop")',
  }
  await assert.rejects(session.dispatch(status), /phrase is visible/)
  assert.equal(rows.length, 0)
  const checkText = (selector: string, strictTarget = false) =>
    measure(
      { op: "checkpoint", id: "title-visible", selector, state: "visible", strictTarget },
      new Observation(page, res, clean),
      fixture,
      clean,
      new Prices(),
    )
  assert.equal((await checkText(status.selector, true)).status, "fail")
  assert.equal((await checkText(':text-is("Printmaking workshop")')).status, "pass")
  assert.equal((await checkText('div:text-is("Nonexistent title")')).status, "fail")
  assert(!JSON.stringify(view).includes("masked-canary"))
  assert.equal(view.controls.filter((c) => c.name === "Dismiss").length, 1)
  assert(view.controls.some((c) => c.role === "spinbutton" && c.activeItem === "9"))
  assert(!view.controls.some((c) => c.name === "Pay now"))
  await session.dispatch({ op: "click_text", text: "Dismiss" })
  assert(!(await page.locator("#banner").isVisible()))
  const id = view.controls.find((c) => c.name === "First participant")!.ref
  await session.dispatch({ op: "fill", ref: id, from: "first" })
  await session.dispatch({ op: "click", role: "button", name: "Add participant" })
  await session.dispatch({
    op: "checkpoint",
    role: "button",
    name: "Review booking",
    id: "blocked",
    state: "disabled",
  })
  const result = await session.batch([
    {
      op: "fill_form",
      fields: [
        { label: "First participant", from: "first" },
        { label: "Second participant", from: "second" },
      ],
    },
    { op: "select", label: "Material", option: "Fabric" },
    { op: "wheel", role: "spinbutton", dy: 70 },
    { op: "wait", ms: 125 },
    { op: "drag", selector: "#clock", dy: -35 },
    { op: "click", role: "button", name: "Review booking" },
    { op: "checkpoint", id: "details", state: "contains", text: "2 participants · fabric · 11:00" },
    { op: "checkpoint", id: "total", selector: "#total", state: "text", text: "Total €24" },
  ])
  assert(!result.error, JSON.stringify(result))
  assert.deepEqual(
    rows.map((f) => f.status),
    ["pass", "pass", "fail"],
  )
  assert(rows[2]?.actual.includes("Total €12"))
  assert(session.recording?.actions.every((a) => !("ref" in a)))
  assert(!JSON.stringify([scratch.files, rows, session.recording]).includes("SampleFirst"))
  // A value echoed by a test page should compare locally before the model sees the scrubbed output.
  await page.evaluate((name) => {
    const greeting = document.createElement("p")
    greeting.id = "greeting"
    greeting.innerText = "Welcome " + name
    document.body.append(greeting)
  }, fixture.first!)
  const echo = {
    op: "checkpoint",
    title: "Echo",
    state: "contains",
    from: "first",
    expected: "The fixture name is displayed.",
  }
  await session.dispatch({ ...echo, id: "field-echo", selector: "#greeting" })
  await session.dispatch({ ...echo, id: "page-echo" })
  assert.deepEqual(
    rows.slice(-2).map((row) => row.status),
    ["pass", "pass"],
  )
  assert(
    !JSON.stringify([await session.inspect(), scratch.files, rows, session.recording]).includes(
      "SampleFirst",
    ),
  )
  await assert.rejects(session.dispatch({ op: "click_text", text: "Pay now" }), /sensitive/)
  await assert.rejects(
    session.dispatch({ op: "press", role: "button", name: "Pay now", key: "Enter" }),
    /sensitive/,
  )
  await assert.rejects(session.dispatch({ op: "evaluate", body: "ignored" }))
  assert(!app.received.includes("POST /pay"))
  await session.dispatch({ op: "back" })
  await session.dispatch({ op: "type", label: "First participant", text: "Changed" })
  assert.equal(await page.locator("#first").inputValue(), "Changed")
  await session.dispatch({ op: "reset" })
  assert.equal(await page.locator("#first").inputValue(), "")
  await page.evaluate(() => {
    history.replaceState(null, "", "#article")
    sessionStorage.setItem("reader", "active")
    document.body.dataset.beforeRefresh = "yes"
  })
  const changes = traffic.documentChanges
  await session.dispatch({ op: "reload" })
  assert.equal(traffic.documentChanges, changes! + 1)
  assert.deepEqual(
    await page.evaluate(() => [location.hash, sessionStorage.reader, document.body.dataset.beforeRefresh]),
    ["#article", "active", undefined],
  )
  assert.equal(session.steps.at(-1), "Reload the current page")
  assert.equal(session.recording?.actions.at(-1)?.op, "reload")
  const watched = {
    op: "watch_reload",
    id: "notice",
    text: "Dismiss",
    title: "Banner during reload",
    expected: "The banner stays hidden.",
    ms: 120,
  }
  await session.dispatch(watched)
  assert.equal(rows.at(-1)?.status, "fail", rows.at(-1)?.actual)
  assert.equal(rows.at(-1)?.evidence, undefined)
  assert.equal(session.recording?.actions.at(-1)?.op, "watch_reload")
  await assert.rejects(
    session.dispatch({ ...watched, id: "masked", text: "[fixture first]" }),
    /public phrase/,
  )
  const after = traffic.documentChanges
  const switchTab = { op: "guest_tab", tab: "second" }
  const guestTab = async () => assert.fail("The blocked tab action was attempted.")
  for (const plan of [
    { ...p, effect: "commit" as const },
    { ...p, inputKeys: ["temporary"] },
    { ...p, account: "signed-in" },
  ]) {
    const restricted = new BrowserSession({ ...opts, plan, guestTab })
    assert.equal(restricted.state.guestTab, undefined)
    await assert.rejects(restricted.dispatch(switchTab), /guest interaction/)
  }
  traffic.postNavigation = true
  await assert.rejects(new BrowserSession({ ...opts, guestTab }).dispatch(switchTab), /form POST/)
  await assert.rejects(session.dispatch({ ...watched, id: "again" }), /form POST/)
  traffic.postNavigation = false
  const submitting = new BrowserSession({ ...opts, plan: { ...p, effect: "commit" } })
  await assert.rejects(submitting.dispatch(watched), /submitting test/)
  assert.equal(traffic.documentChanges, after)
  // A saved positional field must stop if the same DOM slot now has a different identity.
  const recorded = session.recording?.anchors?.[1]
  await page.locator("#first").evaluate((el) => el.setAttribute("placeholder", "Changed field"))
  assert(recorded)
  await assert.rejects(
    session.dispatch({ op: "fill", selector: "#first", text: "Should never appear" }, recorded),
    /control changed/,
  )
  assert.equal(await page.locator("#first").inputValue(), "")
  await page.locator("#first").evaluate((el) => el.removeAttribute("placeholder"))
  if (runtimes().includes("Python")) {
    const tool = session.tools().find((t) => t.name === "qa_browser_script")!
    await tool.run({
      name: "driver.py",
      code: `import qa
assert qa.look()["headings"] == ["Printmaking workshop"]
qa.fill(label="First participant", text="Scripted")
qa.checkpoint(id="script",title="Scripted field",expected="Filled",label="First participant",state="value",text="Scripted")
`,
    })
    assert.equal(rows.at(-1)?.status, "pass")
  }
  // Bind the live amount once. A later action reuses the id, never a copied price.
  await page.evaluate(() => {
    const card = document.createElement("article")
    card.innerHTML =
      '<h3>Day session</h3><span><span id="price"><span>€</span><span>18.50</span></span></span>'
    document.body.append(card)
  })
  const check = { op: "checkpoint", selector: "#price", title: "Live price", expected: "The correct fare" }
  await assert.rejects(
    session.dispatch({ ...check, id: "with-text", state: "price", text: "€18.50" }),
    /Omit text/,
  )
  await assert.rejects(
    session.dispatch({ ...check, id: "unrelated", state: "visible", against: "first-price" }),
    /Only price/,
  )
  const priceRef = (await session.inspect()).controls.find((c) => c.price && c.name.includes("18.50"))
  assert(priceRef)
  await assert.rejects(
    session.dispatch({ ...check, id: "literal", selector: 'span:has-text("€18.50")#price', state: "price" }),
    /stable locator/,
  )
  session.required.push({
    id: "first-price",
    title: "Price before editing",
    expected: "Measure the initial price.",
  })
  await session.dispatch({
    ...check,
    selector: undefined,
    ref: priceRef.ref,
    id: "first-price",
    state: "price",
    currency: "EUR",
  })
  assert.match(rows.at(-1)!.actual, /Day session.+€18.50/)
  const before = session.recording?.anchors?.at(-1)
  assert(before)
  await page.locator("#price").evaluate((e) => {
    e.textContent = "18,49 EUR"
  })
  session.required.push(
    { id: "now-lower", title: "Discount", expected: "The price decreased." },
    { id: "unchanged", title: "Price kept", expected: "The price stayed the same." },
  )
  const priced = await session.batch([
    { ...check, id: "now-lower", state: "lower-price", against: "first-price" },
    { ...check, id: "unchanged", state: "same-price", against: "first-price" },
  ])
  assert.equal(priced.error, undefined)
  assert.deepEqual(
    rows.slice(-3).map((r) => r.status),
    ["pass", "pass", "fail"],
  )
  assert.match(rows.at(-1)!.actual, /The price fell from €18.50 to 18,49 EUR. Expected the same price./)
  assert.doesNotMatch(rows.at(-1)!.actual, /first-price|#price/)
  assert.deepEqual(rows.at(-1)!.priceProof, {
    amount: "18.49",
    currency: "EUR",
    comparison: { against: "first-price", amount: "18.50", currency: "EUR", relation: "lower" },
  })
  assert((session.recording?.actions ?? []).some((a) => a.op === "checkpoint" && a.against === "first-price"))
  assert.equal(session.recording?.anchors?.at(-1), before)
  await page.getByText("Day session", { exact: true }).evaluate((e) => {
    e.textContent = "Evening session"
  })
  await assert.rejects(
    session.dispatch({ ...check, id: "reordered", state: "price" }, before),
    /control changed/,
  )
  const ephemeral = randomUUID()
  await page.evaluate((id) => {
    const block = document.createElement("section")
    block.id = "active-panel-" + id
    block.innerHTML = "<button>Inspect panel</button>"
    document.body.append(block)
  }, ephemeral)
  const panel = (await session.inspect()).controls.find((c) => c.name === "Inspect panel")
  assert(panel)
  await session.dispatch({ op: "focus", ref: panel.ref })
  const selection = session.recording?.actions.at(-1),
    fingerprint = session.recording?.anchors?.at(-1)
  assert(selection?.op === "focus" && selection.selector && !selection.selector.includes(ephemeral))
  assert(fingerprint)
  await page.locator("#active-panel-" + ephemeral).evaluate((el, id) => {
    el.id = "active-panel-" + id
  }, randomUUID())
  await session.dispatch(selection, fingerprint)
  const latest = (await session.inspect()).controls.find((c) => c.name === "Inspect panel")
  assert(latest)
  await session.dispatch({ op: "click", ref: latest.ref })
  const named = session.recording?.actions.at(-1),
    identity = session.recording?.anchors?.at(-1)
  assert.deepEqual(named, { op: "click", role: "button", name: "Inspect panel" })
  assert(identity)
  await page.getByText("Inspect panel", { exact: true }).evaluate((el) => {
    const newer = document.createElement("section")
    newer.append(el)
    document.body.prepend(newer)
  })
  await session.dispatch(named, identity)
  // A control underneath many component wrappers must be usable by ref,
  // even when an exceptionally long path cannot be stored for replay.
  const nested = async (depth: number) => {
    await page.evaluate((depth) => {
      let parent = document.body
      for (let i = 0; i < depth; i++) parent = parent.appendChild(document.createElement("test-panel"))
      const button = parent.appendChild(document.createElement("button"))
      button.textContent = "Panel " + depth
      button.onfocus = () => {
        document.body.dataset.active = String(depth)
      }
    }, depth)
    const control = (await session.inspect()).controls.find((c) => c.name === "Panel " + depth)
    assert(control)
    await session.dispatch({ op: "focus", ref: control.ref })
    assert.equal(await page.locator("body").getAttribute("data-active"), String(depth))
  }
  await nested(24)
  const saved = session.recording?.actions.at(-1)
  assert(saved?.op === "focus" && saved.selector && saved.selector.length <= 480)
  await nested(56)
  assert.equal(session.recording, undefined)
  await assert.rejects(session.dispatch({ op: "click", selector: "a".repeat(481) }), /480/)
  await page.goto("about:blank")
  await assert.rejects(session.dispatch({ op: "look" }), /allowed origin/)
  await assert.rejects(session.dispatch({ op: "back" }), /allowed origin/)
  await session.dispatch({ op: "reset" })
  assert.equal(page.url(), app.url)
  assert((await session.inspect()).headings.includes("Printmaking workshop"))
  let freshCalls = 0
  const newGuest = async () => {
    freshCalls++
  }
  for (const restricted of [
    { ...p, effect: "commit" as const },
    { ...p, account: "signed-in" },
  ]) {
    const guarded = new BrowserSession({ ...opts, plan: restricted, freshGuest: newGuest })
    await assert.rejects(guarded.dispatch({ op: "fresh_guest" }), /only once/)
  }
  const restricted = new BrowserSession({
    ...opts,
    traffic: { ...traffic, postNavigation: true },
    freshGuest: newGuest,
  })
  await assert.rejects(restricted.dispatch({ op: "fresh_guest" }), /form POST/)
  assert.equal(freshCalls, 0)
  const guest = new BrowserSession({ ...opts, freshGuest: newGuest })
  const oldRef = (await guest.inspect()).controls[0]!.ref
  await guest.dispatch({ op: "focus", ref: oldRef })
  await guest.dispatch({ op: "fresh_guest" })
  assert(!guest.state.page?.controls.some((c) => c.ref === oldRef))
  await assert.rejects(guest.dispatch({ op: "focus", ref: oldRef }), /Unknown ref/)
  assert.equal(freshCalls, 1)
  session.remaining = 1
  await session.dispatch({ op: "look" })
  await assert.rejects(session.dispatch({ op: "click", ref: 1 }), LimitReached)
  assert.equal(session.remaining, 0)
  assert.equal(p.maxSteps, MAX_STEPS)
})

test("SPA reads and agent writes are separate from recipe privileges and diagnostics do not leak queries", async (t) => {
  const app = await workshop()
  t.after(app.close)
  const cfg = workspace(app.url + "?extra=1")
  saveConfig(cfg)
  const res = resolve("studio", cfg)
  const p = await plan({
    target: "studio",
    goal: "Read page",
    checks: ["layout", "render"],
    usePi: false,
    widths: [390, 1024],
  })
  const check = p.checks[0]!
  const agent = { ...check, id: "agent", effect: "interact" as const }
  assert(permitted(app.url + "bootstrap?query=a", "POST", false, res, check))
  assert(!permitted(app.url + "bootstrap", "DELETE", false, res, check))
  assert(!permitted(app.url + "bootstrap", "POST", true, res, check))
  const rootOnly = { ...res, profile: { ...res.profile, readPaths: ["/"], agentWritePaths: ["/"] } }
  assert(permitted(app.url, "POST", false, rootOnly, check))
  assert(!permitted(app.url + "pay", "POST", false, rootOnly, check))
  assert(!permitted(app.url + "pay", "POST", false, rootOnly, agent))
  assert(!permitted(app.url + "bootstrap-other", "POST", false, res, check))
  assert(!permitted("https://other.invalid/bootstrap", "POST", false, res, check))
  assert(!permitted(app.url + "pay", "POST", false, res, agent))
  assert(permitted(app.url + "drafts/1", "PUT", false, res, agent))
  assert(!permitted(app.url + "drafts/1", "PUT", false, res, check))
  assert.equal(
    blockedLocation("https://other.invalid/asset?token=a#hash", app.url),
    "https://other.invalid/asset",
  )
  const r = await start(p).done
  assert.equal(r.verdict, "inconclusive")
  assert.equal(r.coverage.reached, 4)
  const network = groups(r).filter((g) => g.name === "restricted")
  assert.equal(network.length, 1)
  assert.deepEqual(
    network[0]?.rows.map((o) => o.width),
    [390, 1024],
  )
  assert.deepEqual(network[0]?.rows[0]?.blockedDetails, ["POST /telemetry"])
  assert(!JSON.stringify(r).includes("private-canary"))
  assert(!app.received.includes("POST /telemetry"))
  assert(r.events.some((e) => e.text === "Blocked POST /telemetry"))
  cfg.environments.studio!.readPaths = []
  delete cfg.environments.studio!.ready
  saveConfig(cfg)
  const setup = await start(await plan({ target: "studio", goal: "Read", checks: ["render"], usePi: false }))
    .done
  assert(setup.rows.some((r) => r.blockedDetails?.includes("POST /bootstrap")))
  assert(!JSON.stringify(setup).includes("local-canary"))
})

test("rounded corners do not count as overlays, but an independent button still does", async (t) => {
  const browser = await launch()
  t.after(() => browser.close())
  const page = await browser.newPage()
  await page.setContent(`<button style="width:48px;height:48px;border-radius:50%">Up</button>`)
  const traffic = { denied: 0, blockedDetails: [], failures: 0, exceptions: 0 }
  const clean = await probe(page, "hit-test", traffic)
  assert.equal(clean.status, "pass")
  assert.equal(clean.boxes?.length, 0)
  await page
    .locator("body")
    .evaluate((el) =>
      el.insertAdjacentHTML(
        "beforeend",
        '<button style="position:absolute;left:25px;top:15px;width:50px;height:40px">Next</button>',
      ),
    )
  const blocked = await probe(page, "hit-test", traffic)
  assert.equal(blocked.status, "review")
  assert.equal(blocked.boxes?.length, 2)
  assert.deepEqual(blocked.boxes?.[1], { x: 25, y: 15, width: 50, height: 40 })
})

test("a visible caption identifies an unnamed field without asserting accessibility or copying secrets", async (t) => {
  const b = await launch()
  t.after(() => b.close())
  const page = await b.newPage()
  await page.setContent(`<style>select {display:block}</style>
    <div>Page length</div><select id="size"><option>Short</option></select>
    <div class="sensitive">Private label</div><select id="private"><option>Secret</option></select>
    <div>Missing from view</div><select style="margin-top:76px" id="distant"><option>Enabled</option></select>
    <div hidden>Hidden label</div><select id="hidden"><option>Data</option></select>
    <div>Access key</div><input id="pass" type="password">
    <div>Draft value</div><textarea class="sensitive" id="masked"></textarea>`)
  const clean = (s: string) => s
  const res = resolve("sample")
  res.profile.masks = [".sensitive"]
  const view = new Observation(page, res, clean)
  const visible = (id: string) =>
    measure({ op: "checkpoint", id, selector: "#" + id, state: "visible" }, view, {}, clean, new Prices())
  const label = await visible("size")
  assert.equal(label.status, "pass")
  assert.match(label.actual, /nearby text "Page length"/)
  const accessible = await measure(
    { op: "checkpoint", id: "name", selector: "#size", state: "accessible-name", text: "Page length" },
    view,
    {},
    clean,
    new Prices(),
  )
  assert.equal(accessible.status, "fail")
  for (const id of ["private", "distant", "hidden", "pass", "masked"]) {
    const row = await visible(id)
    assert.equal(row.status, "pass")
    assert.doesNotMatch(row.actual, /nearby text|Secret|Private|value|Hidden label|Access key/)
  }
})

test("selected filters, current links and list rows stay measurable after a state change", async (t) => {
  const b = await launch()
  t.after(() => b.close())
  const page = await b.newPage()
  const res = resolve("sample")
  await page.goto(entry(res))
  await page.setContent(`<button aria-pressed="false" onclick="this.setAttribute('aria-pressed','true')">Drafts</button>
    <div role="tab" aria-selected="true">Settings</div>
    <a aria-current="page" href="/home">Home</a>
    <ul aria-label="Orders"><li>Blue</li><li hidden>Red</li></ul>
    <button id="empty">Unmarked</button><button id="half" aria-pressed="mixed">Half</button>
    <button id="both" aria-pressed="true" aria-selected="false">Conflict</button>
    <select id="color"><option>Amber</option></select>`)
  const clean = (s: string) => s
  const view = new Observation(page, res, clean)
  const snapshot = await view.snapshot()
  const chip = snapshot.controls.find((c) => c.name === "Drafts")
  assert.equal(chip?.pressed, "false")
  assert.equal(snapshot.controls.find((c) => c.name === "Settings")?.ariaSelected, "true")
  assert.equal(snapshot.controls.find((c) => c.name === "Home")?.current, "page")
  const check = (args: Partial<Assertion>) =>
    measure({ op: "checkpoint", id: "state", state: "active", ...args }, view, {}, clean, new Prices())
  const button = { role: "button" as const, name: "Drafts" }
  assert.equal((await check(button)).status, "fail")
  assert.equal((await check({ ...button, state: "inactive" })).status, "pass")
  await page.getByRole("button", { name: "Drafts" }).click()
  assert.match((await check({ ref: chip!.ref })).actual, /aria-pressed=true/)
  assert.equal((await check({ ...button, state: "selected" })).status, "pass")
  assert.equal((await check({ role: "tab", name: "Settings" })).status, "pass")
  assert.equal((await check({ role: "link", name: "Home" })).status, "pass")
  assert.equal((await check({ role: "listitem", state: "count", text: "1" })).status, "pass")
  for (const selector of ["#empty", "#half", "#both"])
    await assert.rejects(check({ selector, state: "inactive" }), /unambiguous/)
  assert.equal((await check({ selector: "#color", state: "selected", text: "Amber" })).status, "pass")
  await assert.rejects(check({ ...button, state: "selected", text: "true" }), /native select/)
  await assert.rejects(check({ ...button, text: "true" }), /Omit text/)
})

test("whole-page matches say where a fixture was found without revealing it or treating a toast as a list item", async (t) => {
  const browser = await launch()
  t.after(() => browser.close())
  const page = await browser.newPage()
  const fixture = { title: "Willow Street 413" }
  const clean = scrubber(fixture)
  const res = resolve("sample")
  await page.goto(entry(res))
  const view = new Observation(page, res, clean)
  const read = (selector?: string) =>
    measure(
      { op: "checkpoint", id: "draft", state: "contains", from: "title", selector },
      view,
      fixture,
      clean,
      new Prices(),
    )
  await page.setContent(`<p>Some  other    text</p>
  <ul><li><b>${fixture.title}</b><small>Draft</small></li></ul>
  <span role="status">Saved</span>`)
  for (const selector of ["body", undefined]) {
    const row = await read(selector)
    assert.equal(row.status, "pass")
    assert.match(row.actual, /Exact text inside list item/)
    assert(!row.actual.includes(fixture.title))
  }
  await page.locator("ul").evaluate((el) => el.remove())
  await page.locator("[role=status]").evaluate((el, n) => (el.textContent = "Added " + n), fixture.title)
  const message = await read()
  assert.match(message.actual, /Matching text inside status or alert/)
  assert(!message.actual.includes("list item"))
  assert(!message.actual.includes(fixture.title))
  assert(!("contexts" in (await view.snapshot())))
})

test("recorded checks survive new dialog IDs and switch order, but still measure changed text and state", async (t) => {
  const b = await launch()
  t.after(() => b.close())
  const p = await plan({ target: "sample", goal: "Check settings", checks: ["render"], widths: [390] })
  const res = resolve("sample")
  const { page, traffic } = await openPage(b, p, res, p.checks[0]!, 390)
  const clean = (s: string) => s
  const kit: Kit = {
    page,
    width: 390,
    fixture: {},
    record: () => {},
    capture: async () => undefined,
    settle: async () => {},
    step: () => {},
    audit: async () => {},
  }
  const session = new BrowserSession({
    kit,
    res,
    plan: p,
    traffic,
    clean,
    signal: new AbortController().signal,
    scratch: new Scratch(clean),
    id: randomUUID(),
  })
  await page.setContent(
    '<main><h2>Home</h2></main><dialog open><h2 id="modal-title-xyzqbrh">Settings</h2><button role="switch" id="toggle-37ahj5h" aria-checked="false">Alerts</button><button role="switch" aria-checked="false">Music</button></dialog>',
  )
  const controls = (await session.inspect()).controls
  const ref = (name: string) => controls.find((c) => c.name === name)!.ref
  await session.dispatch({
    op: "checkpoint",
    id: "present",
    title: "Prompt",
    expected: "Settings should appear",
    ref: ref("Settings"),
    state: "visible",
  })
  await session.dispatch({
    op: "checkpoint",
    id: "heading",
    title: "Dialog title",
    expected: "Settings",
    ref: ref("Settings"),
    state: "text",
    text: "Settings",
  })
  await session.dispatch({
    op: "checkpoint",
    id: "alerts",
    title: "Alerts",
    expected: "Off",
    ref: ref("Alerts"),
    state: "unchecked",
  })
  const recording = session.recording!
  assert(!JSON.stringify(recording).includes("xyzqbrh"))
  assert(!JSON.stringify(recording).includes("37ahj5h"))
  assert.deepEqual(recording.actions[0], {
    op: "checkpoint",
    id: "present",
    title: "Prompt",
    expected: "Settings should appear",
    role: "heading",
    name: "Settings",
    state: "visible",
  })
  assert.deepEqual(
    session.findings.map((x) => x.status),
    ["pass", "pass", "pass"],
  )
  await page.locator("dialog h2").evaluate((h) => {
    h.id = "modal-heading-changed"
  })
  const same = new BrowserSession(session.options)
  await same.dispatch(recording.actions[0])
  assert.equal(same.findings[0]?.status, "pass")
  await page.setContent(
    '<dialog open><h2 id="modal-title-plk6a2z">Other</h2><button role="switch" aria-checked="false">Music</button><button role="switch" aria-checked="true" id="new-toggle">Alerts</button></dialog>',
  )
  const replay = new BrowserSession(session.options)
  for (const action of recording.actions) await replay.dispatch(action)
  assert.deepEqual(
    replay.findings.map((x) => x.status),
    ["fail", "fail", "fail"],
  )
  await page.locator("dialog").evaluate((el) => el.insertAdjacentHTML("beforeend", "<h2>Second</h2>"))
  const ambiguous = new BrowserSession(session.options)
  await assert.rejects(ambiguous.dispatch(recording.actions[1]), /Multiple visible/)
  const heading = (await session.inspect()).controls.find((c) => c.name === "Other")!
  assert.equal(await session.view.headingTarget(heading.ref), undefined)
})

test("a recording preserves the distinction between example wording and mandatory copy", async () => {
  const clauses = ["A Spanish accessible name such as “Guardar”.", "The button must read exactly “Guardar”."]
  const p = await plan({
    target: "sample",
    goal: clauses.join("\n"),
    widths: [390],
    usePi: false,
    recording: {
      actions: ["name", "copy"].map((id) => ({
        op: "checkpoint",
        id,
        selector: "#save",
        state: id === "name" ? "accessible-name" : "text",
        text: "Guardar",
      })),
      checkpoints: ["name", "copy"].map((id, i) => ({
        id,
        title: id,
        expected: "A generated explanation.",
        requirement: clauses[i],
      })),
    },
  })
  const run = await start(p).done
  assert.equal(run.coverage.reached, 2)
  const name = run.rows.find((r) => r.id === "name")!
  assert.equal(name.status, "review")
  assert.equal(name.expected, clauses[0])
  assert.equal(name.actual, "The accessible name was “Save”.")
  assert.equal(name.wording, "Save")
  assert.equal(name.wordingReview, undefined)
  assert.doesNotMatch(name.steps!.at(-1)!, /Guardar/)
  assert.equal(run.rows.find((r) => r.id === "copy")!.status, "fail")
})

test("accepted wording is exact, optional and limited to one semantic check at one width", async () => {
  const goal = "Use an English label for saving."
  const base = {
    target: "sample",
    goal,
    widths: [390],
    usePi: false,
    recording: {
      actions: ["name", "copy"].map((id) => ({
        op: "checkpoint",
        id,
        selector: "#save",
        state: id === "name" ? "accessible-name" : "text",
      })),
      checkpoints: ["name", "copy"].map((id) => ({ id, title: id, expected: goal, requirement: goal })),
    },
  }
  const quote = { id: "name", width: 390, quote: "Save" }
  const accepted = (...values: (typeof quote)[]) => ({
    ...base,
    recording: { ...base.recording, acceptedWording: values },
  })
  const other = { ...quote, id: "copy", quote: "Save now" }
  const r = await start(await plan(accepted(quote, other))).done
  assert.equal(r.verdict, "review")
  const match = r.rows.find((row) => row.id === "name")!
  assert.equal(match.status, "pass")
  assert.match(match.actual, /matched the wording accepted/)
  const changed = r.rows.find((row) => row.id === "copy")!
  assert.equal(changed.status, "review")
  assert.equal(changed.wording, "Save")
  assert.match(changed.advice!, /wording changed/)
  const plain = await start(await plan(base)).done
  assert.equal(plain.rows.find((row) => row.id === "name")!.status, "review")
  const p = accepted(quote)
  for (const invalid of [
    accepted(quote, quote),
    accepted({ ...quote, id: "unknown" }),
    { ...p, widths: [390, 1280] },
    accepted({ ...quote, width: 720 }),
    {
      ...p,
      recording: {
        ...p.recording,
        actions: p.recording.actions.map((a) => ({ ...a, text: "Required literal" })),
      },
    },
  ])
    await assert.rejects(plan(invalid), /Accepted wording/)
})

test("an interrupted replay identifies the step and the intended measurement in the summary", async () => {
  const p = await plan({
    target: "sample",
    goal: "Check a heading",
    widths: [390],
    usePi: false,
    recording: {
      actions: [{ op: "checkpoint", id: "heading", selector: "#unused", state: "text", text: "Settings" }],
      checkpoints: [{ id: "heading", title: "Settings title", expected: "Settings" }],
    },
  })
  const run = await start(p).done
  assert.equal(run.verdict, "inconclusive")
  assert.match(overview(run).fallback, /Recording stopped at step 1 of 1 · Settings title/)
  assert.match(overview(run).fallback, /390 px/)
  assert.doesNotMatch(overview(run).fallback, /Inspect the live controls/)
})

test("locked fields explain why an edit stopped without exposing input or skipping normal waits", async (t) => {
  const b = await launch()
  t.after(() => b.close())
  const p = await plan({ target: "sample", goal: "Edit a label", checks: ["render"], widths: [390] })
  const res = resolve(p.target)
  const { page, traffic } = await openPage(b, p, res, p.checks[0]!, 390)
  const clean = (s: string) => s
  const kit: Kit = {
    page,
    width: 390,
    fixture: {},
    record: () => {},
    capture: async () => undefined,
    settle: async () => {},
    step: () => {},
    audit: async () => {},
  }
  const session = new BrowserSession({
    kit,
    res,
    plan: p,
    traffic,
    clean,
    signal: new AbortController().signal,
    scratch: new Scratch(clean),
    id: randomUUID(),
  })
  await page.setContent(
    '<input id="locked" aria-label="Existing" readonly value="original-canary"><fieldset disabled><input id="blocked" aria-label="Inactive"></fieldset><input id="later" disabled aria-label="Loading">',
  )
  const snapshot = await session.inspect()
  assert(snapshot.controls.find((c) => c.name === "Existing")?.readOnly)
  assert(snapshot.controls.find((c) => c.name === "Inactive")?.disabled)
  assert(!JSON.stringify(snapshot).includes("original-canary"))
  await assert.rejects(
    session.dispatch({ op: "type", selector: "#locked", text: "attempt-canary" }),
    (e: Error) => e.message.includes("field was read-only") && !e.message.includes("canary"),
  )
  await assert.rejects(
    session.dispatch({ op: "fill", selector: "#blocked", text: "attempt-canary" }),
    (e: Error) => e.message.includes("field was disabled") && !e.message.includes("canary"),
  )
  assert.equal(await page.locator("#locked").inputValue(), "original-canary")
  assert.equal(await page.locator("#blocked").inputValue(), "")
  await page.evaluate(() => {
    setTimeout(() => document.getElementById("later")!.removeAttribute("disabled"), 250)
  })
  await session.dispatch({ op: "fill", selector: "#later", text: "ready" })
  assert.equal(await page.locator("#later").inputValue(), "ready")
})

test("an unavailable action identifies the expected control and captures the last safe screen", async () => {
  for (const screenshots of [true, false]) {
    const p = await plan({
      target: "sample",
      goal: "Go to Settings",
      widths: [390],
      usePi: false,
      screenshots,
      recording: {
        actions: [
          { op: "wait", selector: "#title" },
          { op: "wait", ms: 100, role: "button", name: "Export settings" },
          { op: "checkpoint", id: "heading", state: "visible", role: "heading", name: "Settings" },
        ],
        checkpoints: [{ id: "heading", title: "Settings title", expected: "Settings" }],
      },
    })
    const run = await start(p).done
    assert.equal(run.verdict, "inconclusive")
    const row = run.rows.find((r) => r.id === "unreached")!
    assert.match(row.actual, /step 2 of 3 · Wait for “Export settings”/)
    assert.equal(!!row.evidence, screenshots)
    assert.equal(row.regions, undefined)
    assert.equal(row.steps?.length, 1)
  }
})
