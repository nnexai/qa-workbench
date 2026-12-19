import "./support.ts"
import { test, type TestContext } from "node:test"
import assert from "node:assert/strict"
import { randomUUID } from "node:crypto"
import { init } from "../src/local.ts"
import { configSchema, type Finding } from "../src/model.ts"
import { plan, resolve } from "../src/plan.ts"
import { launch, newTraffic, settle } from "../src/browser.ts"
import { BrowserSession } from "../src/session.ts"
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
  await page.route("**/*", (route) => route.fulfill({ contentType: "text/html", body: html }))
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

test("a required comparison can depend on an extra measured baseline", async (t) => {
  const { session } = await screen(t, '<span id="price">$19.00</span>')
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
})
