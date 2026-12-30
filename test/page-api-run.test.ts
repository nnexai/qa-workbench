import "./support.ts"
import assert from "node:assert/strict"
import { readFileSync, readdirSync } from "node:fs"
import { join } from "node:path"
import { test } from "node:test"
import { init, runPath, saveCase } from "../src/local.ts"
import type { Run } from "../src/model.ts"
import { compare } from "../src/metrics.ts"
import { handoff, handoffSchema, markdown } from "../src/handoff.ts"
import { findLists } from "../src/page-api-finder.ts"
import { frozen, plan } from "../src/plan.ts"
import { replay, start } from "../src/run.ts"
import { configure, names, request, shop } from "./page-api-fixture.ts"

init()
const row = (r: Run) => r.rows.find((x) => x.id === "catalog")!
const stale = [names[0]!, "Old desk", ...names.slice(2)]

test("a substitution fails with located evidence, a retest passes and no API value is kept", { timeout: 60000 }, async (t) => {
  const site = await shop(t)
  configure(site)
  site.set({ page: stale })
  const p = await plan(request({}, [], [390, 1024]))
  saveCase("catalog-match", frozen(p), p.revision)
  const failed = await start(p, { saved: "catalog-match" }).done
  assert.equal(failed.verdict, "fail")
  assert.equal(failed.coverage.reached, 2)
  assert.equal(site.reads, 4)
  assert.equal(site.credentials, 0)
  const found = row(failed)
  assert.match(found.actual, /Page entry 2, "Old desk", is not in the API list/)
  assert.equal(found.regions?.length, 1)
  assert(found.evidence && found.apiProof?.before && found.apiProof.after)
  assert.notEqual(found.apiProof.before.snapshot, found.apiProof.after.snapshot)
  const packet = handoffSchema.parse(handoff(failed))
  assert.equal(packet.findings[0]?.observations[0]?.api?.outcome, "compared")
  const text = markdown(packet) + readdirSync(runPath(failed.id))
    .filter((f) => !f.endsWith(".png"))
    .map((f) => readFileSync(join(runPath(failed.id), f), "utf8"))
    .join()
  for (const hidden of ["ApiOnlyCanary", "Birch desk", "a@b.example"]) assert(!text.includes(hidden), hidden)
  site.set({})
  const passed = await start(replay(failed.id), { previous: failed.id }).done
  assert.equal(passed.verdict, "pass", JSON.stringify(passed.rows))
  const changes = compare(failed, passed).recheck?.items.map((i) => i.change)
  assert.deepEqual(changes, ["nowPassing", "nowPassing"])
})

test("opening a hidden list never permits a write, even on an approved path", { timeout: 40000 }, async (t) => {
  const site = await shop(t)
  configure(site, { agentWritePaths: ["/track"] })
  site.set({ style: "ul.catalog{display:none}ul.catalog.open{display:block}" })
  const open = { op: "click", role: "button", name: "Show catalog" }
  const r = await start(await plan(request({}, [open]))).done
  assert.equal(row(r).status, "pass")
  assert.equal(r.verdict, "inconclusive")
  assert.match(r.rows.find((x) => x.id === "restricted")!.actual, /POST \/track/)
  assert.deepEqual(site.writes, [])
  const search = { target: "store", source: "items", widths: [390] }
  const signal = new AbortController().signal
  assert.deepEqual((await findLists(search, signal)).matches, [])
  const { matches } = await findLists({ ...search, open: [{ role: "button", name: "Show catalog" }] }, signal)
  assert.equal(matches[0]?.selector, "ul.catalog > li > strong")
  assert.equal(matches[0]?.state, "equal")
  assert(!JSON.stringify(matches).includes("ApiOnlyCanary"))
  assert.deepEqual(site.writes, [])
})
