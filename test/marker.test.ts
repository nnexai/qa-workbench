import "./support.ts"
import { test } from "node:test"
import assert from "node:assert/strict"
import { readFileSync, statSync } from "node:fs"
import { spawnSync } from "node:child_process"
import { join } from "node:path"
import { root, init, getRun, runPath } from "../src/local.ts"
import { launch } from "../src/browser.ts"
import { plan } from "../src/plan.ts"
import { editMarker, getMarker } from "../src/marker.ts"
import { start, history, replay } from "../src/run.ts"
import { serve } from "../src/server.ts"
import { handoff, markdown } from "../src/handoff.ts"
init()
function mark(...args: string[]) {
  const result = spawnSync(process.execPath, ["src/cli.ts", "mark", ...args, "--json"], {
    cwd: root,
    encoding: "utf8",
    timeout: 10000,
  })
  assert.equal(result.status, 0, result.stdout.slice(0, 200))
  return JSON.parse(result.stdout)
}
test("a local name and pinned note keep evidence, chronological history, prompts and exports intact", async (t) => {
  const p = await plan({
    target: "control",
    goal: "Check an opening page",
    checks: ["render"],
    widths: [320],
  })
  const original = await start(p).done
  const { id } = original
  const read = () => readFileSync(join(runPath(id), "run.json"))
  const before = read()
  const marker = mark(id, "--title", "Release review", "--pin")
  assert.equal(marker.pinned, true)
  const detail = mark(id, "--note", "Retest-later 42")
  assert.equal(detail.title, "Release review")
  assert.equal(detail.pinned, true)
  assert.equal(statSync(join(runPath(id), "marker.json")).mode & 0o777, 0o600)
  assert.throws(() => editMarker({ id, title: "Test", revision: marker.revision }), /changed/)
  assert.throws(() => editMarker({ id, title: "X".repeat(500) }))
  assert.throws(() => editMarker({ id, note: "oops", verdict: "pass" }))
  assert.deepEqual(mark(id), detail)
  const next = await start(replay(id), { previous: id }).done
  assert.deepEqual(
    history().map((r) => r.id),
    [next.id, id],
  )
  assert(!JSON.stringify(next).includes("Retest-later"))
  assert(!JSON.stringify(handoff(getRun(id))).includes("Retest-later"))
  assert.equal(history()[0]?.mark, undefined)
  const ui = await serve(0)
  t.after(() => ui.close())
  const b = await launch()
  t.after(() => b.close())
  const page = await b.newPage({ viewport: { width: 1280, height: 940 } })
  page.setDefaultTimeout(7500)
  await page.goto(ui.url + "/#runs/" + id)
  const items = page.locator(".run-items .item")
  await items.first().waitFor()
  assert.match(await items.first().innerText(), /Release review/)
  await page.getByLabel("Search runs").fill("Retest-later")
  assert.equal(await items.count(), 1)
  await page.getByRole("button", { name: "Pinned · Edit" }).click()
  const dialog = page.getByRole("dialog", { name: "Run details" })
  await dialog.getByLabel("Display name").fill("Second look")
  await dialog.getByLabel("Pin to the top of run history").uncheck()
  await dialog.getByRole("button", { name: "Save details" }).click()
  await dialog.waitFor({ state: "hidden" })
  await page.getByRole("heading", { name: "Second look", exact: true }).waitFor()
  assert(!getMarker(id)!.pinned)
  assert.equal(getMarker(id)!.note, detail.note)
  assert.deepEqual(read(), before)
  assert.equal(mark(id, "--title", "", "--note", ""), null)
  assert.equal(getMarker(id), undefined)

  const reason = "wrong-expectation"
  assert.throws(() => editMarker({ id, correction: { reason, correctedBy: id } }), /later completed/)
  assert.throws(() => editMarker({ id: next.id, correction: { reason, correctedBy: id } }), /later completed/)
  assert.throws(() => editMarker({ id, correction: { reason, note: "private" } }))
  assert.throws(() => editMarker({ id, correction: { reason: "pass" } }))
  const flagged = mark(id, "--wrong-expectation", "--corrected-by", next.id)
  assert.deepEqual(flagged.correction, { reason, correctedBy: next.id })
  const changed = mark(id, "--note", "private-canary")
  assert.deepEqual(changed.correction, flagged.correction)
  const bundle = handoff(getRun(id))
  assert.deepEqual(bundle.correction, flagged.correction)
  assert.equal(bundle.run.verdict, original.verdict)
  assert.match(markdown(bundle), /expectation withdrawn/)
  assert(!JSON.stringify(bundle).includes("private-canary"))
  assert(!handoff(next).correction)
  assert(!mark(id, "--clear-correction").correction)
  assert(!handoff(original).correction)
  assert.deepEqual(read(), before)
  await page.reload()
  await page.getByRole("button", { name: "Edit run details" }).click()
  await dialog.getByLabel("This test used the wrong expectation").check()
  await dialog.getByLabel("Corrected run").selectOption(next.id)
  await dialog.getByRole("button", { name: "Save details" }).click()
  await dialog.waitFor({ state: "hidden" })
  const link = page.getByRole("link", { name: "Open corrected run" })
  await link.waitFor()
  assert.equal(await link.getAttribute("href"), "#runs/" + next.id)
  const data = await page.evaluate(
    async (id) => (await fetch("/api/runs/" + id + "/findings.json")).json(),
    id,
  )
  const html = await page.evaluate(async (id) => (await fetch("/api/runs/" + id + "/report.html")).text(), id)
  assert.match(html, /Test expectation withdrawn/)
  assert(html.includes(next.id))
  assert(!html.includes("private-canary"))
  assert.deepEqual(data.correction, flagged.correction)
  assert(!JSON.stringify(data).includes("private-canary"))
  await link.click()
  await page.waitForURL(ui.url + "/#runs/" + next.id)
  assert.deepEqual(read(), before)
})
