import { temp } from "./support.ts"
import assert from "node:assert/strict"
import { spawn } from "node:child_process"
import { randomUUID } from "node:crypto"
import { once } from "node:events"
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { createServer } from "node:http"
import { join } from "node:path"
import { test, type TestContext } from "node:test"
import { dataDir, getRun, hasCase, init, loadCase, root, saveCase, saveConfig, write } from "../src/local.ts"
import { configSchema } from "../src/model.ts"
import { history } from "../src/run.ts"
import { latestRecords, record } from "../src/verify/records.ts"
import { combined } from "../src/verify-as.ts"

init()
const options = { timeout: 180_000 }
const goal = "Visitors can see the opening hours."
const bin = join(temp, "bin")
const script = join(temp, "moves.json")
const wire = join(temp, "model-calls")
mkdirSync(bin)
process.env.PATH = bin + ":" + process.env.PATH
// A stand-in Pi that drives the real role tools. It logs each start and end,
// so that a test can prove when models were used and tell the replay apart.
writeFileSync(
  join(bin, "pi"),
  `#!/usr/bin/env node
const fs = require("node:fs"), args = process.argv
if (args.includes("--version")) process.exit(0)
const role = args[args.indexOf("--model") + 1].split("/")[1]
const log = (text) => fs.appendFileSync(${JSON.stringify(wire)}, text + "\\n")
fs.readFileSync(0, "utf8")
log(role)
const moves = JSON.parse(fs.readFileSync(${JSON.stringify(script)}, "utf8"))[role]
let n = 0
const next = () => {
  const [name, params] = moves[n]
  process.send({ id: String(n++), name, params })
}
process.on("message", (m) => {
  if (m.error) process.exit(4)
  if (!m.terminate) return next()
  log(role + " done")
  process.exit(0)
})
next()
`,
  { mode: 0o700 },
)
const wired = () => (existsSync(wire) ? readFileSync(wire, "utf8").trim().split("\n") : [])
const called = () => wired().filter((line) => !line.endsWith(" done"))

const planner = [
  [
    "qa_finish",
    {
      strategy: "Open the hours.",
      steps: ["Click Show hours."],
      checkpoints: [{ id: "hours", title: "Opening hours", expected: "Open today is shown.", requirement: goal }],
      gaps: [],
    },
  ],
]
const executor = [
  ["qa_click", { role: "button", name: "Show hours" }],
  ["qa_checkpoint", { id: "hours", selector: "#hours", state: "contains", text: "Open today" }],
  ["qa_finish", { summary: "Read the opening hours.", gaps: [] }],
]
const blocked = [["qa_finish", { summary: "Stopped early.", gaps: ["The hours were not measured."] }]]
const reviewer = [
  [
    "qa_finish",
    {
      text: "The hours are shown.",
      followUp: [],
      gaps: [],
      quality: [
        {
          checkpoint: "hours",
          title: "No closing time",
          impact: "A visitor cannot tell when to leave.",
          expected: "The closing time is shown.",
          actual: "Only the day is shown.",
        },
      ],
    },
  ],
]

type Phase = "agent" | "replay"
async function shop(t: TestContext, moves: { executor?: unknown; reviewer?: unknown } = {}) {
  rmSync(wire, { force: true })
  writeFileSync(script, JSON.stringify({ planner, executor, ...moves }))
  const hits: string[] = []
  const state = { shown: { agent: "Open today", replay: "Open today" }, hold: undefined as Phase | undefined }
  let arrived = () => {}
  const held = new Promise<undefined>((resolve) => (arrived = () => resolve(undefined)))
  const site = createServer((req, res) => {
    hits.push(req.method + " " + req.url)
    const phase: Phase = wired().includes("executor done") ? "replay" : "agent"
    if (state.hold === phase) return arrived()
    res.setHeader("Content-Type", "text/html; charset=utf-8")
    res.end(
      '<!doctype html><html lang="en"><title>Shop</title><meta name="viewport" content="width=device-width">' +
        '<main><h1>Shop</h1><button style="min-height:44px" onclick="hours.textContent=\'' +
        state.shown[phase] +
        '\'">Show hours</button><p id="hours"></p></main></html>',
    )
  }).listen(0, "127.0.0.1")
  await once(site, "listening")
  t.after(() => {
    site.closeAllConnections()
    site.close()
  })
  const url = "http://127.0.0.1:" + (site.address() as { port: number }).port
  const roles = ["planner", "executor", ...(moves.reviewer ? ["reviewer"] : [])]
  saveConfig(
    configSchema.parse({
      models: Object.fromEntries(roles.map((role) => [role, { model: "fixture/" + role }])),
      environments: { shop: { url, widths: [390, 1280], allowModels: true, allowScripts: false } },
    }),
  )
  return { hits, state, url, held }
}

function begin(args: string[], input = goal) {
  const child = spawn(process.execPath, [join(root, "src/cli.ts"), ...args], { cwd: temp })
  let stdout = "",
    stderr = ""
  child.stdout.on("data", (bytes) => (stdout += bytes))
  child.stderr.on("data", (bytes) => (stderr += bytes))
  child.stdin.on("error", () => {})
  child.stdin.end(input)
  const done = once(child, "close").then(([exit]) => ({ exit, stdout, stderr }))
  return { child, done }
}
const base = ["run", "shop", "--agent", "--widths", "390", "--requirement", "-", "--no-survey"]
async function receipt(work: ReturnType<typeof begin>, exit: number) {
  const out = await work.done
  assert.equal(out.exit, exit, out.stdout + out.stderr)
  return JSON.parse(out.stdout)
}

test("one command tests, saves and remeasures one width with models used only once", options, async (t) => {
  const { hits } = await shop(t)
  saveCase("unrelated", { target: "shop", goal: "Page smoke test", checks: ["smoke"] }, "old")
  const other = loadCase("unrelated")
  const work = begin(["run", "shop", "--agent", "--widths", "390", "--requirement", "-", "--verify-as", "hours"])
  const out = await receipt(work, 0)
  assert.match((await work.done).stderr, new RegExp("Run " + out.run.id + "[^]*Report " + out.replay.id))
  assert.deepEqual([out.outcome, out.run.verdict, out.replay.verdict], ["pass", "pass", "pass"])
  assert.deepEqual([out.widths, out.saved, out.next], [[390], "hours", undefined])
  assert.match(out.note, /pass at 390 px/)
  assert.equal(out.view, "#runs/report/" + out.replay.id)
  assert.deepEqual(out.run.coverage, { reached: 2, required: 2, missing: [] })
  assert.deepEqual(out.replay.coverage, { reached: 1, required: 1 })
  assert.deepEqual(called(), ["planner", "executor"])
  assert(hits.length > 0)

  const original = getRun(out.run.id)
  const replay = getRun(out.replay.run)
  assert.notEqual(replay.id, original.id)
  assert.deepEqual([original.plan.widths, replay.plan.widths], [[390], [390]])
  assert.deepEqual([replay.saved, replay.plan.models, original.saved], ["hours", {}, undefined])
  const { request } = loadCase("hours")
  assert.deepEqual([request.widths, request.usePi, request.agentPlan], [[390], false, undefined])

  const { result } = record(out.replay.id)
  assert.deepEqual(result!.items.map((i) => [i.id, i.rows.map((r) => r.id)]), [["shop", ["hours"]]])
  assert.deepEqual(loadCase("unrelated"), other)
  assert.equal(latestRecords().length, 1)
})

test("a healthy replay never replaces a failed or doubtful agent run", options, async (t) => {
  for (const { name, shown, moves, verdicts, exit } of [
    { name: "was-broken", shown: { agent: "Closed" }, verdicts: ["fail", "fail", "pass"], exit: 1 },
    { name: "now-broken", shown: { replay: "Closed" }, verdicts: ["fail", "pass", "fail"], exit: 1 },
    { name: "in-doubt", moves: { reviewer }, verdicts: ["review", "review", "pass"], exit: 3 },
  ]) {
    const { state } = await shop(t, moves)
    Object.assign(state.shown, shown)
    const out = await receipt(begin([...base, "--verify-as", name, "--json"]), exit)
    assert.deepEqual([out.outcome, out.run.verdict, out.replay.verdict], verdicts, name)
    assert.equal(out.saved, name)
    assert(out.next)
    assert.equal(getRun(out.run.id).verdict, verdicts[1])
    assert.equal(called().length, moves ? 3 : 2)
  }
  assert.equal(combined(["fail", "cancelled"]), "fail")
  assert.equal(combined(["cancelled", "pass"]), "cancelled")
  assert.equal(combined(["inconclusive", "pass"]), "inconclusive")
})

test("an incomplete agent run is reported without a saved test or a replay", options, async (t) => {
  await shop(t, { executor: blocked })
  const before = latestRecords().length
  const out = await receipt(begin([...base, "--verify-as", "partial", "--summary"]), 2)
  assert.deepEqual([out.outcome, out.run.verdict, out.saved], ["inconclusive", "inconclusive", null])
  assert.equal(out.replay.status, "not-started")
  assert(out.replay.reason)
  assert.deepEqual([out.replay.id, out.replay.verdict], [undefined, undefined])
  assert.equal(out.view, "#runs/" + out.run.id)
  assert.match(out.note, /Nothing was saved and no replay started/)
  assert.deepEqual([hasCase("partial"), latestRecords().length], [false, before])
})

test("an interrupt stops the current step and stays visible in the outcome", options, async (t) => {
  for (const phase of ["agent", "replay"] as const) {
    const { state, held } = await shop(t)
    state.hold = phase
    const before = latestRecords().length
    const name = "stopped-" + phase
    const work = begin([...base, "--verify-as", name])
    const early = await Promise.race([held, work.done])
    assert(!early, JSON.stringify(early))
    work.child.kill("SIGINT")
    const out = await receipt(work, 130)
    assert.equal(out.outcome, "cancelled")
    if (phase === "agent") {
      assert.deepEqual([out.run.verdict, out.saved, out.replay.status], ["cancelled", null, "not-started"])
      assert.deepEqual([hasCase(name), latestRecords().length], [false, before])
    } else {
      assert.deepEqual([out.run.verdict, out.saved, out.replay.verdict], ["pass", name, "cancelled"])
      assert(hasCase(name))
      assert.equal(record(out.replay.id).progress.recorded, "cancelled")
    }
  }
})

test("conflicting options are refused before a model, the site or any saved work", options, async (t) => {
  const { hits, url } = await shop(t)
  saveCase("taken", { target: "shop", goal: "Page smoke test", checks: ["smoke"] }, "old")
  const taken = loadCase("taken")
  const data = join(temp, "values.json")
  writeFileSync(data, '{"name":"Example"}')
  const before = [history().length, latestRecords().length]
  const refused = async (args: string[], reason: RegExp) => {
    const out = await receipt(begin([...args, "--json"]), 2)
    assert.match(out.error, reason, args.join(" "))
  }
  const named = [...base, "--verify-as", "refused"]
  const swap = (from: string, ...to: string[]) => named.flatMap((arg) => (arg === from ? to : [arg]))
  await refused(swap("--agent"), /Add --agent/)
  await refused(swap("390", "390,1280"), /one browser width/)
  await refused([...named, "--widths", "1280"], /--widths once/)
  await refused(["run", "shop", goal, "--agent", "--verify-as", "refused"], /one browser width/)
  await refused(swap("390", "100"), /280/)
  await refused(swap("shop", url), /saved website/)
  await refused(swap("shop", "sample"), /saved website/)
  await refused(swap("shop", "missing"), /saved website/)
  await refused(swap("refused", "taken"), /already exists/)
  await refused(swap("refused", "Not A Name"), /short lowercase name/)
  await refused(["run", "shop", "--agent", "--widths", "390", "--verify-as", "refused"], /one requirement/)
  for (const [option, ...value] of [
    ["--allow-commit"],
    ["--allow-simulation"],
    ["--no-agent"],
    ["--data", data],
    ["--save", "refused"],
    ["--checks", "render"],
    ["--read-paths", "/lookup"],
    ["--response"],
  ])
    await refused([...named, option!, ...value], new RegExp("Remove " + option))
  await refused(["run", "--case", "taken", "--verify-as", "refused"], /Remove --case/)
  await refused(["plan", ...named.slice(1).filter((arg) => arg !== "--no-survey")], /Unexpected --verify-as/)
  const stream = await begin([...named, "--jsonl"]).done
  assert.equal(stream.exit, 2)
  assert.match(JSON.parse(stream.stdout).error, /Remove --jsonl/)

  const lock = join(dataDir, "active.json")
  write(lock, { id: randomUUID(), pid: process.pid })
  try {
    await refused(named, /Another run is in progress/)
  } finally {
    rmSync(lock)
  }
  assert.deepEqual([hits, wired(), hasCase("refused")], [[], [], false])
  assert.deepEqual([history().length, latestRecords().length], before)
  assert.deepEqual(loadCase("taken"), taken)
})
