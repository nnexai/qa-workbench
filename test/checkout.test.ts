import "./support.ts"
import { test } from "node:test"
import assert from "node:assert/strict"
import { once } from "node:events"
import { createServer } from "node:http"
import { randomUUID } from "node:crypto"
import { init, saveConfig } from "../src/local.ts"
import { configSchema, requestSchema, type Finding } from "../src/model.ts"
import { plan, frozen, resolve } from "../src/plan.ts"
import { start } from "../src/run.ts"
import { launch, openPage, permitted, settle } from "../src/browser.ts"
import { assertScope } from "../src/observation.ts"
import { BrowserSession } from "../src/session.ts"
import { requirementScrubber, scrubber } from "../src/pi.ts"
import { Scratch } from "../src/scratch.ts"
import { input } from "../src/measure.ts"

init()
const provider = "https://gateway.invalid"
const fixture = { "last-name": "Guest", card: "sandbox-token-xyz", code: "987654" }
const goal = "Check out (guest) and verify confirmation. Only if challenged use the code."
const request = {
  target: "sandbox",
  goal,
  usePi: true,
  agentPlan: {
    strategy: "Complete one test order.",
    steps: ["Check the guest label and pay once.", "Only respond to a challenge if it appears."],
    checkpoints: [
      {
        id: "guest-label",
        title: "Guest label",
        expected: "The session is a guest.",
        requirement: "(guest)",
      },
    ],
  },
}
function workspace(url = "https://merchant.invalid/") {
  return configSchema.parse({
    models: { executor: { model: "test/executor", thinking: "low" } },
    environments: {
      sandbox: {
        url,
        widths: [390, 1280],
        allowModels: true,
        commitOrigins: [provider],
        readPaths: ["/lookup"],
        agentWritePaths: ["/drafts/"],
        agentCommitPaths: ["/complete", "/drafts/publish", "/relay"],
        writePaths: ["/trusted/"],
        fixtures: { test: fixture },
        fixture: "test",
      },
    },
  })
}
test("a submitting agent has a single viewport and no saved or implicit execution approval", async () => {
  const cfg = workspace()
  saveConfig(cfg)
  assert(!requestSchema.safeParse({ ...request, allowCommit: true }).success)
  const normal = await plan(request, cfg)
  assert.equal(normal.effect, "interact")
  assert.deepEqual(normal.widths, [390, 1280])
  const p = await plan(request, cfg, undefined, { allowCommit: true })
  assert.equal(p.effect, "commit")
  assert.equal(p.checks[0]?.effect, "commit")
  assert.deepEqual(p.widths, [390])
  assert.deepEqual(
    (await plan({ ...request, widths: [880] }, cfg, undefined, { allowCommit: true })).widths,
    [880],
  )
  assert.equal((await plan(frozen(p), cfg)).effect, "interact")
  assert(!("allowCommit" in frozen(p)))
  assert(!("allowCommit" in p))
  await assert.rejects(
    plan({ ...request, widths: [390, 1024] }, cfg, undefined, { allowCommit: true }),
    /one width/,
  )
  await assert.rejects(
    plan({ ...request, target: "https://site.invalid" }, cfg, undefined, { allowCommit: true }),
    /named sandbox/,
  )
  assert.throws(() => start(p), /explicitly/)
  assert.throws(() => start({ ...p, effect: "interact" }), /submission/)
  assert.throws(() => start({ ...p, widths: [390, 1024] }, { allowCommit: true }), /one width/)
  const res = resolve("sandbox", cfg)
  const allowed = (endpoint: string, method = "POST", c = p.checks[0]!, nav = true) =>
    permitted(new URL(endpoint, res.profile.url).href, method, nav, res, c)
  assert(allowed("/complete"))
  assert(!allowed("/complete", "DELETE"))
  assert(!allowed("/complete/extra"))
  assert(!allowed("/complete", "POST", normal.checks[0]!))
  assert(!allowed("/drafts/publish", "POST", normal.checks[0]!))
  assert(allowed("/drafts/edit", "POST", normal.checks[0]!))
  assert(!allowed("/trusted/charge"))
  assert(allowed(provider + "/charge"))
  assert(!allowed(provider + "/charge", "POST", normal.checks[0]!))
  assert(!allowed(provider + ".elsewhere.invalid"))
  const withUser = new URL("/pay", provider)
  withUser.username = "test"
  assert(!allowed(withUser.href))
  assert(!allowed(provider + "/charge", "PUT"))
})

test("a common display name survives in the authored brief only and markers are never literal inputs", () => {
  const brief = requirementScrubber(fixture, goal)
  assert.equal(brief(goal), goal)
  assert.equal(brief("guest checked out with " + fixture.code), "guest checked out with [fixture code]")
  assert.equal(scrubber(fixture)("guest"), "[fixture last-name]")
  assert.equal(requirementScrubber({ password: "Guest" }, goal)("guest"), "[fixture password]")
  assert.equal(requirementScrubber({ "last-name": "Uncommon" }, goal)("Uncommon"), "[fixture last-name]")
  assert.equal(requirementScrubber(fixture, "Check checkout")("Guest"), "[fixture last-name]")
  assert.throws(() => input({ text: "Session: [fixture last-name]" }, fixture), /redacted/)
  assert.equal(input({ from: "last-name" }, fixture), "Guest")
})

test("scripts and single actions share payment scope, measurements, and repeat guards", async (t) => {
  const arrivals: string[] = []
  const shop = createServer((req, res) => {
    const path = req.url!
    if (req.method === "POST") arrivals.push(path)
    if (path === "/relay") {
      res.writeHead(307, { Location: "/unapproved" })
      return res.end()
    }
    res.setHeader("Content-type", "text/html")
    res.end(
      path === "/complete"
        ? "<h1>Order confirmed</h1>"
        : `
      <h1>Session: guest</h1>
      <a href="${provider}/pay">Go to payment</a>
      <button onclick="history.pushState({},'', '#review')">Review</button>
      <form method="post" action="/relay"><button>Submit form</button></form>
      <nav>Menu</nav><div id="invalid">29:63</div><ol><li><time>8:47</time><button>Show details</button></li></ol>
      <section>${"a".repeat(18000)}<b>Summary</b></section>`,
    )
  })
  shop.listen(0, "127.0.0.1")
  await once(shop, "listening")
  t.after(() => {
    shop.closeAllConnections()
    shop.close()
  })
  const addr = shop.address()
  assert(addr && typeof addr !== "string")
  const cfg = workspace("http://127.0.0.1:" + addr.port + "/")
  const res = resolve(request.target, cfg)
  const browser = await launch()
  t.after(() => browser.close())
  async function live(allowCommit: boolean) {
    const p = await plan(request, cfg, undefined, { allowCommit })
    const { page, context, traffic } = await openPage(browser, p, res, p.checks[0]!, 390)
    const rows: Finding[] = []
    const clean = scrubber(fixture)
    const scratch = new Scratch(clean, requirementScrubber(fixture, p.goal))
    const session = new BrowserSession({
      res,
      traffic,
      plan: p,
      clean,
      scratch,
      id: randomUUID(),
      signal: new AbortController().signal,
      kit: {
        page,
        width: 390,
        fixture,
        settle: () => settle(page),
        capture: async () => undefined,
        step: () => {},
        record: (r) => rows.push(r),
        audit: async () => {},
      },
    })
    return { page, context, traffic, rows, session, scratch }
  }
  const ordinary = await live(false)
  const pay = { op: "click", role: "link", name: "Go to payment" }
  await assert.rejects(ordinary.session.dispatch(pay), /sensitive/)
  await ordinary.context.close()

  const { session, page, rows, context, scratch } = await live(true)
  await session.dispatch({
    op: "checkpoint",
    selector: "h1",
    state: "contains",
    text: "guest",
    id: "guest-label",
  })
  assert.equal(rows[0]?.title, "Guest label")
  assert.match(rows[0]!.actual, /passed before masking.+contains "guest"/)
  assert.equal(rows[0]?.status, "pass")
  const narrow = {
    op: "checkpoint",
    id: "end",
    title: "End",
    expected: "Summary",
    state: "contains",
    text: "Summary",
  }
  await assert.rejects(session.dispatch({ ...narrow, selector: "section" }), /truncated/)
  await session.dispatch({ ...narrow, selector: "b" })
  assert.equal(rows.length, 2)
  const time = {
    op: "checkpoint",
    id: "time",
    title: "Schedule",
    expected: "A clock time",
    state: "clock-time",
  }
  await assert.rejects(session.dispatch({ ...time, selector: "nav" }), /time elsewhere/)
  assert.equal(rows.length, 2)
  const line = (await session.inspect()).controls.find(
    (c) => c.tag === "li" && c.name.includes("8:47") && c.name.includes("Show details"),
  )
  assert(line)
  await session.dispatch({ ...time, ref: line.ref })
  assert.equal(rows.at(-1)?.status, "pass")
  assert.match(rows.at(-1)!.actual, /8:47/)
  session.required.push({ id: "invalid", title: "Time in the second row", expected: "A clock time" })
  await session.dispatch({ ...time, id: "invalid", selector: "#invalid", strictTarget: true })
  assert.equal(rows.at(-1)?.status, "fail")
  await session.dispatch({ ...time, id: "content", selector: "nav", state: "has-text" })
  assert.equal(rows.at(-1)?.status, "pass")
  await session.dispatch({ op: "click", role: "button", name: "Review" })
  await session.dispatch({
    op: "audit",
    probe: "same-document",
    id: "in-place",
    title: "In place",
    expected: "No reload",
  })
  assert.equal(rows.at(-1)?.status, "pass")
  // Only the fake provider is fulfilled by a test route. The shop and the
  // form callback use the normal browser network policy.
  await page.route(provider + "/pay", (route) =>
    route.fulfill({
      contentType: "text/html",
      body: `
    <h1>Test payment</h1><form><label>Card <input aria-label="Payment card" autocomplete="cc-number"></label>
    <input type="password"><button type="button">Delete account</button>
    <button id="pay" onclick="this.dataset.paid='yes';return false">Pay now</button></form>
    <form method="post" action="${res.profile.url}complete"><button>Return to shop</button></form>`,
    }),
  )
  await session.dispatch(pay)
  assert.throws(() => assertScope(page, res), /allowed origin/)
  assert.doesNotThrow(() => assertScope(page, res, true))
  assert((await session.inspect()).headings.includes("Test payment"))
  const field = { op: "fill", label: "Payment card" }
  await session.dispatch({ op: "click", label: "Payment card" })
  await assert.rejects(session.dispatch({ ...field, text: "literal" }), /fixture key/)
  await assert.rejects(
    session.dispatch({ op: "fill", selector: "[type=password]", from: "code" }),
    /sensitive/,
  )
  await assert.rejects(session.dispatch({ op: "click_text", text: "Delete account" }), /sensitive/)
  const submitted = await session.batch([
    { ...field, from: "card" },
    { op: "click", selector: "#pay" },
  ])
  assert.equal(submitted.error, undefined)
  assert.equal(await page.locator("#pay").getAttribute("data-paid"), "yes")
  await assert.rejects(session.dispatch({ op: "press", key: "Enter", selector: "#pay" }), /already attempted/)
  await assert.rejects(
    session.dispatch({ op: "press", key: "Enter", label: "Payment card" }),
    /already attempted/,
  )
  await assert.rejects(session.dispatch({ op: "reset" }), /restarted/)
  await assert.rejects(session.dispatch({ op: "reload" }), /submitting/)
  await session.dispatch({ op: "click_text", text: "Return to shop" })
  assert((await session.inspect()).headings.includes("Order confirmed"))
  assert.equal(scratch.files["page.json"], undefined)
  await session.dispatch({
    op: "audit",
    probe: "same-document",
    id: "changed",
    title: "Changed",
    expected: "New document",
  })
  assert.equal(rows.at(-1)?.status, "fail")
  assert.deepEqual(arrivals, ["/complete"])
  assert(!JSON.stringify(session.steps).includes(fixture.card))
  assert.equal(session.recording, undefined)
  session.closeSubmission()
  await assert.rejects(session.dispatch({ op: "back" }), /resubmit/)
  await context.close()

  const relay = await live(true)
  await relay.page
    .getByRole("button", { name: "Submit form" })
    .click()
    .catch(() => {})
  await relay.page.waitForLoadState("domcontentloaded").catch(() => {})
  assert.equal(relay.traffic.denied, 1)
  assert.deepEqual(arrivals, ["/complete", "/relay"])
  await relay.context.close()
})
