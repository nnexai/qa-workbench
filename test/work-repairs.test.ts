import "./support.ts"
import { git, linux } from "./work-fixture.ts"
import { invoice } from "./work-invoice.ts"
import assert from "node:assert/strict"
import { rmSync } from "node:fs"
import { test } from "node:test"
import { evidenceDir } from "../src/work/artifacts.ts"
import { retry, submit } from "../src/work/dispatch.ts"
import { board } from "../src/work/insights.ts"
import { installProject, project } from "../src/work/projects.ts"
import { openRequests } from "../src/work/requests.ts"
import { deleteWork, work } from "../src/work/store.ts"
import { sweep } from "../src/work/sweep.ts"

const opts = { ...linux, timeout: 60000 }
async function recover(
  id: string,
  settings: { routed?: boolean; reference?: boolean; confirm?: boolean } = {},
) {
  const repo = invoice(id)
  const p = project(id)
  p.profile.changes = {
    tests: ["*.test.mjs"],
    suites: [
      { check: "amounts", tests: ["invoice.test.mjs"], when: settings.routed ? ["invoice.json"] : undefined },
    ],
  }
  installProject(p, true)
  const ticket = {
    ...repo.order,
    title: "BILL-17",
    checks: ["amounts"],
    against: settings.reference ? repo.good : undefined,
    confirm: settings.confirm ?? true,
  }
  const failed = await submit(ticket, undefined, true)
  assert.equal(failed.verdict, "fail")
  repo.fix()
  const at = repo.commit("Fix the invoice")
  const closed = await retry(failed.id, "HEAD", undefined, true)
  assert.equal(closed.verdict, "pass")
  assert.equal(openRequests(id).length, 0)
  const base = await submit({ project: id }, undefined, true)
  assert.equal(base.verdict, "pass")
  const run = (opts: { plan?: boolean; expect?: string } = {}) =>
    sweep({ mode: "updates", projects: [id], ...opts }, false)
  const regress = () => {
    repo.change(2250, 500, -2500)
    return repo.commit("Change invoice again")
  }
  return { ...repo, at, closed, failed, base, run, regress }
}

test(
  "a repaired optional acceptance test reopens the original ticket on the next regression even when defaults and file routing miss it",
  opts,
  async () => {
    const id = "recur"
    const { at, closed, failed, run, regress, fix, commit } = await recover(id)
    const guard = board().repairs.find((r) => r.id === closed.id)!
    assert.equal(guard.repair.failure, failed.id)
    assert.deepEqual(guard.repair.checks, ["amounts"])
    assert.equal((await run({ plan: true })).plans.length, 0)
    const head = regress()
    const requests = await sweep({ mode: "requests", projects: [id], plan: true }, false)
    assert.equal(requests.plans.length, 0)
    const preview = await run({ plan: true })
    const plan = preview.plans.find((p) => p.previous === closed.id)!
    assert.deepEqual(preview.plans.find((p) => !p.previous)!.checks, ["smoke"])
    assert.equal(plan.commit, head)
    assert.equal(plan.against, at)
    assert.deepEqual(plan.checks, ["amounts"])
    assert.deepEqual(plan.repair, guard.repair)
    assert.equal(plan.budget, 95)
    const swept = await run({ expect: preview.stamp })
    const latest = swept.items.find((w) => w.previous === closed.id)!
    assert.equal(latest.verdict, "fail")
    assert.equal(work(latest.id).results[0]!.comparison, "regression")
    assert.equal(work(latest.id).results[0]!.confirmation, "reproduced")
    assert.equal(swept.remaining?.[0]?.id, latest.id)
    assert.equal(openRequests(id)[0]!.request, failed.id)
    assert.equal(
      board().repairs.some((r) => r.project === id),
      false,
    )
    const same = await run()
    assert.equal(same.items.length, 0)
    assert.equal(same.remaining?.[0]?.verdict, "fail")
    fix()
    commit("Restore the correct amount")
    const repaired = await run()
    assert.equal(repaired.remaining?.length, 0)
    assert.ok(repaired.items.every((w) => w.verdict === "pass"))
    assert.equal(board().repairs.find((r) => r.project === id)?.repair.failure, latest.id)
    assert.equal((await run()).items.length, 0)
  },
)

test(
  "a repair keeps its reference, ticket and costs distinct even when a wider project check ran",
  opts,
  async () => {
    const id = "recur-routed"
    const { good, at, closed, run, regress, dir } = await recover(id, { routed: true, reference: true })
    git(dir, "commit", "-qm", "Later unrelated revision", "--allow-empty")
    const stable = await run()
    const ticket = stable.items.find((w) => w.previous === closed.id)!
    assert.equal(ticket.verdict, "pass")
    assert.equal(work(ticket.id).plan.reference?.commit, good)
    assert.equal(stable.remaining?.length, 0)
    assert.equal((await run({ plan: true })).plans.length, 0)
    const current = regress()
    const reviewed = await run({ plan: true })
    assert.deepEqual(
      reviewed.plans.map((p) => p.checks),
      [["smoke", "amounts"], ["amounts"]],
    )
    assert.equal(reviewed.plans[1]?.against, good)
    assert.notEqual(reviewed.plans[1]?.from, at)
    const failed = await run({ expect: reviewed.stamp })
    assert.equal(failed.items.filter((w) => w.verdict === "fail" && w.commit === current).length, 2)
    assert.equal(failed.remaining?.length, 1)
    assert.equal(openRequests(id)[0]!.previous, ticket.id)
  },
)

test(
  "only retained confirmed failures are followed and a missing source invalidates the plan stamp",
  opts,
  async () => {
    for (const [suffix, removed] of [
      ["delete", true],
      ["lost", false],
    ] as const) {
      const id = "recur-" + suffix
      const { failed, regress, run } = await recover(id)
      regress()
      const preview = await run({ plan: true })
      assert.equal(preview.plans.filter((p) => p.repair).length, 1)
      if (removed) deleteWork(failed.id)
      else rmSync(evidenceDir(failed.id), { recursive: true })
      await assert.rejects(run({ expect: preview.stamp }), /changed/)
      assert.equal((await run({ plan: true })).plans.filter((p) => p.repair).length, 0)
    }
    const quick = await recover("recur-once", { confirm: false })
    quick.regress()
    assert.equal((await quick.run({ plan: true })).plans.filter((p) => p.repair).length, 0)
  },
)
