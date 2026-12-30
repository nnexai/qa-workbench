import "./support.ts"
import assert from "node:assert/strict"
import { test } from "node:test"
import { changesFor } from "../src/api-changes.ts"
import { measureStrength, planStrength } from "../src/api-strength.ts"
import { start } from "../src/run.ts"
import { probes } from "../src/scopes.ts"
import { catalog, site } from "./api-strength-fixture.ts"

// Serve each simulated change for real. The ordinary runner must agree.
// Only changes to the whole response depend on how the format is chosen.
for (const format of [undefined, "json"] as const)
  test("simulated outcomes match real runs · format " + (format ?? "from the header"), { timeout: 60000 }, async (t) => {
    const { reply, save } = await site(t, "real", format)
    const name = "real-" + (format ?? "auto")
    const p = await save(name, [
      { op: "equals", path: "/items/0/name", value: "ValueCanary" },
      { op: "at-least", path: "/items", items: { mode: "all", path: "/price" }, value: 1 },
      { op: "exists", path: "/total" },
    ])
    const { stamp } = await planStrength({ name })
    const result = await measureStrength({ name, expect: stamp }, new AbortController().signal)
    const { changes } = changesFor(probes(p), { status: 200, mediaType: "application/json", document: catalog() })
    assert.deepEqual(result.changes.map((c) => c.id), changes.map((c) => c.id))
    assert.deepEqual(new Set(result.changes.map((c) => c.outcome)), new Set(["caught", "inconclusive", "missed"]))
    const expected = { caught: "fail", inconclusive: "inconclusive", missed: "pass" }
    for (const [i, { id, variant }] of changes.entries()) {
      if (format && id.includes(" ")) continue
      reply.status = variant.status ?? 200
      reply.type = variant.mediaType ?? "application/json"
      reply.body = variant.text ?? JSON.stringify("document" in variant ? variant.document : catalog())
      const run = await start(p).done
      assert.equal(run.verdict, expected[result.changes[i]!.outcome], id + " " + JSON.stringify(run.rows))
    }
  })
