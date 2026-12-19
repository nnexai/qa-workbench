import "./support.ts"
import { test, type TestContext } from "node:test"
import assert from "node:assert/strict"
import { randomUUID } from "node:crypto"
import { init } from "../src/local.ts"
import { configSchema, type Finding } from "../src/model.ts"
import { plan, resolve } from "../src/plan.ts"
import { launch, newTraffic, settle } from "../src/browser.ts"
import { BrowserSession } from "../src/session.ts"
import { QualityMonitor } from "../src/quality.ts"
import { scrubber } from "../src/pi.ts"
import { Scratch } from "../src/scratch.ts"

init()
async function screen(t: TestContext, html: string, commit = false) {
  const cfg = configSchema.parse({
    models: { executor: { model: "test/executor", thinking: "low" } },
    environments: {
      preview: { url: "https://preview.invalid/", widths: [390], allowModels: true, pauseRedirects: true },
    },
  })
  const p = await plan(
    {
      target: "preview",
      goal: "Verify the form.",
      usePi: true,
      agentPlan: {
        strategy: "Edit the form.",
        steps: ["Inspect the control."],
        checkpoints: [{ id: "selection", title: "Selection", expected: "The correct choice is active." }],
      },
    },
    cfg,
    undefined,
    { allowCommit: commit },
  )
  const browser = await launch()
  t.after(() => browser.close())
  const page = await browser.newPage({ viewport: { width: 390, height: 800 } })
  const res = resolve("preview", cfg)
  await page.route("**/*", (route) => route.fulfill({ contentType: "text/html; charset=utf-8", body: html }))
  await page.goto(res.profile.url)
  const fixture = { code: "00897561" }
  const clean = scrubber(fixture)
  const rows: Finding[] = []
  const session = new BrowserSession({
    res,
    plan: p,
    traffic: newTraffic(),
    clean,
    scratch: new Scratch(clean, clean),
    id: randomUUID(),
    signal: new AbortController().signal,
    kit: {
      page,
      width: 390,
      fixture,
      settle: () => settle(page),
      capture: async () => undefined,
      step: () => {},
      record: (f) => rows.push(f),
      audit: async () => {},
    },
  })
  return { session, page, rows }
}

test("text activates the owning option and a switch does not open its nested link", async (t) => {
  const { session, page, rows } = await screen(
    t,
    `
    <style>
      [role=option] span {pointer-events:none}
      [role=switch] {position:relative;width:300px;height:40px;border:3px solid;margin-top:1000px}
      a {position:absolute;inset:0 25%;display:block}
      #covered a {inset:0}
    </style>
    <div role=option onclick="this.setAttribute('aria-selected','true')"><span>First choice</span></div>
    <div role=switch aria-checked=false tabindex=0 onclick="this.setAttribute('aria-checked','true')">
      Updates <a href="#details" onclick="event.stopPropagation()">Read details</a>
    </div>
    <div role=switch id=covered aria-checked=false><a href="#other">Other</a></div>
    <div id=box><button>Pay now</button></div>
    <label for=charge>Continue</label><input id=charge type=submit value="Pay now">
    <button><span>Delete account</span></button>
  `,
  )
  await session.dispatch({ op: "click_text", text: "First choice" })
  assert.equal(await page.locator("[role=option]").getAttribute("aria-selected"), "true")
  await session.dispatch({ op: "click", role: "switch", nth: 0 })
  await session.dispatch({ op: "checkpoint", role: "switch", nth: 0, state: "checked", id: "selection" })
  assert.equal(rows[0]?.status, "pass")
  await assert.rejects(session.dispatch({ op: "click", selector: "#covered" }), /contains another action/)
  await assert.rejects(session.dispatch({ op: "click", selector: "#box" }), /contains another action/)
  await assert.rejects(session.dispatch({ op: "click_text", text: "Continue" }), /sensitive/)
  await assert.rejects(session.dispatch({ op: "click_text", text: "Delete account" }), /sensitive/)
  assert.equal(new URL(page.url()).hash, "")
  await session.dispatch({ op: "click_text", text: "Read details" })
  assert.equal(new URL(page.url()).hash, "#details")
})

test(
  "redirect approval time is reserved for navigation and a trial never submits",
  { timeout: 14000 },
  async (t) => {
    const { session, page } = await screen(
      t,
      `
    <button disabled id=next>Continue</button>
    <button id=action onclick="this.dataset.count=Number(this.dataset.count||0)+1">Pay now</button>
  `,
      true,
    )
    const started = Date.now()
    await assert.rejects(session.dispatch({ op: "click", selector: "#next" }), /timed out/)
    assert(Date.now() - started < 9000)
    await session.dispatch({ op: "click", selector: "#action" })
    await assert.rejects(session.dispatch({ op: "click_text", text: "Pay now" }), /already attempted/)
    assert.equal(await page.locator("#action").getAttribute("data-count"), "1")
  },
)

test("an initial request for a guest does not throw away the fresh session and disable edits", async (t) => {
  const { session } = await screen(t, "<button>Choose</button>")
  let reopened = 0
  session.options.freshGuest = async () => {
    reopened++
  }
  await session.dispatch({ op: "look" })
  await session.dispatch({ op: "wait", ms: 50 })
  assert.equal(session.state.guestSession, "fresh on entry")
  assert.equal(session.state.freshGuestAvailable, false)
  await assert.rejects(session.dispatch({ op: "fresh_guest" }), /already started with a fresh guest/)
  assert.equal(reopened, 0)
  await session.dispatch({ op: "click_text", text: "Choose" })
  assert.equal(session.state.freshGuestAvailable, true)
  await session.dispatch({ op: "fresh_guest" })
  assert.equal(reopened, 1)
  assert.equal(session.state.guestSession, "read-only revisit")
  await assert.rejects(session.dispatch({ op: "fresh_guest" }), /only once/)
})

test("an observed rejection can fail a requirement, but an absent error never proves success", async (t) => {
  const { session, page, rows } = await screen(t, '<p role="alert">Could not complete the request.</p>')
  const rejected = {
    op: "checkpoint",
    id: "selection",
    role: "alert",
    state: "blocking-message",
    text: "Could not complete the request.",
  }
  await assert.rejects(
    session.dispatch({ op: "observe", id: "selection", actual: "Blocked", impact: "The form stopped." }),
    /measured checkpoint/,
  )
  await assert.rejects(session.dispatch({ ...rejected, text: "Could not" }), /not confirmed/)
  await assert.rejects(session.dispatch({ ...rejected, text: "00897561" }), /public/)
  await assert.rejects(session.dispatch({ ...rejected, id: "hypothesis" }), /planned id/)
  assert.equal(rows.length, 0)
  await session.dispatch(rejected)
  assert.equal(rows[0]?.status, "fail")
  assert.equal(rows[0]?.source, "browser")
  assert.equal(rows[0]!.actual, "The page reported “Could not complete the request.”")
  assert.equal(session.recording?.actions[0]?.op, "checkpoint")
  await page.getByRole("alert").evaluate((el) => (el.textContent = "Saved."))
  const replay = new BrowserSession(session.options)
  await assert.rejects(replay.dispatch(rejected), /not confirmed/)
  assert.equal(replay.missing.length, 1)
  await replay.dispatch({ op: "checkpoint", id: "selection", role: "alert", state: "text", text: "Saved." })
  assert.equal(rows.at(-1)?.status, "pass")
})

test("extra guesses stay available for review without becoming requirements on replay", async (t) => {
  const { session, rows } = await screen(t, '<button id="ready">Ready</button><input value="1234">')
  const extra = {
    op: "checkpoint",
    title: "Possible format",
    expected: "There may already be a separator.",
    state: "value",
    selector: "input",
  }
  const issues: Finding[] = []
  session.options.kit.issue = (f) => issues.push(f)
  await session.dispatch({ ...extra, id: "guess", text: "12-34" })
  await session.dispatch({ ...extra, id: "alternative", text: "1234" })
  await session.dispatch({ op: "click", selector: "#ready" })
  await session.dispatch({ op: "checkpoint", id: "selection", selector: "button", state: "enabled" })
  assert.equal(issues[0]?.status, "review")
  assert.match(issues[0]!.advice!, /extra comparison/)
  assert.deepEqual(
    rows.map((f) => [f.id, f.status]),
    [
      ["alternative", "pass"],
      ["selection", "pass"],
    ],
  )
  const recording = session.recording!
  assert.deepEqual(
    recording.actions.map((a) => a.op),
    ["click", "checkpoint"],
  )
  assert.deepEqual(
    recording.checkpoints.map((c) => c.id),
    ["selection"],
  )
  assert.equal(recording.anchors?.length, 2)
  assert(recording.anchors?.[0])
  assert.equal(session.missing.length, 0)
})

test("a replay highlights an error, verifies the positive outcome and flags a contradiction", async (t) => {
  const { session, page, rows } = await screen(
    t,
    '<p role="alert">Could not load the list.</p><button hidden>Choose</button>',
  )
  const action = {
    op: "checkpoint",
    id: "selection",
    role: "button",
    name: "Choose",
    state: "visible",
    failureText: "Could not load the list.",
  }
  session.options.kit.capture = async () => "shot-2.png"
  await assert.rejects(session.dispatch({ ...action, failureText: "00897561" }), /public/)
  await assert.rejects(session.dispatch({ ...action, state: "hidden" }), /visible success target/)
  await assert.rejects(session.dispatch({ ...action, text: "ignored" }), /visible success target/)
  await session.dispatch(action)
  assert.equal(rows.at(-1)?.status, "fail")
  assert.match(rows.at(-1)!.actual, /The page reported “Could not load the list\.”/)
  assert.match(rows.at(-1)!.actual, /“Choose” was missing/)
  assert.equal(rows.at(-1)?.regions?.length, 1)
  assert(!("highlight" in rows.at(-1)!))
  const replay = session.recording!.actions[0]!
  assert.deepEqual(replay, action)
  await page.locator("button").evaluate((el) => el.removeAttribute("hidden"))
  await new BrowserSession(session.options).dispatch(replay)
  assert.equal(rows.at(-1)?.status, "review")
  assert.match(rows.at(-1)!.actual, /also visible/)
  await page.locator("p").evaluate((el) => el.setAttribute("hidden", ""))
  await new BrowserSession(session.options).dispatch(replay)
  assert.equal(rows.at(-1)?.status, "pass")
  assert.doesNotMatch(rows.at(-1)!.actual, /Could not load/)
  await page.locator("button").evaluate((el) => el.setAttribute("hidden", ""))
  await new BrowserSession(session.options).dispatch(replay)
  assert.equal(rows.at(-1)?.status, "fail")
  assert.doesNotMatch(rows.at(-1)!.actual, /Could not load/)
})

test("a required comparison can depend on an extra measured baseline", async (t) => {
  const { session, rows } = await screen(t, '<span id="price">$19.00</span>')
  await session.dispatch({
    op: "checkpoint",
    id: "initial",
    title: "Before",
    expected: "Read the initial price.",
    selector: "#price",
    state: "price",
  })
  await session.dispatch({
    op: "checkpoint",
    id: "selection",
    selector: "#price",
    state: "same-price",
    against: "initial",
  })
  assert.deepEqual(
    session.recording?.checkpoints.map((c) => c.id),
    ["initial", "selection"],
  )
  assert.equal(rows.at(-1)?.actual, "The price stayed at $19.00.")
  assert.equal(rows.at(-1)?.priceProof?.comparison?.against, "initial")
})

test("digit checks preserve leading zeroes, ignore separators and protect values", async (t) => {
  const { session, rows, page } = await screen(
    t,
    `
    <label>Reference<input id="ref" value="00 89-75/61"></label>
    <input id="pass" type="password"><input id="card" autocomplete="cc-number">
  `,
  )
  const check = { op: "checkpoint", id: "selection", selector: "#ref", state: "digits", from: "code" }
  await assert.rejects(session.dispatch({ ...check, selector: "#pass" }), /Private fields/)
  await assert.rejects(session.dispatch({ ...check, selector: "#card" }), /non-payment/)
  await assert.rejects(session.dispatch({ ...check, from: undefined, text: "2-4" }), /digits only/)
  await session.dispatch(check)
  assert.equal(rows[0]?.status, "pass")
  const replay = new BrowserSession(session.options)
  await page.locator("#ref").fill("89-75/61")
  await replay.dispatch(check)
  assert.equal(rows.at(-1)?.status, "fail")
  assert(!JSON.stringify(rows).includes("897561"))
  assert(!JSON.stringify(rows).includes("89-75"))
  for (const bad of ["00:89:75:61", "-00897561", "00897561-"]) {
    await page.locator("#ref").fill(bad)
    await new BrowserSession(session.options).dispatch(check)
    assert.equal(rows.at(-1)?.status, "fail")
    assert(!JSON.stringify(rows.at(-1)).includes(bad))
  }
})

test("validity checks explain an accepted entry and retain browser constraints alongside ARIA", async (t) => {
  const { session, rows, page } = await screen(
    t,
    '<label>Reference<input required aria-invalid="false"></label>',
  )
  const check = { op: "checkpoint", id: "selection", label: "Reference", state: "invalid" }
  await session.dispatch(check)
  assert.equal(rows.at(-1)?.status, "pass")
  assert.match(rows.at(-1)!.actual, /“Reference” was marked invalid/)
  await page.locator("input").fill("value")
  await new BrowserSession(session.options).dispatch(check)
  assert.equal(rows.at(-1)?.status, "fail")
  assert.match(rows.at(-1)!.actual, /“Reference” was marked valid/)
  await page.locator("input").evaluate((el) => el.setAttribute("aria-invalid", "true"))
  await new BrowserSession(session.options).dispatch(check)
  assert.equal(rows.at(-1)?.status, "pass")
})

test("the pointer sample flags only an independent action at the center, without copying text or following a link", async (t) => {
  const { session, page, rows } = await screen(
    t,
    `<style>
      .box { width:300px;height:40px;position:relative }
      .child { display:block;position:absolute;inset:0 20% }
      .edge { left:86%;right:0 }
    </style>
    <div role=switch class=box aria-checked=false>Updates<a class=child tabindex=-1 href="#private"><span>Private label</span></a></div>
    <button class=box>Move<span class=child>Icon</span></button>
    <label class=box>Active<input type=checkbox></label>
    <div role=button class=box>Safe<a href="#other" class="child edge">Right</a></div>
    <div role=radio class=box aria-checked=false>Disabled<button disabled class=child>Disabled</button></div>
    <div role=button class=box>Safe<a href="#invisible" style="pointer-events:none" class=child>Inactive</a></div>`,
  )
  const { kit, traffic } = session.options
  kit.capture = async () => "shot-1.png"
  const warnings: Finding[] = []
  const monitor = new QualityMonitor(
    kit,
    traffic,
    () => true,
    (f) => warnings.push(f),
  )
  await monitor.sample([])
  await monitor.sample(["Wait for page"], { op: "wait", ms: 1 })
  const nested = warnings.filter((f) => f.id === "nested-action")
  assert.equal(nested.length, 1)
  assert.equal(nested[0]?.status, "review")
  assert.equal(nested[0]?.regions?.length, 2)
  assert.match(nested[0]!.actual, /center of a switch targets a link/)
  assert.doesNotMatch(JSON.stringify(nested), /private/i)
  assert.equal(new URL(page.url()).hash, "")
  await session.dispatch({ op: "checkpoint", role: "switch", id: "selection", state: "unobstructed" })
  assert.equal(rows.at(-1)?.status, "fail")
  await page.locator("[role=switch] a").evaluate((el) => el.remove())
  const later: Finding[] = []
  await new QualityMonitor(
    kit,
    traffic,
    () => true,
    (f) => later.push(f),
  ).sample([])
  assert(!later.some((f) => f.id === "nested-action"))
  await new BrowserSession(session.options).dispatch({
    op: "checkpoint",
    role: "switch",
    id: "selection",
    state: "unobstructed",
  })
  assert.equal(rows.at(-1)?.status, "pass")
})

test("price-sum reads and marks separate unmasked lines and total, then remeasures the recording", async (t) => {
  const { session, rows, page } = await screen(
    t,
    `<main>
 <div><span class="amount" id="a">€1,20</span></div>
 <strong class="amount" id="b">€1.20</strong>
 <strong class="amount" hidden>€9.00</strong>
 <p id="all">2.40 EUR</p>
 </main>`,
  )
  session.required[0]!.condition = "price-sum"
  session.options.kit.capture = async () => "shot-1.png"
  const attempt = {
    op: "checkpoint",
    id: "selection",
    state: "price-sum",
    selector: "#all",
    linePrices: ".amount",
  }
  await assert.rejects(session.dispatch({ ...attempt, linePrices: undefined, state: "price" }), /arithmetic/)
  await assert.rejects(session.dispatch({ ...attempt, linePrices: "#all" }), /separate/)
  await assert.rejects(session.dispatch({ ...attempt, linePrices: ["#a", "#a"] }), /once/)
  await assert.rejects(session.dispatch({ ...attempt, linePrices: ["#a", "#gone"] }), /exactly one/)
  await assert.rejects(
    session.dispatch({ ...attempt, linePrices: ".amount:has-text('€1')" }),
    /independently/,
  )
  session.options.res.profile.masks = ["#a"]
  await assert.rejects(session.dispatch(attempt), /unmasked/)
  session.options.res.profile.masks = []
  await session.dispatch(attempt)
  const first = rows[0]!
  assert.equal(first.status, "pass")
  assert.equal(first.regions?.length, 3)
  assert.deepEqual(first.sumProof, {
    lines: ["1.20", "1.20"],
    currency: "EUR",
    sum: "2.40",
    displayed: "2.40",
  })
  assert.match(first.actual, /1\.20 \+ 1\.20 = 2\.40 EUR/)
  const numbered = new BrowserSession(session.options)
  const prices = (await numbered.inspect()).controls.filter((a) => a.price)
  assert.equal(prices.length, 3)
  await numbered.dispatch({
    ...attempt,
    selector: undefined,
    ref: prices.at(-1)!.ref,
    linePrices: prices.slice(0, 2).map((p) => p.ref),
  })
  const replay = numbered.recording!
  assert.equal(replay.checkpoints[0]?.condition, "price-sum")
  const step = replay.actions[0]!
  assert(step.op === "checkpoint" && Array.isArray(step.linePrices))
  assert.deepEqual(step.linePrices, ["#a", "#b"])
  assert.doesNotMatch(JSON.stringify(replay), /1\.20|2\.40/)
  await page.locator("#b").evaluate((el) => (el.textContent = "€1.21"))
  await new BrowserSession(session.options).dispatch(step)
  const last = rows.at(-1)!
  assert.equal(last.status, "fail")
  assert.equal(last.sumProof?.sum, "2.41")
  assert.equal(last.sumProof?.displayed, "2.40")
  assert.match(last.actual, /The page showed 2\.40 EUR/)
})

test("a real Tab flags a silent digit rewrite, but skips formatting, rejected, private and replaced fields", async (t) => {
  const { session } = await screen(
    t,
    `<main>
    <label>Code<input id="format" onblur="this.value='01 23-45'"></label>
    <label>Hidden<input id="private" onblur="this.value='998877'"></label>
    <label>Rejected<input id="error" onblur="this.value='998877';this.setAttribute('aria-invalid','true')"></label>
    <label>Updated<input id="replace" onblur="this.outerHTML='&lt;input value=998877&gt;'"></label>
    <label>Reference<input id="ref" onblur="this.value='998877'"></label>
    <button>Continue</button></main>`,
  )
  const { kit, traffic, res } = session.options
  res.profile.masks = ["#private"]
  const issues: Finding[] = []
  kit.capture = async (options) => {
    assert(options?.mask?.some((m) => m.includes("input")))
    return "shot-1.png"
  }
  session.options.quality = new QualityMonitor(
    kit,
    traffic,
    () => true,
    (f) => issues.push(f),
  )
  for (const label of ["Code", "Hidden", "Rejected", "Updated", "Reference"]) {
    if (label === "Reference") {
      for (const [i, text] of Array.from("012345").entries())
        await session.dispatch({ op: "type", label, text, replace: i === 0 })
    } else await session.dispatch({ op: "type", label, text: "012345" })
    await session.dispatch({ op: "look" })
    await session.dispatch({ op: "press", key: "Tab" })
    const edits = issues.filter((f) => f.id === "changed-digits")
    assert.equal(edits.length, label === "Reference" ? 1 : 0, label)
  }
  const edit = issues.find((f) => f.id === "changed-digits")!
  assert.equal(edit.status, "review")
  assert.match(edit.actual, /Reference.*different digits/)
  assert.doesNotMatch(edit.actual, /998877|012345/)
  assert.equal(edit.regions?.length, 1)
  assert.equal(edit.evidence, "shot-1.png")
})
