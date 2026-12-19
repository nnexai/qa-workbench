import "./support.ts"
import { test } from "node:test"
import assert from "node:assert/strict"
import {
  normalizeUsage,
  usageTotals,
  breakdown,
  measures,
  compare,
  aggregate,
  type Span,
} from "../src/metrics.ts"
import { extractJSON, redact, scrubber } from "../src/pi.ts"
import { type Run, configSchema, MAX_STEPS, groundedPlanSchema } from "../src/model.ts"
import { init } from "../src/local.ts"
import { plan, frozen } from "../src/plan.ts"
import { timeoutFor } from "../src/run.ts"
import { summary } from "../src/results.ts"

init()
test("a single fenced response can be recovered without guessing between commands", () => {
  assert.deepEqual(extractJSON('intro\n```json\n{"a":{"b":"} \\"ok\\""}}\n```'), { a: { b: '} "ok"' } })
  assert.throws(() => extractJSON('{"op":"a"} or {"op":"b"}'))
  assert.throws(() => extractJSON('{"open":'))
  assert.equal(scrubber({ employee: "Example User" })("Hello Example User"), "Hello [fixture employee]")
  assert.equal(redact("qa.press(key='Tab')"), "qa.press(key='Tab')")
  assert.equal(redact('{"token":"private value", "key":"Escape"}'), '{"token":"[private]", "key":"Escape"}')
  assert(!redact("access_token=test-value").includes("test-value"))
  assert(!redact("Bearer sensitive-token https://service.invalid/path?secret=1").includes("sensitive-token"))
})

test("fixture masking follows formatted digits and standalone uppercase pairs without changing unrelated words", () => {
  const clean = scrubber({ reference: "00765044", month: "07/40", initials: "IN", alias: "reference" })
  for (const value of ["00765044", "00-76-50-44", "0076\u202f5044", "00.76.50.44", "00/76/5044"]) {
    const masked = clean("Ref " + value + " for IN in room 7, due 0740.")
    assert.equal(masked, "Ref [fixture reference] for [fixture initials] in room 7, due [fixture month].")
    assert.equal(clean(masked), masked)
  }
  assert.equal(
    clean("0076 5045 · BEGIN · 100765044 · 0076\n5044"),
    "0076 5045 · BEGIN · 100765044 · 0076\n5044",
  )
  assert.equal(clean("Due 07 / 40"), "Due [fixture month]")
  assert.equal(scrubber({ text: "a.b(c)" })("a.b(c) axb(c)"), "[fixture text] axb(c)")
})

test("usage reports cache and reasoning once, and distinguishes missing prices from free calls", () => {
  const cost = normalizeUsage({
    input: 10,
    output: 12,
    reasoning: 5,
    cacheRead: 40,
    cacheWrite: 2,
    cost: { total: 0.012 },
  })
  assert.equal(cost?.total, 64)
  assert.equal(cost?.pricing, "estimate")
  assert.equal(normalizeUsage({ input: 3, cost: { total: 0 } })?.usd, undefined)
  const free = normalizeUsage({ input: 3, cost: { total: 0, totalFromProvider: true } })
  assert.equal(free?.pricing, "provider")
  assert.equal(normalizeUsage({ input: 0, output: 0 }), undefined)
  const base = { kind: "model", role: "executor", at: 1, ok: true, ms: 90 } as const
  const t: Span[] = [
    { ...base, usage: cost, firstTokenMs: 24 },
    { ...base, usage: free },
    { ...base, ok: false, problem: "provider" },
  ]
  const totals = usageTotals(t)
  assert.deepEqual(
    [totals.total, totals.calls, totals.metered, totals.priced, totals.usd, totals.pricing],
    [67, 3, 2, 2, 0.012, "mixed"],
  )
  assert.equal(breakdown(t)[0]?.firstTokenMs.p50, 24)
})
test("run metrics distinguish measurement failures, runner trouble, timing and missing evidence", async () => {
  const p = await plan({ target: "sample", goal: "Test the page", checks: ["layout"], widths: [320] })
  const run: Run = {
    id: "base",
    plan: p,
    started: new Date(10000).toISOString(),
    ended: new Date(12000).toISOString(),
    verdict: "fail",
    trace: [
      { kind: "role", role: "planner", at: 100, ms: 300, ok: true },
      { kind: "tool", role: "executor", at: 10500, ms: 120, ok: false, problem: "tool_error" },
    ],
    notes: {},
    rows: [
      {
        id: "layout",
        title: "Layout",
        check: "layout",
        expected: "Fit",
        actual: "Too wide",
        time: 11999,
        width: 320,
        status: "fail",
      },
    ],
    coverage: { required: 1, reached: 1, missing: [] },
    events: [],
  }
  const fixed = {
    ...run,
    id: "fixed",
    verdict: "pass" as const,
    rows: [{ ...run.rows[0]!, status: "pass" as const }],
  }
  assert.equal(measures(run).durationMs, 2300)
  assert.equal(summary(run).durationMs, 2300)
  assert.equal(summary(run).mode, "checks")
  assert.deepEqual(measures(run).failed, ["layout/layout"])
  assert.equal(measures(run).toolErrors, 1)
  assert.equal(compare(run, fixed).changes[0]?.after, "pass")
  const model: Span = { kind: "model", role: "reviewer", at: 100, ms: 200, ok: true }
  const unmetered = { ...run, trace: [model] }
  const priced = {
    ...run,
    trace: [{ ...model, usage: normalizeUsage({ input: 10, output: 12, cost: { total: 0.012 } }) }],
  }
  assert.equal(compare(priced, unmetered).usdDelta, undefined)
  assert.equal(compare(priced, unmetered).tokenDelta, undefined)
  assert.equal(compare(priced, fixed).tokenDelta, -22)
  assert.equal(compare(priced, fixed).usdDelta, -0.012)
  assert.equal(compare(priced, fixed).estimated, true)
  const agg = aggregate([run, fixed])
  assert.equal(agg.fullCoverage, 2)
  assert.equal(agg.recurring[0]?.issue, "tool_error")
  assert.equal(agg.recurring[0]?.count, 2)
  assert.equal(agg.verdicts.fail, 1)
  assert.equal(agg.signals.length, 0)
  const repeated: Run = {
    ...run,
    id: "second",
    started: new Date(100000).toISOString(),
    rows: [
      { ...run.rows[0]!, id: "other", title: "LAYOUT" },
      { ...run.rows[0]!, id: "other", width: 800 },
    ],
  }
  const other: Run = { ...run, id: "newtarget", plan: { ...p, target: "control" } }
  const totals = aggregate([priced, repeated, other, fixed, { ...run, id: "stopped", verdict: "cancelled" }])
  assert.equal(totals.byMode[0]?.usage.total, 22)
  assert.deepEqual(totals.signals, [
    {
      target: "sample",
      title: "LAYOUT",
      kind: "failure",
      sources: [
        { id: "second", started: repeated.started, refs: ["layout/other@320", "layout/other@800"] },
        { id: run.id, started: run.started, refs: ["layout/layout@320"] },
      ],
    },
  ])
})

test("agent plans are scoped, bounded and preserved without a fresh model call", async () => {
  const one = { model: "localtest/test", thinking: "medium" as const }
  const cfg = configSchema.parse({
    models: { executor: one },
    environments: { demo: { url: "https://preview.invalid", allowModels: true, allowScripts: false } },
  })
  const agentPlan = {
    strategy: "Explore",
    steps: ["Check Save."],
    gaps: [],
    checkpoints: [{ id: "save", title: "Save", expected: "Save is enabled." }],
  }
  const req = { target: "demo", goal: "Check a control", usePi: true, agentPlan }
  const schema = groundedPlanSchema(req.goal)
  const cite = (requirement: string) => ({
    ...agentPlan,
    checkpoints: [{ ...agentPlan.checkpoints[0], requirement }],
  })
  assert(!schema.safeParse(agentPlan).success)
  assert(!schema.safeParse(cite("an unrelated assumption")).success)
  assert(schema.safeParse(cite("a control")).success)
  await assert.rejects(plan({ ...req, agentPlan: cite("a different goal") }, cfg), /different requirement/)
  const p = await plan(req, cfg)
  assert.equal(p.maxSteps, MAX_STEPS)
  assert.equal(p.scripts, false)
  assert.equal(p.models.planner?.model, one.model)
  assert.equal(p.models.executor?.model, one.model)
  assert(timeoutFor(p) > 600000)
  assert.deepEqual((await plan(frozen(p), cfg)).agent, agentPlan)
  assert.deepEqual((await plan("https://preview.invalid for anything", cfg)).models, {})
  assert.deepEqual((await plan({ target: "demo", goal: "Validation", usePi: false }, cfg)).models, {})
  await assert.rejects(plan({ ...req, maxSteps: 201 }, cfg))
  await assert.rejects(plan({ ...req, checks: ["render"] }, cfg))
  await assert.rejects(plan({ ...req, usePi: false }, cfg))
  await assert.rejects(
    plan(
      {
        ...req,
        agentPlan: { ...agentPlan, checkpoints: [{ ...agentPlan.checkpoints[0], id: "agent-outcome" }] },
      },
      cfg,
    ),
  )
  cfg.environments.demo!.allowModels = false
  await assert.rejects(plan(req, cfg))
})
