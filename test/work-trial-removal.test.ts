import { temp } from "./support.ts"
import { git, linux } from "./work-fixture.ts"
import { invoice } from "./work-invoice.ts"
import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { writeFileSync } from "node:fs"
import { join } from "node:path"
import { DatabaseSync } from "node:sqlite"
import { test } from "node:test"
import { root } from "../src/local.ts"
import { workDir } from "../src/work/artifacts.ts"
import { followup } from "../src/work/followup.ts"
import { board } from "../src/work/insights.ts"
import { planWork } from "../src/work/projects.ts"
import { openRequests } from "../src/work/requests.ts"
import { drain } from "../src/work/runner.ts"
import { deleteWork, enqueue, patchFor, projectHistory, stopWork, work } from "../src/work/store.ts"
import { prepareTrial } from "../src/work/trial.ts"
import type { Work } from "../src/work/types.ts"

const options = { ...linux, timeout: 60_000 }
// Keep ownership deterministic when a fixture deliberately leaves a retry in the queue.
async function finish(item: Work) {
  await drain(new AbortController().signal)
  return work(item.id)
}
function trial(original: Work) {
  const { plan, bytes } = prepareTrial(original.id, "tracked")
  return finish(enqueue(plan, original.id, false, bytes))
}
function marker(item: Work) {
  const db = new DatabaseSync(join(workDir, "queue.sqlite"), { readOnly: true })
  try {
    const row = db.prepare("SELECT * FROM superseded_trials WHERE trial=?").get(item.id)
    return row && { ...row }
  } finally {
    db.close()
  }
}

test("removing a failed trial cannot promote an older fix or affect an independent ticket", options, async () => {
  const project = "withdraw-trial"
  const { order, fix, partial } = invoice(project)
  const base = await finish(enqueue(planWork(order)))
  const other = await finish(enqueue(planWork(order)))
  const candidate = (id: string) => openRequests(project).find((r) => r.id === id)?.candidate?.work
  fix()
  const first = await trial(base)
  const independent = await trial(other)
  assert.equal(candidate(base.id), first.id)
  partial()
  const failed = await trial(base)
  assert.equal(failed.verdict, "fail")
  assert.equal(candidate(base.id), undefined)
  deleteWork(failed.id)
  assert.equal(candidate(base.id), undefined)
  assert.equal(candidate(other.id), independent.id)
  assert.equal(work(first.id).verdict, "pass")
  assert.deepEqual(marker(first), { trial: first.id, original: base.id })
  assert.equal(projectHistory(project, true).some((w) => w.removed), false)
  assert.equal(board().requests.find((r) => r.id === base.id)?.candidate, undefined)

  fix()
  const later = await trial(base)
  assert.equal(candidate(base.id), later.id)
  deleteWork(first.id)
  assert.equal(marker(first), undefined)
  deleteWork(other.id)
  assert.equal(candidate(base.id), later.id)
})

test("withdrawals cover linked measurements, even if a newer original is removed first", options, async () => {
  const project = "withdraw-followup"
  const { order, fix, partial, dir, commit } = invoice(project)
  const first = await finish(enqueue(planWork(order)))
  fix()
  const earlier = await trial(first)
  async function advance(base: Work) {
    git(dir, "restore", "invoice.json")
    writeFileSync(join(dir, "README.md"), base.id)
    commit("Keep the bug on a newer commit")
    return finish(enqueue(planWork(order), base.id))
  }
  const next = await advance(first)
  const status = () => followup(work(first.id))
  assert.equal(status()?.earlierCandidate?.work, earlier.id)
  partial()
  const failed = await trial(next)
  assert.equal(failed.verdict, "fail")
  deleteWork(failed.id)
  assert.equal(status()?.work, next.id)
  assert.equal(status()?.earlierCandidate, undefined)
  assert.throws(() => prepareTrial(next.id, { fromTrial: earlier.id }), /intact earlier trial/)

  fix()
  const fresh = await trial(next)
  assert.equal(status()?.candidate?.work, fresh.id)
  const third = await advance(next)
  partial()
  const latest = await trial(third)
  assert.equal(latest.verdict, "fail")
  deleteWork(third.id)
  assert.equal(status()?.work, next.id)
  assert.equal(status()?.candidate, undefined)
  deleteWork(latest.id)
  assert.equal(status()?.candidate, undefined)
  assert.deepEqual(marker(fresh), { trial: fresh.id, original: next.id })
  deleteWork(next.id)
  assert.equal(marker(fresh), undefined)
  assert.equal(openRequests(project)[0]?.candidate, undefined)
})

test("a removed cancelled or interrupted exact retry still supersedes an unticketed trial", options, async () => {
  const project = "withdraw-replay"
  const { order, fix } = invoice(project)
  const base = await finish(enqueue(planWork({ project, checks: order.checks })))
  const candidate = () => followup(work(base.id))?.candidate?.work
  const replay = (prior: Work) => enqueue(prior.plan, prior.id, false, patchFor(prior).bytes)
  fix()
  const first = await trial(base)
  assert.equal(candidate(), first.id)
  const cancelled = replay(first)
  assert.equal(stopWork(cancelled.id).verdict, "cancelled")
  deleteWork(cancelled.id)
  assert.equal(candidate(), undefined)

  const fresh = await finish(replay(first))
  assert.equal(candidate(), fresh.id)
  const interrupted = replay(fresh)
  // A real owner claims this synthetic receipt and exits before starting a check.
  const owner = execFileSync(
    process.execPath,
    ["--input-type=module", "-e", 'import { claim } from "./src/work/store.ts"; console.log(claim().id)'],
    { cwd: root, env: { HOME: temp, QA_WORKBENCH_HOME: temp, PATH: process.env.PATH }, timeout: 10000 },
  )
  assert.equal(owner.toString().trim(), interrupted.id)
  assert.equal(work(interrupted.id).verdict, "inconclusive")
  deleteWork(interrupted.id)
  assert.equal(candidate(), undefined)
  assert.equal(marker(fresh)?.original, base.id)
  deleteWork(base.id)
  assert.equal(marker(first), undefined)
  assert.equal(marker(fresh), undefined)
  assert.equal(work(fresh.id).trialRemoved, true)
})
