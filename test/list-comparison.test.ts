import "./support.ts"
import { test } from "node:test"
import assert from "node:assert/strict"
import { createServer } from "node:http"
import { once } from "node:events"
import { readFileSync } from "node:fs"
import { join } from "node:path"
import { init, runPath } from "../src/local.ts"
import { agentPlanSchema } from "../src/model.ts"
import { LiveReadings } from "../src/live-values.ts"
import { compareLabels, normalizedLabels } from "../src/list-comparison.ts"
import { documentLabels } from "../src/document-checks.ts"
import { launch } from "../src/browser.ts"
import { Observation } from "../src/observation.ts"
import { resolve, plan, frozen } from "../src/plan.ts"
import { start, replay } from "../src/run.ts"
import { coverage } from "../src/results.ts"
import { compare, measures } from "../src/metrics.ts"
import { handoff, markdown } from "../src/handoff.ts"
import { serve } from "../src/server.ts"

init()
const base = {
  id: "visible",
  title: "Visible labels",
  expected: "The full list is visible",
  live: { op: "read-list" },
}
const file = {
  id: "export",
  title: "File contents",
  expected: "Match the visible list including duplicates",
  download: { op: "same-list", format: "csv", against: "visible", order: "any", itemPath: "/Label" },
}
const next = {
  id: "same",
  title: "Second list",
  expected: "Match the page in order",
  live: { op: "same-list", order: "same", against: "visible" },
}
const live = (id: string, selector: string) => ({ op: "live" as const, id, selector })

test("compare all occurrences, normalize rendered whitespace and never guess a missing or invalid field", () => {
  assert.deepEqual(normalizedLabels(["  e\u0301 x\n "]), ["é x"])
  assert.deepEqual(documentLabels({ stuff: [{ "a/b": "One" }, { "a/b": "Two" }] }, "/stuff", "/a~1b"), [
    "One",
    "Two",
  ])
  for (const rows of [[null], [42], [" "], [{}], [{ name: "A" }], Array(501).fill("a"), ["z".repeat(501)]])
    assert.throws(() => documentLabels(rows), /label|limit/)
  assert.throws(() => documentLabels({ rows: ["one"] }, "/no"), /list/)
  for (const a of [
    ["a", "a", "b"],
    ["b", "a", "b"],
    ["z", "b", "a", "b"],
  ]) {
    const b = [...a].reverse()
    assert(compareLabels(a, b, "any").ok)
    assert.equal(compareLabels(a, b, "same").ok, JSON.stringify(a) === JSON.stringify(b))
  }
  const split = compareLabels(["Blue", "Blue", "Red"], ["Red", "Red", "Blue"], "any", true)
  assert.equal(split.ok, false)
  assert.equal(split.listProof.matched, 2)
  assert.equal(split.listProof.firstMissing, 2)
  assert.equal(split.listProof.firstUnexpected, 2)
  assert.match(split.actual, /"Blue" appeared twice on the page and once in the file/)
  assert.match(split.actual, /"Red" appeared once on the page and twice in the file/)
  const hidden = compareLabels(["Blue"], ["PrivateCanary"], "any", true)
  assert(!JSON.stringify(hidden).includes("PrivateCanary"))
  assert(!compareLabels(["Blue"], [], "any", true).ok)
  assert.throws(() => compareLabels([], [], "any"), /No visible/)
  assert(!compareLabels(["A"], ["a"], "any").ok)
})

test("a list comparison requires a typed baseline, explicit order and a compatible file", () => {
  const ok = (...checkpoints: unknown[]) =>
    agentPlanSchema.safeParse({ checkpoints, steps: ["Compare"], strategy: "Export list" }).success
  assert(ok(base, next))
  assert(ok(base, file))
  assert(!ok(file, base))
  assert(!ok({ ...base, live: { op: "read-count" } }, file))
  assert(!ok(base, { ...next, live: { ...next.live, order: undefined } }))
  for (const override of [
    { format: "text" },
    { items: { mode: "all" } },
    { from: "x" },
    { value: "x" },
    { op: "count", value: 1 },
    { order: undefined },
    { against: "unknown" },
  ])
    assert(!ok(base, { ...file, download: { ...file.download, ...override } }))
})

test("lists reject empty, overlapping, protected and value-specific locators without comparing partial text", async (t) => {
  const browser = await launch()
  t.after(() => browser.close())
  const page = await browser.newPage()
  const env = resolve("https://example.invalid/")
  env.profile.masks = [".masked"]
  const clean = (s: string) => s.replace("SecretToken", "[hidden]")
  const view = new Observation(page, env, clean)
  const readings = new LiveReadings()
  await page.setContent(
    '<ul><li>alpha</li><li>beta</li></ul><p class="masked">alpha</p><p class="protected">SecretToken</p><input value="beta"><p class="ghost" style="opacity:0">blank</p>',
  )
  for (const selector of [
    "section",
    ".masked,li",
    "input",
    "ul,li",
    "body",
    ".protected",
    ".ghost",
    'li:has-text("alpha")',
  ]) {
    await assert.rejects(
      readings.check(view, live("bad", selector), { op: "read-list" }, clean),
      /label|protected/i,
    )
    assert.throws(() => readings.labels("bad"), /Measure/)
  }
  const read = await readings.check(view, live("good", "ul li"), { op: "read-list" }, clean)
  assert(!JSON.stringify(read).includes("alpha"))
  assert.equal((await readings.positions(view, "good"))?.length, 2)
  await assert.rejects(
    readings.check(view, live("self", "li"), { op: "same-list", against: "good", order: "same" }, clean),
    /without an intervening action/,
  )
  await page.locator("ul").evaluate((el) => el.append(el.firstElementChild!))
  readings.advanced()
  assert.equal(await readings.positions(view, "good"), undefined)
  const changed = await readings.check(
    view,
    live("new", "li"),
    { op: "same-list", against: "good", order: "same" },
    clean,
  )
  assert.equal(changed.status, "fail")
  assert.match(changed.actual, /order differed at position 1/)
  assert.equal(
    (await readings.check(view, live("set", "li"), { op: "same-list", against: "good", order: "any" }, clean))
      .status,
    "pass",
  )
})

test("the browser compares whole lists and one export at each width with new data, annotated evidence and no file values", async (t) => {
  let visits = 0,
    downloads = 0,
    version = "wrong"
  const labels = (id: number) => ["South " + id, "Coast " + id, "Coast " + id]
  const server = createServer((req, res) => {
    const url = new URL(req.url!, "http://127.0.0.1")
    if (url.pathname === "/out") {
      downloads++
      const rows = labels(Number(url.searchParams.get("n"))).reverse()
      if (version === "wrong") rows[1] = "FileOnlyCanary"
      res.setHeader("Content-Disposition", "attachment; filename=file.csv")
      res.setHeader("Content-Type", "text/csv")
      return res.end((version === "invalid" ? "Other" : "Label") + "\n" + rows.join("\n") + "\n")
    }
    if (url.pathname !== "/") {
      res.statusCode = 204
      return res.end()
    }
    const id = ++visits
    const list = labels(id)
    const mirror = [...list]
    if (version === "wrong") mirror.reverse()
    res.setHeader("Content-Type", "text/html")
    return res.end(`<!doctype html><html lang="en"><title>Regions</title><meta name="viewport" content="width=device-width, initial-scale=1"><main><h1>Regions</h1>
      <ol>${list.map((s) => "<li>" + s + "</li>").join("")}</ol>
      <ul>${mirror.map((s) => "<li>" + s + "</li>").join("")}</ul>
      <a href="/out?n=${id}" download>Export table</a></main></html>`)
  })
  server.listen(0, "127.0.0.1")
  await once(server, "listening")
  t.after(() => {
    server.closeAllConnections()
    server.close()
  })
  const address = server.address()
  assert(address && typeof address !== "string")
  const p = await plan({
    target: "http://127.0.0.1:" + address.port,
    goal: "Compare both lists in order and the entire export in any order.",
    screenshots: true,
    widths: [320, 1140],
    recording: {
      actions: [
        live("visible", "ol li"),
        live("same", "ul li"),
        { op: "download", id: "export", selector: "a" },
      ],
      checkpoints: [base, next, file],
    },
  })
  const r = await start(p).done
  assert.equal(r.verdict, "fail")
  assert.equal(r.coverage.reached, 6)
  assert.equal(downloads, 2)
  const row = r.rows.find((x) => x.id === "export" && x.width === 1140)!
  assert(row.listProof)
  assert.equal(row.listProof.firstMissing, 3)
  assert.equal(row.listProof.matched, 2)
  assert.match(row.actual, /"Coast 2" appeared twice on the page and once in the file/)
  assert.equal(row.regions?.length, 2)
  assert.equal(r.rows.find((x) => x.id === "same")?.regions?.length, 1)
  assert.equal(row.downloadProof?.against, "visible")
  const out = handoff(r)
  assert(
    out.findings
      .flatMap((x) => x.observations)
      .some((o) => o.listProof?.matched === 2 && o.download?.against === "visible"),
  )
  assert(!JSON.stringify(out).includes("FileOnlyCanary"))
  assert(!markdown(out).includes("FileOnlyCanary"))
  for (const file of ["metrics.json", "run.json", "events.jsonl", "report.html", "findings.json"])
    assert(!readFileSync(join(runPath(r.id), file), "utf8").includes("FileOnlyCanary"))
  assert(!JSON.stringify(frozen(p)).includes("Coast"))
  const withoutBase = coverage({ ...r, rows: r.rows.filter((o) => o.id !== "visible" || o.width !== 320) })
  assert.equal(withoutBase.reached, 3)
  assert.equal(
    coverage({ ...r, rows: r.rows.map((o) => (o === row ? { ...o, listProof: undefined } : o)) }).reached,
    5,
  )
  version = "correct"
  const after = await start(replay(r.id), { previous: r.id }).done
  assert.equal(after.verdict, "pass")
  assert.equal(downloads, 4)
  assert.equal(visits, 4)
  assert.equal(measures(after).usage.calls, 0)
  assert.equal(compare(r, after).recheck?.items.filter((t) => t.change === "nowPassing").length, 4)
  version = "invalid"
  const unknown = await start(replay(r.id), { previous: r.id }).done
  assert.equal(unknown.verdict, "inconclusive")
  assert.equal(unknown.coverage.missing.length, 2)
  assert.equal(downloads, 6)
  const ui = await serve(0)
  t.after(() => ui.close())
  const browser = await launch()
  t.after(() => browser.close())
  const page = await browser.newPage({ viewport: { width: 320, height: 780 } })
  page.setDefaultTimeout(5800)
  await page.goto(ui.url + "/#runs/" + r.id + "/" + encodeURIComponent("recording/export@1140"))
  const detail = page.locator(".finding.expanded").filter({ hasText: "Browser download" })
  await detail.getByText("Original list").waitFor()
  await detail.locator(".bitmap .region").nth(1).waitFor()
  await detail.getByRole("link", { name: /Visible labels.*1140 px/ }).click()
  await page.locator(".finding.expanded").getByText("The page showed 3 labels.", { exact: true }).waitFor()
  assert.equal(downloads, 6)
})
