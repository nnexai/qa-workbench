import "./support.ts"
import assert from "node:assert/strict"
import { test } from "node:test"
import { createServer } from "node:http"
import { once } from "node:events"
import { existsSync, readFileSync, statSync } from "node:fs"
import { join } from "node:path"
import { setTimeout as delay } from "node:timers/promises"
import { init, config, getRun, moduleDir, root, runPath, saveConfig } from "../src/local.ts"
import { start, cancel, replay, history, active } from "../src/run.ts"
import { plan } from "../src/plan.ts"
import { editableRequest } from "../src/request.ts"
import { configSchema } from "../src/model.ts"
import { draftSamples } from "../src/explore.ts"
import { measures } from "../src/metrics.ts"
import { report } from "../src/report.ts"
import { writeFileSync } from "node:fs"
init()

test("offline editor distinguishes broken and corrected behavior at both widths", async () => {
  for (const target of ["sample", "control"]) {
    const p = await plan({
      target,
      goal: "Check <img src=x onerror=alert(1)>",
      checks: ["validation", "dialog", "hit-test", "layout", "accessibility", "keyboard"],
      widths: [320, 1024],
    })
    const task = start(p)
    assert.throws(() => start(p), /already/)
    const r = await task.done
    assert.equal(active(), undefined)
    assert.equal(r.verdict, target === "sample" ? "fail" : "pass")
    assert.equal(r.coverage.reached, 16)
    assert.equal(r.coverage.required, 16)
    assert.equal(r.rows.filter((row) => row.status === "fail").length, target === "sample" ? 6 : 0)
    const collisions = r.rows.filter((row) => row.status === "review" && row.id === "hit-test")
    assert.deepEqual(
      collisions.map((r) => r.width),
      target === "sample" ? [320] : [],
    )
    if (target === "sample") assert.equal(collisions[0]?.regions?.length, 2)
    assert(r.rows.filter((row) => row.status === "fail").every((row) => row.regions?.length === 1))
    assert.equal(getRun(task.id).verdict, r.verdict)
    assert(r.rows.some((row) => row.evidence))
    const dir = runPath(task.id)
    assert.equal(statSync(dir).mode & 0o777, 0o700)
    assert.equal(statSync(join(dir, "shot-1.png")).mode & 0o777, 0o600)
    const html = readFileSync(join(dir, "report.html"), "utf8")
    assert(html.includes("data:image/png;base64,"))
    assert(html.includes("&lt;img src=x"))
    assert(!html.includes("<img src=x"))
    assert.equal(report(r), html)
    assert.deepEqual(replay(r.id).checks, p.checks)
  }
  assert.equal(history().length, 2)
})
test("a description checks accessible names and rendered text without activating controls", async () => {
  const p = await plan({
    target: "sample",
    goal: 'heading "New entry", button "Save", textbox "Title", text "Ready to save" and button "Done"',
    widths: [320],
  })
  assert.equal(p.effect, "inspect")
  const r = await start(p).done
  assert.deepEqual(
    r.rows.map((o) => o.status),
    ["pass", "pass", "pass", "pass", "fail"],
  )
  assert.equal(r.coverage.reached, 5)
  assert.equal(r.rows.at(-1)?.actual, "No visible match.")
  assert.equal(r.rows.at(-1)?.regions, undefined)
  assert.equal(r.rows[1]?.regions?.length, 1)
})

test("passing every measured label cannot pass a partially covered checklist", async () => {
  const goal = 'Acceptance criteria\n- heading "New entry"\n- button "Save"\n- click Save'
  const p = await plan({ target: "sample", goal, widths: [390], usePi: false })
  const r = await start(p).done
  assert.deepEqual(r.rows.map((o) => [o.id, o.status]), [
    ["assert-1", "pass"],
    ["assert-2", "pass"],
  ])
  assert.equal(r.verdict, "inconclusive")
  const repeated = replay(r.id)
  assert.deepEqual(repeated.coverageGaps, ["No visibility check for line 4 “click Save”."])
  const edited = await plan(editableRequest(repeated))
  assert.deepEqual(edited.coverageGaps, repeated.coverageGaps)
  assert.deepEqual(edited.request.assertions, p.request.assertions)
})

test("navigation failures and interrupted runs never pass", async () => {
  const p = await plan("test sample for keyboard")
  const task = start(p)
  cancel(task.id)
  const r = await task.done
  assert.equal(r.verdict, "cancelled")
  assert.equal(active(), undefined)
  const timed = await start(p, { timeoutMs: 25 }).done
  assert.equal(timed.verdict, "inconclusive")
  assert(timed.coverage.missing.length)
  assert.throws(() => cancel(timed.id))
})
test("pasted URLs, named step recipes, restricted writes, and unreachable observations", async (t) => {
  let writes = 0
  const host = createServer((req, res) => {
    if (req.method === "POST") writes++
    if (req.url === "/bad") {
      res.writeHead(503)
      res.end("Unavailable")
      return
    }
    res.setHeader("Content-type", "text/html")
    res.end(`<!doctype html><html lang="en"><title>Local test</title><main><h1>Editor</h1>
      <label>Name <input id="field" oninput="document.querySelector('button').disabled=!this.value"></label>
      <button disabled>Save</button></main>${req.url === "/write" ? '<script>fetch("/",{method:"POST"}).catch(()=>{})</script>' : ""}</html>`)
  })
  host.listen(0, "127.0.0.1")
  await once(host, "listening")
  t.after(() => {
    host.closeAllConnections()
    host.close()
  })
  const addr = host.address()
  assert(addr && typeof addr !== "string")
  const url = `http://127.0.0.1:${addr.port}`
  writeFileSync(
    join(moduleDir, "short.mjs"),
    `export default async ({record})=>{
    record({id:"one",title:"First",status:"pass",expected:"Ready",actual:"Ready"});
  }`,
  )
  saveConfig(
    configSchema.parse({
      environments: {
        local: {
          url,
          ready: "h1",
          fixtures: { sample: { value: "never-in-the-report" } },
          widths: [800],
          recipes: {
            edit: {
              title: "Check form",
              fixture: "sample",
              steps: [
                {
                  op: "expect",
                  id: "start",
                  selector: "button",
                  title: "Initially disabled",
                  state: "disabled",
                },
                { op: "fill", selector: "#field", from: "value" },
                { op: "press", selector: "#field", key: "Tab" },
                {
                  op: "expect",
                  id: "value",
                  selector: "#field",
                  title: "Value retained",
                  state: "value",
                  from: "value",
                },
                { op: "expect", id: "end", selector: "button", title: "Save enabled", state: "enabled" },
                { op: "audit", id: "layout", title: "Check size", probe: "layout" },
              ],
            },
            partial: { title: "Short", module: "short.mjs", required: ["one", "two"] },
          },
        },
      },
    }),
  )
  const remote = async (target: string) =>
    start(await plan({ target, goal: "Load", checks: ["render"], widths: [600] })).done
  assert.equal((await remote(url)).verdict, "pass")
  const unavailable = await remote(url + "/bad")
  assert.equal(unavailable.verdict, "fail")
  assert.match(unavailable.rows[0]!.actual, /HTTP 503/)
  assert.equal(measures(unavailable).httpErrors?.["503"], 1)
  assert(unavailable.events.some((e) => e.text.includes("HTTP error response (503)")))
  const downstream = await start(
    await plan({ target: url + "/bad", goal: "Layout", checks: ["layout"], widths: [600] }),
  ).done
  assert.equal(downstream.verdict, "inconclusive")
  const restricted = await remote(url + "/write")
  assert.equal(restricted.verdict, "inconclusive")
  assert.equal(writes, 0)
  const assertions = await start(
    await plan({
      target: url,
      goal: "Text",
      widths: [600],
      assertions: [
        { title: "Present", selector: "h1", text: "Editor" },
        { title: "Absent", selector: "h2" },
      ],
    }),
  ).done
  assert.equal(assertions.verdict, "fail")
  assert.equal(assertions.coverage.reached, 2)
  const p = await plan("test local for edit")
  const r = await start(p).done
  assert.equal(r.verdict, "pass")
  assert.equal(r.coverage.reached, 4)
  assert(!JSON.stringify(r).includes("never-in-the-report"))
  const incomplete = await start(await plan("test local for partial")).done
  assert.equal(incomplete.verdict, "inconclusive")
  assert.equal(incomplete.coverage.missing.length, 1)
  const c = config()
  c.environments.local!.url = url + "/new"
  saveConfig(c)
  assert.throws(() => replay(r.id), /changed/)
  assert.throws(() => start(p), /changed/)
  await delay(50)
  assert.equal(writes, 0)
})
const supported = ["linux-x64", "linux-arm64", "darwin-arm64"].includes(process.platform + "-" + process.arch)
test("a terminal Bombadil time limit preserves measurements without hiding trace errors", () => {
  const row = (blank: boolean) =>
    JSON.stringify({ metadata: { snapshots: [{ name: "draft", value: { blank, disabled: blank } }] } })
  const end = JSON.stringify({ action: null, action_template_key: null, error: { kind: "time_limit" } })
  const snapshots = [row(false), row(true)].join("\n")
  assert.deepEqual(draftSamples(snapshots + "\n" + end + "\n"), [
    { blank: false, disabled: false },
    { blank: true, disabled: true },
  ])
  assert.deepEqual(draftSamples(end), [])
  assert.throws(() => draftSamples(end + "\n" + snapshots), /incomplete/)
  assert.throws(() => draftSamples(snapshots + "\n" + end.replace("time_limit", "interrupted")), /incomplete/)
  assert.throws(() => draftSamples(snapshots + '\n{"metadata":'), /unreadable/)
  assert.throws(() => draftSamples(row(true).replace('"disabled":true', '"disabled":0')), /invalid draft/)
})

test(
  "optional Bombadil trace proves the trigger was exercised",
  { skip: !supported || !existsSync(join(root, "node_modules/.bin/bombadil")) },
  async () => {
    for (const target of ["sample", "control"]) {
      const r = await start(await plan({ target, goal: "Explore", checks: ["explore"], widths: [768] })).done
      assert.equal(r.verdict, target === "sample" ? "fail" : "pass")
      assert.equal(r.coverage.reached, 1)
      assert(existsSync(join(runPath(r.id), "explore-768.trace")))
    }
  },
)

test("test sessions retain only the selected site and authenticate independently in a new browser", async (t) => {
  const { launch } = await import("../src/browser.ts")
  const { authDir } = await import("../src/local.ts")
  const { saveAccount } = await import("../src/accounts.ts")
  const site = createServer((req, res) => {
    const ok = req.headers.cookie?.includes("session=fixture-only")
    res.writeHead(200, { "Content-Type": "text/html" })
    res.end(ok ? "<main id='signed'>Workspace</main>" : "<main>Sign in</main>")
  })
  site.listen(0, "127.0.0.1")
  await once(site, "listening")
  t.after(() => {
    site.closeAllConnections()
    site.close()
  })
  const addr = site.address()
  assert(addr && typeof addr !== "string")
  const url = "http://127.0.0.1:" + addr.port
  saveConfig(configSchema.parse({ environments: { private: { url, screenshots: true, widths: [768] } } }))
  const browser = await launch()
  t.after(() => browser.close())
  const ctx = await browser.newContext()
  const page = await ctx.newPage()
  await page.goto(url)
  await assert.rejects(saveAccount(ctx, "private", "reader", "#signed"), /verified/)
  await ctx.addCookies([
    { url, name: "session", value: "fixture-only" },
    { url: "https://other.invalid", name: "ignore", value: "unrelated" },
  ])
  await page.reload()
  await saveAccount(ctx, "private", "reader", "#signed")
  const path = join(authDir, config().environments.private!.accounts.reader!)
  assert.equal(statSync(path).mode & 0o777, 0o600)
  assert(!readFileSync(path, "utf8").includes("unrelated"))
  await assert.rejects(saveAccount(ctx, "private", "reader", "#signed"), /already/)
  const p = await plan({
    target: "private",
    goal: "Signed-in view",
    account: "reader",
    assertions: [{ title: "Signed in", selector: "#signed" }],
  })
  const result = await start(p).done
  assert.equal(result.verdict, "pass")
  assert(!result.rows.some((row) => row.evidence))
  assert(!JSON.stringify(result).includes("fixture-only"))
})
