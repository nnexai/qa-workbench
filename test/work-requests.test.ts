import { temp } from "./support.ts"
import { directory, git, linux } from "./work-fixture.ts"
import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { rmSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { test } from "node:test"
import { init, root } from "../src/local.ts"
import { evidenceDir } from "../src/work/artifacts.ts"
import { retry, submit } from "../src/work/dispatch.ts"
import { board } from "../src/work/insights.ts"
import { draft } from "../src/work/intake.ts"
import { inspectProject, installProject, forgetProject, planWork, project } from "../src/work/projects.ts"
import { sweep } from "../src/work/sweep.ts"
import { openRequests, revise } from "../src/work/requests.ts"
import { receipt } from "../src/work/summary.ts"
import { enqueue, recent, stopWork, work } from "../src/work/store.ts"

function checkout(project: string, good = true) {
  init()
  const dir = directory()
  git(dir, "init", "-q")
  function commit(value: string, label = "An update is visible") {
    writeFileSync(
      join(dir, "vis.test.mjs"),
      [
        'import {test} from "node:test"',
        'import assert from "node:assert/strict"',
        "test(" + JSON.stringify(label) + ",()=>assert.equal(" + JSON.stringify(value) + ',"visible"))',
      ].join("\n"),
    )
    git(dir, "add", ".")
    git(dir, "commit", "-qm", value)
    return git(dir, "rev-parse", "HEAD")
  }
  const base = commit(good ? "visible" : "stale")
  const profile = {
    format: "qa.project/v1",
    name: "Screen",
    defaults: ["content"],
    checks: [
      {
        id: "content",
        report: "tap",
        title: "Fresh content",
        command: ["node", "--test", "--test-reporter=tap"],
      },
      { id: "file", report: "exit", title: "A file exists", command: ["test", "-f", "vis.test.mjs"] },
    ],
  }
  installProject(inspectProject(dir, { profile, id: project }).project)
  const order = {
    project,
    title: "Edit on two screens",
    brief: "# Edit on two screens\n- Refresh after saving\n- Keep the original file",
    criteria: [{ text: "Refresh after saving", checks: ["content"] }, { text: "Keep the original file" }],
  }
  const resolved = { criteria: [order.criteria[0]!, { text: "Keep the original file", checks: ["file"] }] }
  return { order, resolved, base, commit, dir }
}

function cli(args: string[], data?: unknown) {
  const cmd = spawnSync(process.execPath, [join(root, "src/cli.ts"), "work", ...args, "--json"], {
    cwd: temp,
    env: { PATH: process.env.PATH, HOME: temp, QA_WORKBENCH_HOME: temp },
    encoding: "utf8",
    timeout: 18000,
    input: data ? JSON.stringify(data) : "",
  })
  assert.equal(cmd.status, 0, cmd.stdout + cmd.stderr)
  return JSON.parse(cmd.stdout)
}

test(
  "passing default checks never hide an unmet request, which a linked revision can verify",
  linux,
  async () => {
    const id = "open"
    const { order, resolved, base } = checkout(id)
    const w = await submit(order, undefined, true)
    const first = board()
    assert.equal(first.projects.find((p) => p.id === id)?.verdict, "pass")
    const request = first.requests.find((r) => r.id === w.id)!
    assert.equal(request.action, "assign")
    assert.equal(request.passed, 1)
    assert.equal(request.total, 2)
    assert.equal(request.open[0]?.text, "Keep the original file")
    await submit({ ...order, ...resolved }, undefined, true)
    assert.equal(openRequests(id)[0]?.id, w.id, "an unrelated pass cannot close the ticket")
    assert.equal(cli(["list", "--open", "--project", id])[0].request, w.id)
    const preview = cli(["revise", w.id, "--file", "-", "--plan"], resolved)
    assert.equal(preview.source.commit, base)
    assert.equal(recent(id).length, 2)
    const next = cli(["revise", w.id, "--file", "-", "--expect", preview.stamp, "--summary"], resolved)
    assert.equal(next.previous, w.id)
    assert.equal(next.request, w.id)
    assert.equal(next.verdict, "pass")
    assert.equal(next.source.commit, base)
    assert.deepEqual(openRequests(id), [])
    assert.equal(work(w.id).plan.gaps.length, 1)
    assert.equal(draft({ project: id, brief: order.brief }).mappings[1]?.previous, next.id)
    await assert.rejects(retry(w.id), /newer follow-up/)
    rmSync(evidenceDir(next.id), { recursive: true })
    const reopened = openRequests(id)[0]!
    assert.equal(reopened.id, next.id)
    assert.equal(reopened.verdict, "inconclusive")
    assert.equal(reopened.attempts, 2)
    forgetProject(id)
    assert.equal(board().requests.find((r) => r.request === w.id)?.id, next.id)
  },
)

test(
  "revisions cannot change the brief, drop or reorder criteria, or submit new commands",
  linux,
  async () => {
    const { order, resolved } = checkout("frozen")
    const w = await submit(order, undefined, true)
    for (const raw of [
      { criteria: [order.criteria[0]] },
      { criteria: resolved.criteria.toReversed() },
      { criteria: [...order.criteria, { text: "More" }] },
      { criteria: [{ text: "Close the request" }, order.criteria[1]] },
      { ...resolved, command: ["true"] },
      { ...resolved, checks: ["file"] },
      { ...resolved, brief: "Other" },
    ])
      assert.throws(() => revise(w.id, raw))
    const next = revise(w.id, resolved)
    const queued = enqueue(planWork(next.order), next.previous)
    assert.equal(openRequests("frozen")[0]?.action, "wait")
    assert.throws(() => revise(queued.id, resolved), /progress/)
    stopWork(queued.id)
    assert.equal(openRequests("frozen")[0]?.id, w.id)
    assert.equal(recent("frozen").length, 2)
    await retry(w.id, undefined, undefined, true)
    await assert.rejects(retry(queued.id), /newer follow-up/)
  },
)

test(
  "a failing request stays open through a replacement test and closes after an actual regression check",
  linux,
  async () => {
    const id = "failure"
    const { order, resolved, commit, dir } = checkout(id, false)
    const w = await submit({ ...order, ...resolved }, undefined, true)
    assert.equal(w.verdict, "fail")
    commit("visible", "An unrelated check")
    const unrelated = await retry(w.id, "HEAD", undefined, true)
    assert.equal(unrelated.verdict, "review")
    assert.equal(unrelated.results[0]?.outcome, "pass")
    assert.equal(receipt(unrelated).criteria?.[0]?.outcome, "review")
    assert.equal(receipt(unrelated).concerns?.[0]?.id, w.id)
    assert.equal(openRequests(id)[0]?.open.length, 1)
    assert.equal(openRequests(id)[0]?.conflict?.kind, "changed")
    assert.equal(openRequests(id)[0]?.verdict, "review")
    assert.equal(draft({ project: id, brief: order.brief }).mappings[0]?.basis, "unmapped")
    commit("visible")
    const verified = await retry(unrelated.id, "HEAD", undefined, true)
    assert.equal(verified.verdict, "pass")
    assert.equal(verified.request, w.id)
    assert.deepEqual(openRequests(id), [])
    writeFileSync(
      join(dir, "additional.test.mjs"),
      'import {test} from "node:test"\ntest("additional",()=>{})\n',
    )
    git(dir, "add", ".")
    git(dir, "commit", "-qm", "Broaden suite")
    const broader = await retry(verified.id, "HEAD", undefined, true)
    assert.equal(broader.verdict, "pass")
    assert.deepEqual(openRequests(id), [])
    rmSync(evidenceDir(verified.id), { recursive: true })
    assert.equal(work(broader.id).verdict, "review")
    assert.equal(receipt(work(broader.id)).criteria?.[0]?.outcome, "review")
    assert.equal(recent(id)[0]?.verdict, "review")
    assert.equal(openRequests(id)[0]?.open.length, 1)
    const again = await retry(broader.id, "HEAD", undefined, true)
    assert.equal(again.verdict, "review")
    assert.equal(again.concerns?.[0]?.id, w.id)
  },
)

test("a preview stamp protects the scope, profile and Git commit up to submission", linux, async () => {
  const { order, commit } = checkout("preview")
  const preview = planWork(order)
  assert.match(preview.stamp!, /^[a-f0-9]{64}$/)
  await assert.rejects(
    submit({ ...order, title: "Other" }, undefined, false, undefined, preview.stamp),
    /changed/,
  )
  commit("stale")
  await assert.rejects(submit(order, undefined, false, undefined, preview.stamp), /changed/)
  assert.equal(recent("preview").length, 0)
  const latest = planWork(order)
  const measured = await submit(order, undefined, true, undefined, latest.stamp)
  assert.equal(measured.plan.source.commit, latest.source.commit)
  assert.equal(measured.verdict, "fail")
})

test("redelivery cannot satisfy a new preview with an old passing commit", linux, async () => {
  const { order, resolved, commit } = checkout("redeliver")
  const input = { ...order, ...resolved, key: "same" }
  const old = await submit(input, undefined, true)
  assert.equal(old.verdict, "pass")
  commit("stale")
  assert.equal((await submit(input)).id, old.id)
  await assert.rejects(submit(input, undefined, true, undefined, planWork(input).stamp), /different preview/)
  assert.equal(recent("redeliver").length, 1)
})

test("a required comparison cannot be dropped or replaced by an easier reference", linux, async () => {
  const { order, resolved, base, commit, dir } = checkout("reference")
  const newer = commit("visible", "Same new test")
  const before = await submit({ ...order, ...resolved, against: base }, undefined, true)
  assert.equal(before.verdict, "review")
  writeFileSync(join(dir, "other.txt"), "unrelated edit")
  git(dir, "add", ".")
  git(dir, "commit", "-qm", "next")
  assert.throws(() => revise(before.id, { ...resolved, against: newer }), /original reference/)
  await assert.rejects(retry(before.id, "HEAD", newer), /original reference/)
  const checked = await retry(before.id, "HEAD", undefined, true)
  assert.equal(checked.plan.reference?.commit, base)
  assert.equal(checked.verdict, "review")
  assert.equal(openRequests("reference")[0]?.id, checked.id)
})

test("request sweeps carry exact optional scope and references to a later commit once", linux, async () => {
  const id = "later"
  const { order, resolved, base, commit } = checkout(id, false)
  const failed = commit("stale again")
  const ask = { ...order, ...resolved, against: base, ref: failed }
  const a = await submit({ ...ask, key: "delivery1" }, undefined, true)
  const b = await submit({ ...ask, key: "delivery2" }, undefined, true)
  assert.equal(openRequests(id).length, 2)
  const same = await sweep({ mode: "requests", projects: [id] }, false)
  assert.deepEqual(same.items, [])
  assert.equal(same.skipped.length, 2)
  assert.equal(same.remaining?.length, 2)
  commit("not fixed")
  const preview = cli(["sweep", "--plan", "--project", id, "--mode", "requests"])
  assert.equal(preview.preview, true)
  assert.deepEqual(preview.items, [])
  assert.deepEqual(
    preview.plans.map((p: any) => p.previous),
    [b.id, a.id],
  )
  assert.equal(preview.plans[0].from, failed)
  assert.deepEqual(preview.plans[0].checks, ["content", "file"])
  assert.equal(recent(id).length, 2)
  const fixed = commit("visible")
  await assert.rejects(
    sweep({ mode: "requests", projects: [id], expect: preview.stamp }, false),
    /sweep changed/,
  )
  assert.equal(recent(id).length, 2)
  const current = await sweep({ mode: "requests", projects: [id], plan: true }, true)
  const next = cli(["sweep", "--project", id, "--mode", "requests", "--expect", current.stamp])
  assert.equal(next.items.length, 2)
  assert.deepEqual(next.blocked, [])
  assert.deepEqual(next.remaining, [])
  for (const entry of next.items) {
    const run = work(entry.id)
    assert.equal(run.verdict, "pass")
    assert.equal(run.request, run.previous)
    assert.equal(run.plan.order.key, undefined)
    assert.equal(run.plan.order.brief, order.brief)
    assert.deepEqual(run.plan.order.criteria, resolved.criteria)
    assert.equal(run.plan.source.commit, fixed)
    assert.equal(run.plan.reference?.commit, base)
    assert.equal(run.results[0]?.comparison, "improved")
  }
  assert.deepEqual(openRequests(id), [])
  const none = await sweep({ mode: "requests", projects: [id] }, false)
  assert.deepEqual(none.items, [])
  assert.equal(none.skipped.length, 1)
  assert.equal(recent(id).length, 4)
})

test(
  "request sweeps report gaps, changed profiles, unrelated commits and work in flight",
  linux,
  async () => {
    const id = "request-guards"
    const { order, resolved, commit, dir } = checkout(id, false)
    const original = project(id)
    const ticket = await submit({ ...order, ...resolved }, undefined, true)
    const gap = await submit(order, undefined, true)
    const run = () => sweep({ mode: "requests", projects: [id] }, false)
    const pending = enqueue(planWork({ project: id }))
    assert.match((await run()).blocked[0]!.reason, /already pending/)
    stopWork(pending.id)
    commit("visible")
    installProject({ ...original, profile: { ...original.profile, name: "Different" } }, true)
    const changed = await run()
    assert.equal(changed.blocked.length, 2)
    assert.match(changed.blocked[0]!.reason, /profile changed/)
    installProject(original, true)
    git(dir, "checkout", "-q", "--orphan", "unrelated")
    git(dir, "commit", "-qm", "Separate branch")
    const disconnected = await run()
    assert.deepEqual(disconnected.items, [])
    assert.match(disconnected.blocked.find((e) => e.previous === ticket.id)!.reason, /does not advance/)
    assert.match(disconnected.blocked.find((e) => e.previous === gap.id)!.reason, /needs evidence/)
    assert.equal(disconnected.remaining?.length, 2)
    assert.equal(recent(id).length, 3)
  },
)

test(
  "a passing ancestor cannot close a failed ticket through a manual retry or revised assignment",
  linux,
  async () => {
    const id = "older-pass"
    const { order, resolved, base, commit } = checkout(id)
    commit("stale")
    const failed = await submit({ ...order, ...resolved }, undefined, true)
    assert.equal(failed.verdict, "fail")
    await assert.rejects(retry(failed.id, base, undefined, true), /descendant/)
    const next = revise(failed.id, { ...resolved, ref: base })
    await assert.rejects(submit(next.order, next.previous, true), /descendant/)
    const historic = await submit({ ...order, ...resolved, ref: base }, undefined, true)
    assert.equal(historic.verdict, "pass")
    assert.equal(openRequests(id)[0]!.id, failed.id)
    assert.equal(recent(id).length, 2)
  },
)
