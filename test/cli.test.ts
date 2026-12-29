import { temp } from "./support.ts"
import { test } from "node:test"
import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { join } from "node:path"
import { existsSync, readFileSync, writeFileSync } from "node:fs"
import { init, saveConfig, loadCase, dataDir, root, write, runPath, getRun } from "../src/local.ts"
import { receipt } from "../src/meter.ts"
import { plan } from "../src/plan.ts"
import { priorHints, baseline, diagnose } from "../src/insights.ts"
import { summary } from "../src/results.ts"
import { overview } from "../src/overview.ts"
import { handoff } from "../src/handoff.ts"
import { randomUUID } from "node:crypto"
import { configSchema, type Run } from "../src/model.ts"

init()
function cli(args: string[], options: { input?: string; exit?: number } = {}) {
  const child = spawnSync(process.execPath, [join(root, "src/cli.ts"), ...args], {
    encoding: "utf8",
    input: options.input,
    timeout: 18000,
  })
  assert.equal(
    child.status,
    options.exit ?? 0,
    JSON.stringify([child.stderr, child.stdout.slice(0, 600), child.error]),
  )
  return child.stdout
}
const json = (...args: string[]) => JSON.parse(cli(args))

test("input and export schemas need no workspace and cannot accidentally start a test", () => {
  const home = join(temp, "without-a-workspace")
  const schema = (args: string[], code = 0) => {
    const child = spawnSync(process.execPath, [join(root, "src/cli.ts"), ...args, "--schema", "--json"], {
      encoding: "utf8",
      timeout: 10000,
      env: { ...process.env, QA_WORKBENCH_HOME: home },
    })
    assert.equal(child.status, code, child.stderr + child.stdout.slice(0, 170))
    assert(!existsSync(home))
    assert(!child.stdout.includes(temp))
    return JSON.parse(child.stdout)
  }
  const input = schema(["plan"])
  assert.deepEqual(input.required, ["target", "goal"])
  assert.equal(input.additionalProperties, false)
  assert.match(input.properties.usePi.description, /model calls/)
  assert.equal(input.properties.widths.uniqueItems, true)
  assert.equal(input.properties.responseOnly.type, "boolean")
  assert(input.properties.probes.items.required.includes("read"))
  assert(schema(["export"]).properties.findings)
  for (const args of [
    ["run", "control"],
    ["plan", "--file", "-"],
    ["export", "latest"],
  ])
    assert.match(schema(args, 2).error, /plan --schema/)
})

test("response CLI previews an exact guest status check without visiting the target", () => {
  const url = "https://feed.example.invalid/month.json"
  const p = json("plan", "--response", url, "--json")
  assert.deepEqual(p.widths, [])
  assert.equal(p.request.responseOnly, true)
  assert.deepEqual(p.request.probes[0].read, { op: "status", value: 200, source: "entry" })
  assert(!p.agent)
  cli(["plan", url, "Look for something", "--response", "--no-agent"], { exit: 2 })
  cli(["replay", "latest", "--response"], { exit: 2 })
  cli(["smoke", url, "--response"], { exit: 2 })
})

test("CLI streams parseable results and supports Markdown, standard input, diagnosis and comparison", () => {
  const text = 'heading "New entry" and button "Save"'
  const filename = join(temp, "required.md")
  writeFileSync(filename, text)
  assert.equal(json("plan", "sample", "--no-agent", "--requirement", filename).request.assertions.length, 2)
  const p = JSON.parse(cli(["plan", "sample", "--no-agent", "--requirement", "-"], { input: text }))
  assert.equal(p.goal, text)
  const checklist = 'Acceptance criteria\n- heading "New entry"\n- button "Save"'
  const pasted = JSON.parse(cli(["plan", "sample", "--no-agent", "--requirement", "-"], { input: checklist }))
  assert.equal(pasted.goal, checklist)
  assert.deepEqual(pasted.request.assertions, p.request.assertions)
  assert.deepEqual(pasted.coverageGaps, [])
  assert.equal(pasted.effect, "inspect")
  const err = JSON.parse(
    cli(["run", "sample", "--requirement", "-", "--data", "-", "--jsonl"], { exit: 2, input: text }),
  )
  assert.equal(err.type, "error")
  const input = JSON.stringify({
    target: "sample",
    goal: "Check empty title handling",
    checks: ["validation"],
    widths: [390],
  })
  const lines = cli(["run", "--file", "-", "--jsonl"], { input, exit: 1 })
    .trim()
    .split("\n")
    .map((line) => JSON.parse(line))
  const result = lines.at(-1)
  assert.equal(result.type, "result")
  assert.equal(result.verdict, "fail")
  assert.equal(result.usage.calls, 0)
  assert(lines.some((e) => e.type === "row" && e.row.id === "empty"))
  const id = result.id
  assert(lines.every((line) => line.id === id))
  const events = cli(["events", id, "--follow"])
    .trim()
    .split("\n")
    .map((line) => JSON.parse(line))
  assert.equal(events.length, lines.length - 1)
  assert(events.every((e, i) => e.seq === i + 1))
  assert.equal(json("diagnose", id).failedChecks[0].ref, "validation/empty@390")
  assert.deepEqual(json("metrics", "latest").failed, ["validation/empty"])
  assert.equal(json("metrics", "--target", "sample", "--last", "2").verdicts.fail, 1)
  assert.equal(json("metrics", "--target", "control").samples, 0)
  assert.deepEqual(json("compare", id, id).changes, [])
  assert.deepEqual(json("scratch", id), [])
  const old = readFileSync(join(runPath(id), "events.jsonl"), "utf8")
  cli(["export", id, "--json"])
  assert.equal(readFileSync(join(runPath(id), "events.jsonl"), "utf8"), old)
})

test("usage includes discarded preview calls without recording request text", () => {
  const at = Date.now()
  receipt({
    at,
    ms: 120,
    kind: "model",
    ok: true,
    role: "planner",
    model: "localtest/test",
    receipt: randomUUID(),
    usage: { input: 7, output: 2, cacheRead: 1, cacheWrite: 0, total: 10, pricing: "estimate", usd: 0.02 },
  })
  receipt({
    at,
    ms: 103,
    kind: "model",
    ok: false,
    role: "reviewer",
    model: "localtest/test",
    receipt: randomUUID(),
    problem: "provider",
  })
  receipt({
    at: at - 4 * 86400000,
    ms: 400,
    kind: "model",
    ok: false,
    receipt: randomUUID(),
    problem: "timeout",
  })
  const recent = json("usage", "--days", "2")
  assert.equal(recent.usage.total, 10)
  assert.equal(recent.usage.calls, 2)
  assert.equal(recent.usage.metered, 1)
  assert.equal(recent.usage.priced, 1)
  assert.equal(recent.models[0].usage.usd, 0.02)
  assert.equal(json("usage").usage.calls, 3)
})

test("prior runs supply limited hints only for the same scope and a dead worker cannot hang a follower", async () => {
  const request = { target: "sample", goal: "Check title", checks: ["validation"], widths: [390] }
  const p = await plan(request)
  p.agent = {
    strategy: "Check the form.",
    steps: ["Inspect the submit control."],
    checkpoints: [{ id: "start", title: "Title input", expected: "Visible" }],
    gaps: [],
  }
  const id = randomUUID()
  const prior: Run = {
    id,
    plan: p,
    started: new Date().toISOString(),
    ended: new Date().toISOString(),
    verdict: "inconclusive",
    rows: [],
    events: [],
    notes: { reviewer: "private-canary" },
    coverage: { required: 2, reached: 0, missing: ["validation/empty @ 390px"] },
    trace: [
      { kind: "action", name: "click", at: Date.now(), width: 390, ms: 7, ok: false, problem: "browser" },
    ],
  }
  write(join(runPath(id), "run.json"), prior)
  const listings = [summary(prior)]
  assert.equal(baseline(p, listings), id)
  for (const delta of [
    { inputKeys: ["guest"] },
    { widths: [720] },
    { account: "other" },
    { fixture: "alias" },
    { contextRevision: "new" },
    { goal: "Different goal" },
  ])
    assert.equal(baseline({ ...p, ...delta }, listings), undefined)
  const hints = priorHints({ ...prior, id: randomUUID(), baseline: id })
  assert.deepEqual(hints?.unsuccessfulTools, ["click"])
  assert(!JSON.stringify(hints).includes("private-canary"))
  const orphan = { ...prior, ended: undefined, verdict: "running" }
  write(join(runPath(id), "run.json"), orphan)
  write(join(dataDir, "active.json"), { id, pid: 2147483647 })
  const last = JSON.parse(cli(["events", id, "--follow"]))
  assert.match(last.event.text, /interrupted/)
  assert.equal(getRun(id).verdict, "inconclusive")
  const recovered = getRun(id)
  assert(recovered.ended)
  assert.equal(recovered.stopReason, "interrupted")
  assert.equal(diagnose(recovered).interruption?.reason, "interrupted")
  assert.match(overview(recovered).fallback, /run stopped unexpectedly/i)
  assert.match(handoff(recovered).cautions.join(" "), /run stopped unexpectedly/i)
  assert.equal(baseline(p, listings), undefined)
  assert.equal(baseline(p, listings, id), id)
})

test("CLI agent submission previews preserve intent but never authorize a saved case", () => {
  saveConfig(
    configSchema.parse({
      models: { executor: { model: "test/executor", thinking: "low" } },
      environments: {
        sandbox: {
          url: "https://site.invalid/",
          commitOrigins: ["https://gateway.invalid"],
          allowModels: true,
        },
      },
    }),
  )
  const input = JSON.stringify({
    target: "sandbox",
    goal: "Check checkout",
    agentPlan: {
      strategy: "One order",
      steps: ["Check confirmation."],
      checkpoints: [{ id: "receipt", title: "Receipt", expected: "Confirmation" }],
    },
  })
  const base = ["plan", "--file", "-", "--agent"]
  const preview = JSON.parse(cli([...base, "--allow-commit", "--save", "training"], { input }))
  assert.equal(preview.effect, "commit")
  assert.equal(preview.widths.length, 1)
  assert.equal(JSON.parse(cli(base, { input })).effect, "interact")
  const saved = loadCase("training")
  assert(saved.requiresCommit)
  assert(!JSON.stringify(saved).includes("allowCommit"))
  assert.equal(json("plan", "--case", "training").effect, "commit")
  const copied = json("plan", "control", "--from-test", "training", "--no-agent")
  assert.equal(copied.goal, saved.request.goal)
  assert.equal(copied.target, "control")
  assert.notEqual(copied.effect, "commit")
  assert.equal(copied.agent, undefined)
  assert(!JSON.stringify(copied).includes("One order"))
  for (const args of [
    ["replay", "latest", "--from-test", "training"],
    ["run", "control", "--from-test", "training", "--from-run", "latest"],
    ["run", "--from-test", "training"],
    ["plan", "control", "--from-test", "training", "--requirement", "-"],
  ]) {
    const conflict = JSON.parse(cli([...args, "--json"], { exit: 2 }))
    assert.match(conflict.error, /one requirement source/)
  }
  const failed = JSON.parse(cli(["run", "--case", "training", "--jsonl"], { exit: 2 }))
  assert.match(failed.error, /explicitly/)
})
