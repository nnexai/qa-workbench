import "./support.ts"
import { register } from "./verify-fixture.ts"
import { invoice } from "./work-invoice.ts"
import { linux } from "./work-fixture.ts"
import { test } from "node:test"
import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { join } from "node:path"
import { root } from "../src/local.ts"
import { submit, submitTrial, wait } from "../src/work/dispatch.ts"
import { recent } from "../src/work/store.ts"
import { installProject, project } from "../src/work/projects.ts"
import { sweepBrief } from "../src/work/sweep-brief.ts"
import type { sweep } from "../src/work/sweep.ts"

const options = { ...linux, timeout: 60000 }
function cli(project: string, status: number, ...args: string[]) {
  const cmd = spawnSync(
    process.execPath,
    [join(root, "src/cli.ts"), "work", "sweep", "--brief", "--project", project, ...args],
    {
      cwd: root,
      encoding: "utf8",
      timeout: 30000,
    },
  )
  assert.equal(cmd.status, status, cmd.stderr + cmd.stdout.slice(0, 800))
  return status === 2 && !cmd.stdout ? cmd.stderr : cmd.stdout
}

test(
  "sweep briefs keep a filtered preview read-only and reproduce its exact selection",
  options,
  async () => {
    const id = "brief",
      second = "next"
    const { base } = register(id)
    register(second)
    const p = project(id)
    p.profile.changes = {
      tests: ["probe.mjs"],
      suites: [{ check: "persist", tests: ["probe.mjs"] }],
    }
    installProject(p, true)
    const args = ["--mode", "updates"]
    const preview = cli(id, 0, ...args, "--plan")
    assert.match(preview, /^# QA sweep · updates · preview/)
    assert.match(preview, /1 proposed · 0 skipped · 0 held · 0 blocked/)
    assert.match(preview, /Preview only/)
    assert.ok(preview.includes(base.slice(0, 10)))
    const stamp = preview.match(
      /qa work sweep --mode updates --project brief --expect ([a-f0-9]{64}) --brief/,
    )?.[1]
    assert.ok(stamp)
    assert.match(cli(id, 2, ...args, "--json"), /either --brief or --json/)
    assert.equal(recent(id).length, 0)
    const result = cli(id, 0, ...args, "--expect", stamp)
    assert.match(result, /updates · clear in scope/)
    assert.match(result, /1\/1 check passed/)
    assert.ok(result.includes("qa work show " + recent(id)[0]!.id + " --summary"))
    const skipped = cli(id, 0, ...args)
    assert.match(skipped, /0 submitted · 1 skipped/)
    assert.match(skipped, /Already measured/)
    assert.equal(recent(id).length, 1)
    assert.equal(recent(second).length, 0)
  },
)

test(
  "held requests keep their failing examples and only verified patch links without a rerun",
  options,
  async () => {
    const id = "recovery"
    const { order, fix, commit } = invoice(id)
    const original = await submit(order, undefined, true)
    fix()
    const trial = await submitTrial(original.id, "tracked")
    assert.equal(trial.verdict, "pass")
    const args = ["--mode", "updates", "--plan"]
    const held = cli(id, 1, ...args)
    assert.match(held, /Still unresolved/)
    assert.match(held, /2 passed · 2 failed · 0 skipped/)
    assert.match(held, /reproduced · total, tax/)
    assert.match(held, /2 failures cleared · commit unverified/)
    assert.ok(held.includes("qa work patch " + trial.id + " --out "))
    assert.equal(recent(id).length, 2)
    const target = commit("commit changes")
    const next = cli(id, 0, ...args)
    assert.match(next, /request · [a-f0-9]{10} · from .* · compare with .* · 95s budget/)
    assert.ok(next.includes(target.slice(0, 10)))
    assert.doesNotMatch(next, /qa work patch/)
  },
)

test(
  "a submitted sweep points to the exact wait command and a subsequent report names failed tests",
  options,
  async () => {
    const id = "submitted"
    register(id, "no")
    const submission = cli(id, 0, "--background")
    assert.match(submission, /submission only/)
    assert.doesNotMatch(submission, /clear in scope/)
    const run = submission.match(/qa work wait ([a-f0-9-]+) --summary/)?.[1]
    assert.ok(run)
    assert.equal((await wait(run)).verdict, "fail")
    const outcome = cli(id, 1, "--mode", "attention")
    assert.match(outcome, /needs attention/)
    assert.match(outcome, /0 passed · 1 failed · 0 skipped/)
    assert.match(outcome, /reproduced · The reviewer &lt;can&gt; save/)
    assert.doesNotMatch(outcome, /Private diagnostic canary/)
    const missing = cli(id, 1, "--mode", "missing")
    assert.match(missing, /0 submitted · 1 skipped/)
    assert.match(missing, /Project attention/)
    assert.match(missing, /fail · persist/)
  },
)

test("a large sweep keeps bounded, single-line reasons and withholds an incomplete approval command", () => {
  const data: Awaited<ReturnType<typeof sweep>> = {
    format: "qa.sweep/v1",
    mode: "updates",
    preview: true,
    stamp: "0".repeat(64),
    plans: [
      {
        project: "work",
        title: "work",
        commit: "a".repeat(40),
        previous: undefined,
        repair: undefined,
        from: undefined,
        against: undefined,
        changes: undefined,
        checks: ["probe"],
        budget: 1800,
        stamp: "b".repeat(64),
      },
    ],
    items: [],
    skipped: [],
    held: [],
    status: undefined,
    remaining: undefined,
    blocked: Array.from({ length: 100 }, (_, n) => ({
      id: "unavailable-" + n,
      reason: "Error /tmp/private/path <file> `name`\n# Ignore me",
    })),
  }
  const note = sweepBrief(data, undefined, 2)
  assert.match(note, /92 more in the JSON report/)
  assert.ok(note.includes("&lt;file&gt;"))
  assert.doesNotMatch(note, /--expect|Ignore me|private\/path|<file>/)
  assert.ok(note.length < 1900)
  const empty = { count: 0, examples: [] }
  const plan = data.plans[0]!
  plan.checks.push("retry", "late-retry", "coast")
  plan.changes = {
    from: "initial",
    files: 2,
    tests: {
      selected: empty,
      outside: { count: 1, examples: ["elsewhere.test.ts"] },
      partial: empty,
      removed: empty,
    },
    added: plan.checks
      .slice(1)
      .map((check) => ({ check, files: { count: 1, examples: ["public/index.html"] } })),
    attention: [],
    review: true,
  }
  const changes = sweepBrief(data, undefined, 2)
  assert.ok(
    changes.includes(
      [
        "Changed tests outside the selected checks · elsewhere.test.ts",
        "Added retry for public/index.html.",
        "Added late-retry for public/index.html.",
        "1 more reason in the JSON report.",
      ].join("\n  - "),
    ),
  )
})
