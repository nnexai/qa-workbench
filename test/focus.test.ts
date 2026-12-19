import "./support.ts"
import { test } from "node:test"
import assert from "node:assert/strict"
import { createServer } from "node:http"
import { once } from "node:events"
import { init } from "../src/local.ts"
import { launch, newTraffic } from "../src/browser.ts"
import { BrowserSession } from "../src/session.ts"
import { Scratch } from "../src/scratch.ts"
import { tabIssue } from "../src/focus.ts"
import { plan, resolve } from "../src/plan.ts"
import { start, replay } from "../src/run.ts"
import { compare, measures } from "../src/metrics.ts"
import { handoff, markdown } from "../src/handoff.ts"
init()

test("an incidental focus escape highlights both regions and an explicit containment check can fail independently", async (t) => {
  let wrap = false
  const site = createServer((_req, res) => {
    res.setHeader("content-type", "text/html")
    res.end(`<!doctype html><html lang="en"><title>Controls</title>
      <button id="info">Help</button>
      <section role="dialog" aria-modal="true" aria-label="About" hidden style="padding:18px">
      <button id="dismiss">Dismiss</button></section>
      <button>OutsideNameCanary</button>
      <script>const item=document.getElementById("dismiss")
      info.onclick=()=>{item.parentNode.hidden=false;item.focus()}
      if(${wrap})item.onkeydown=e=>{if(e.key==="Tab")e.preventDefault()}
      </script></html>`)
  })
  site.listen(0, "127.0.0.1")
  await once(site, "listening")
  t.after(() => {
    site.closeAllConnections()
    site.close()
  })
  const address = site.address()
  assert(address && typeof address === "object")
  const target = "http://127.0.0.1:" + address.port
  async function check(state: string) {
    return plan({
      target,
      goal: "Inspect the help dialog.",
      widths: [390],
      screenshots: true,
      recording: {
        actions: [
          { op: "click", role: "button", name: "Help" },
          { op: "press", key: "Tab" },
          { op: "checkpoint", id: "help", role: "dialog", name: "About", state },
        ],
        checkpoints: [{ id: "help", title: "Help dialog", expected: "Check focus in the help dialog." }],
      },
    })
  }
  const ordinary = await start(await check("visible")).done
  const issue = ordinary.rows.find((row) => row.id === "modal-focus")!
  assert.equal(ordinary.verdict, "review")
  assert.equal(measures(ordinary).behavior, "pass")
  assert.equal(issue.status, "review")
  assert.equal(issue.quality, true)
  assert.equal(issue.regions?.length, 2)
  assert(issue.evidence)
  assert.match(issue.actual, /Tab left focus on a button outside/)
  assert(!JSON.stringify(handoff(ordinary)).includes("OutsideNameCanary"))
  const required = await start(await check("focus-within")).done
  assert.equal(required.rows.find((r) => r.id === "help")?.status, "fail")
  assert.equal(required.verdict, "fail")
  wrap = true
  const after = await start(replay(required.id), { previous: required.id }).done
  assert.equal(after.rows.find((r) => r.id === "help")?.status, "pass")
  assert(!after.rows.some((r) => r.id === "modal-focus"))
  assert.equal(after.verdict, "pass")
  const exportRun = handoff(after)
  assert.deepEqual(exportRun.recheck?.items.map((i) => i.change).sort(), ["nowPassing", "warningQuiet"])
  assert.match(markdown(exportRun), /sampled the same steps without this warning/)
  const quiet = exportRun.recheck?.items.find((i) => i.change === "warningQuiet")
  assert.equal(quiet?.beforeRef, "quality/modal-focus@390")
  assert.equal(quiet?.afterRef, undefined)
  assert.equal(
    compare(ordinary, required).recheck?.items.find((i) => i.title === issue.title)?.change,
    "warningRepeated",
  )
  assert.equal(
    compare(after, ordinary).recheck?.items.find((i) => i.title === issue.title)?.change,
    "warningAppeared",
  )
  for (const changed of [
    { ...after, trace: [] },
    { ...after, dataRevision: "different" },
    { ...after, verdict: "cancelled" as const },
  ]) {
    const r = compare(required, changed).recheck!
    assert(r.items.some((i) => i.change === "warningUnverified"))
    assert(!r.items.some((i) => i.change === "warningQuiet"))
  }
})

test("focus monitoring ignores owned popups, hidden and nonmodal dialogs, returning focus and unrelated overlays", async (t) => {
  const browser = await launch()
  t.after(() => browser.close())
  const page = await browser.newPage()
  async function inspect(html: string) {
    await page.setContent(html)
    await page.locator("#start").focus()
    await page.keyboard.press("Tab")
    return tabIssue(page, "Tab")
  }
  for (const attr of ["aria-controls", "aria-owns"]) {
    assert.equal(
      await inspect(
        `<div role=dialog aria-modal=true><button id=start ${attr}=choices>Pick</button></div><div id=choices><button>Choice</button></div>`,
      ),
      undefined,
    )
  }
  assert.equal(
    await inspect(
      "<div role=dialog aria-modal=false><button id=start>Extra</button></div><button>Next</button>",
    ),
    undefined,
  )
  assert.equal(
    await inspect(
      "<div role=dialog aria-modal=true hidden>Closed</div><button id=start>Back</button><button>Next</button>",
    ),
    undefined,
  )
  assert.equal(
    await inspect(
      "<div role=dialog aria-modal=true><button id=start>Extra</button></div><button onfocus=\"setTimeout(()=>document.getElementById('start').focus(),40)\">Next</button>",
    ),
    undefined,
  )
  const overlay = (style: string) =>
    `<button id=start>Top</button><button style="position:absolute;top:80px;left:45px;width:90px;height:40px">Next</button><div style="position:fixed;left:0;top:60px;height:92px;width:200px;background:black;${style}"></div>`
  for (const style of ["opacity:0.1", "background:transparent", "width:78px", "pointer-events:none"]) {
    assert.equal(await inspect(overlay(style)), undefined)
  }
  const hidden = await inspect(overlay(""))
  assert.equal(hidden?.id, "covered-focus")
  assert.equal(hidden?.boxes.length, 2)
  await page.setContent(
    "<button>Before</button><div role=dialog aria-modal=true><button id=start>Return</button></div>",
  )
  await page.locator("#start").focus()
  await page.keyboard.press("Shift+Tab")
  assert.match((await tabIssue(page, "Shift+Tab"))!.actual, /Shift\+Tab/)
})

test("replay binds untargeted Escape to the same named guest dialog, while retaining guards for activation, other dialogs and write permissions", async (t) => {
  const browser = await launch()
  t.after(() => browser.close())
  const target = "http://127.0.0.1:8989/"
  const page = await browser.newPage()
  await page.route("**/*", (route) =>
    route.fulfill({
      contentType: "text/html",
      body: '<div role=dialog aria-modal=true aria-label="Details"><button id=close>Close</button></div><button id=next>Next</button><input id=editor>',
    }),
  )
  await page.goto(target)
  const p = await plan({
    target,
    goal: "Test the dialog.",
    recording: {
      actions: [{ op: "checkpoint", role: "dialog", id: "exists", state: "visible" }],
      checkpoints: [{ id: "exists", title: "Dialog", expected: "Dialog appears" }],
    },
  })
  const res = resolve(target)
  const noop = async () => {}
  const clean = (v: string) => v
  const guest = new BrowserSession({
    kit: {
      page,
      width: 390,
      fixture: {},
      capture: async () => undefined,
      record: noop,
      step: noop,
      settle: noop,
      audit: noop,
    },
    signal: new AbortController().signal,
    scratch: new Scratch(clean),
    plan: p,
    res,
    traffic: newTraffic(),
    id: "modal",
    clean,
  })
  await guest.dispatch({ op: "checkpoint", role: "dialog", id: "exists", state: "visible" })
  await page.locator("#next").focus()
  const escape = { op: "press", key: "Escape" }
  const space = { op: "press", key: "Space" }
  await guest.dispatch(escape)
  const guard = guest.recording?.anchors?.at(-1)
  assert(guard)
  await guest.dispatch(space)
  const activate = guest.recording?.anchors?.at(-1)
  assert(activate)
  await page.locator("#close").focus()
  await guest.dispatch(escape, guard)
  await assert.rejects(guest.dispatch(space, activate), /recorded control/)
  await assert.rejects(guest.dispatch({ ...escape, selector: "#close" }, guard), /recorded control/)
  res.profile.agentWritePaths = ["/updates"]
  await assert.rejects(guest.dispatch(escape, guard), /recorded control/)
  delete res.profile.agentWritePaths
  await page.locator("#editor").focus()
  await assert.rejects(guest.dispatch(escape, guard), /recorded control/)
  await page.locator("#close").focus()
  await page.locator("[role=dialog]").evaluate((d) => d.setAttribute("aria-label", "Different"))
  await assert.rejects(guest.dispatch(escape, guard), /recorded control/)
})
