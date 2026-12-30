import "./support.ts"
import { directory, git, gitOnly, linux } from "./work-fixture.ts"
import assert from "node:assert/strict"
import { getEventListeners } from "node:events"
import { existsSync, readFileSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { afterEach, test } from "node:test"
import { setTimeout as delay } from "node:timers/promises"
import { init } from "../src/local.ts"
import { InputError } from "../src/model.ts"
import { evidenceDir } from "../src/work/artifacts.ts"
import { retry, submit, wait } from "../src/work/dispatch.ts"
import { firstParents } from "../src/work/git.ts"
import { board } from "../src/work/insights.ts"
import { isolate, latestIsolation } from "../src/work/isolate.ts"
import { inspectProject, installProject, planWork, project } from "../src/work/projects.ts"
import {
  deleteWork,
  enqueue,
  pending,
  projectHistory,
  recent,
  scratch,
  stopWork,
  work,
} from "../src/work/store.ts"

init()
afterEach(async () => {
  for (const w of pending()) {
    try {
      stopWork(w.id)
    } catch (e) {
      if (!work(w.id).ended) throw e
    }
    await wait(w.id, { timeout: 3 })
  }
})

// Different failures deliberately have the same clipped display name.
function fixture(id: string) {
  const dir = directory()
  git(dir, "init", "-q")
  writeFileSync(
    join(dir, "suite.mjs"),
    [
      'import {test} from "node:test"',
      'import assert from "node:assert/strict"',
      'import {readFileSync, writeFileSync, existsSync} from "node:fs"',
      'import {setTimeout as delay} from "node:timers/promises"',
      'let state = readFileSync("version", "utf8").split(" ")[0]',
      'if (state === "gate") {',
      '  const path = process.env.QA_ARTIFACTS + "/"',
      '  writeFileSync(path + "ready.txt", "waiting")',
      '  while (!existsSync(path + "answer.txt")) await delay(25)',
      '  state = readFileSync(path + "answer.txt", "utf8")',
      '}',
      'const prefix = "Pricing ".repeat(26)',
      'test(prefix + "amount", {skip:state==="skip"}, () => assert.notEqual(state, "bad"))',
      'test(prefix + (state==="rename"?"levy":"tax"), () => assert.notEqual(state, "other"))',
    ].join("\n"),
  )
  let version = 0
  function commit(state: string) {
    writeFileSync(join(dir, "version"), state + " " + ++version)
    git(dir, "add", "suite.mjs", "version")
    git(dir, "commit", "-qm", state)
    return git(dir, "rev-parse", "HEAD")
  }
  const base = commit("ok")
  installProject(
    inspectProject(dir, {
      id,
      profile: {
        format: "qa.project/v1",
        name: "Pricing",
        defaults: ["balance"],
        checks: ["balance", "second"].map((id) => ({
          id,
          title: id,
          report: "tap",
          timeout: 15,
          command: ["node", "--test", "--test-reporter=tap", "suite.mjs"],
        })),
      },
    }).project,
  )
  const compare = (against = base, extra = {}) => submit({ project: id, against, ...extra }, undefined, true)
  return { dir, base, commit, compare }
}

test("first-parent paths reject side branches, mutable refs and unrelated history", gitOnly, () => {
  const { dir, base, commit } = fixture("line")
  git(dir, "switch", "-qc", "side")
  const branch = commit("side")
  git(dir, "switch", "-q", "--detach", base)
  const middle = commit("ok")
  git(dir, "merge", "-q", "--no-ff", "-s", "ours", "-m", "merge", branch)
  const head = git(dir, "rev-parse", "HEAD")
  assert.deepEqual(firstParents(dir, base, head), [base, middle, head])
  assert.throws(() => firstParents(dir, branch, head), /first-parent/)
  assert.throws(() => firstParents(dir, middle, branch), /first-parent/)
  for (const ref of [head, "HEAD", "--all", base.slice(0, 9), base + "^"])
    assert.throws(() => firstParents(dir, ref, head), /full commit IDs/)
  git(dir, "replace", head, branch)
  assert.deepEqual(firstParents(dir, base, head), [base, middle, head])
})

test("isolate one reversal without changing the board or a request", linux, async () => {
  const id = "pricing"
  const { dir, base, commit, compare } = fixture(id)
  const commits = [base, ...["bad", "ok", "ok", "ok", "bad", "bad", "bad", "bad"].map(commit)]
  const seed = await compare(base, { criteria: [{ text: "private brief", checks: ["balance"] }] })
  assert.equal(seed.results[0]!.comparison, "regression")
  git(dir, "switch", "-q", "--detach", commits[4]!)
  writeFileSync(join(dir, "version"), "private draft")
  const before = board()
  const plan = await isolate(seed.id, { plan: true })
  assert.equal(plan.status, "planned")
  assert.equal(plan.distance, 8)
  assert.equal(plan.needed, 3)
  assert.equal(plan.limit, 6)
  assert.equal(plan.tests, 2)
  assert.deepEqual(plan.probes, [])
  assert.doesNotMatch(JSON.stringify(plan), /private brief|private draft/)
  const invalid = [{ limit: 0 }, { limit: 17 }, { limit: 1.5 }, { ref: base }, { plan: true, expect: plan.stamp }]
  for (const raw of invalid) await assert.rejects(isolate(seed.id, raw))
  await assert.rejects(isolate(seed.id, { limit: 2, expect: plan.stamp }), /reviewed isolation/)
  assert.equal(recent(id).length, 1)

  const report = await isolate(seed.id, { check: "balance", expect: plan.stamp })
  assert.equal(report.status, "isolated")
  assert.equal(report.remaining, 1)
  assert.equal(report.passing.commit, commits[4])
  assert.equal(report.failing.commit, commits[5])
  assert.deepEqual(report.probes.map((q) => [q.commit, q.outcome]), [
    [commits[4], "pass"],
    [commits[6], "fail"],
    [commits[5], "fail"],
  ])
  const run = work(report.probes[0]!.id).plan.isolation!.run
  for (const [i, q] of report.probes.entries()) {
    const w = work(q.id)
    assert.equal(q.view, "#projects/" + q.id)
    assert.equal(w.plan.source.commit, q.commit)
    assert.equal(w.plan.order.ref, q.commit)
    assert.deepEqual(w.plan.isolation, {
      id: seed.id,
      check: "balance",
      stamp: plan.stamp,
      run,
      limit: 6,
      step: i + 1,
    })
    assert.equal(w.request, undefined)
    assert.equal(w.previous, undefined)
    assert.equal(w.plan.order.criteria, undefined)
    assert.deepEqual(w.results[0]!.attempts.map((a) => a.outcome), [q.outcome, q.outcome])
  }
  assert.throws(() => retry(report.failing.id), /isolate/)
  await assert.rejects(isolate(report.failing.id), InputError)
  assert.deepEqual(latestIsolation(seed.id), report)
  const limited = await isolate(seed.id, { limit: 1 })
  assert.equal(limited.status, "limited")
  assert.equal(limited.remaining, 4)
  assert.equal(limited.passing.commit, commits[4])
  assert.equal(limited.failing.id, seed.id)
  assert.deepEqual(latestIsolation(seed.id, "balance"), limited)
  assert.equal(latestIsolation(seed.id, "second"), undefined)
  assert.equal(readFileSync(join(dir, "version"), "utf8"), "private draft")
  assert.equal(git(dir, "rev-parse", "HEAD"), commits[4])
  assert.equal(recent(id).filter((w) => w.isolation === seed.id).length, 4)
  assert.deepEqual(board(), before)
  deleteWork(report.failing.id)
  assert.ok(!projectHistory(id, true).some((w) => w.id === report.failing.id))
  assert.deepEqual(board(), before)
})

test("a renamed suite, new failures with identical display names and skips stop the search", linux, async () => {
  const { base, compare, commit } = fixture("uncertain")
  let pass = base
  const cases = [
    ["rename", /suite changed/],
    ["other", /identities differ/],
    ["skip", /skipped/],
  ] as const
  for (const [state, reason] of cases) {
    const middle = commit(state)
    const fail = commit("bad")
    const seed = await compare(pass)
    const result = await isolate(seed.id)
    assert.equal(result.status, "inconclusive")
    assert.match(result.reason, reason)
    assert.equal(result.probes.length, 1)
    assert.equal(result.probes[0]!.commit, middle)
    assert.equal(result.probes[0]!.outcome, "inconclusive")
    assert.equal(result.passing.commit, pass)
    assert.equal(result.failing.commit, fail)
    assert.deepEqual(latestIsolation(seed.id), result)
    if (state === "other") {
      const observed = work(result.probes[0]!.id).results[0]!.attempts[0]!.tests!
      assert.deepEqual(observed.failures, result.failures)
      assert.notEqual(observed.failuresHash, seed.results[0]!.attempts[0]!.tests!.failuresHash)
    }
    pass = commit("ok")
  }
})

test("require one verified regression, its original profile and an idle project", linux, async () => {
  const id = "admit"
  const { base, commit, compare } = fixture(id)
  const failing = commit("bad")
  const seed = await compare(base, { checks: ["balance", "second"] })
  await assert.rejects(isolate(seed.id), /Choose one regression/)
  await assert.rejects(isolate(seed.id, { check: "obsolete" }), /reproduced failure/)
  const choice = { check: "balance" }
  const adjacent = await isolate(seed.id, choice)
  assert.equal(adjacent.status, "isolated")
  assert.equal(adjacent.needed, 0)
  assert.equal(adjacent.probes.length, 0)
  assert.equal(adjacent.passing.commit, base)
  assert.equal(adjacent.passing.kind, "reference")
  assert.equal(adjacent.failing.commit, failing)
  assert.equal(adjacent.failing.kind, "candidate")
  const unconfirmed = await compare(base, { confirm: false })
  assert.equal(unconfirmed.results[0]!.comparison, "regression")
  await assert.rejects(isolate(unconfirmed.id), InputError)
  const ordinary = await submit({ project: id }, undefined, true)
  await assert.rejects(isolate(ordinary.id), InputError)
  const blocked = enqueue(planWork({ project: id }))
  await assert.rejects(isolate(seed.id, choice), /pending/)
  await assert.rejects(isolate(blocked.id), InputError)
  stopWork(blocked.id)
  const original = project(id)
  installProject({ ...original, profile: { ...original.profile, name: "Changed setup" } }, true)
  await assert.rejects(isolate(seed.id, choice), /setup changed/)
  installProject(original, true)
  writeFileSync(join(evidenceDir(seed.id), "balance", "reference", "0"), "damaged")
  await assert.rejects(isolate(seed.id, choice), /intact/)
  assert.equal(recent(id).filter((w) => w.isolation).length, 0)
})

async function gate(id: string, attempt: "candidate" | "confirmation") {
  const dir = join(scratch(id), "balance-" + attempt)
  const deadline = Date.now() + 10000
  while (!existsSync(join(dir, "ready.txt"))) {
    if (Date.now() > deadline || work(id).ended) assert.fail("Gate did not start · " + attempt)
    await delay(25)
  }
  return (state: string) => writeFileSync(join(dir, "answer.txt"), state)
}

test("cancellation and a contradictory repeat both leave the range unchanged", linux, async () => {
  const { commit, compare } = fixture("gate")
  commit("gate")
  commit("bad")
  const seed = await compare()
  const current = () => pending().find((w) => w.isolation === seed.id)!.id
  const cancelled = isolate(seed.id)
  stopWork(current())
  const stopped = await cancelled
  assert.equal(stopped.status, "cancelled")
  assert.equal(stopped.remaining, 2)
  assert.deepEqual(latestIsolation(seed.id), stopped)

  const result = isolate(seed.id)
  const id = current()
  assert.equal(latestIsolation(seed.id), undefined)
  const first = await gate(id, "candidate")
  first("ok")
  const second = await gate(id, "confirmation")
  second("bad")
  const observed = await result
  assert.equal(observed.status, "inconclusive")
  assert.equal(observed.remaining, 2)
  assert.match(observed.reason, /did not agree/)
  assert.deepEqual(work(id).results[0]!.attempts.map((a) => a.outcome), ["pass", "fail"])
  assert.deepEqual(latestIsolation(seed.id), observed)
})

test("a web disconnect cancels only its own probe and leaves no handlers", linux, async () => {
  const { commit, compare } = fixture("web-stop")
  commit("ok")
  commit("gate")
  commit("bad")
  commit("bad")
  const seed = await compare()
  const before = [process.listenerCount("SIGINT"), process.listenerCount("SIGTERM")]
  const skipped = await isolate(seed.id, {}, { signal: AbortSignal.abort(), stopOnSignal: false })
  assert.equal(skipped.status, "cancelled")
  assert.deepEqual(skipped.probes, [])
  assert.equal(recent("web-stop").length, 1)

  fixture("unrelated")
  const controller = new AbortController()
  const running = isolate(seed.id, {}, { signal: controller.signal, stopOnSignal: false })
  const id = pending().find((w) => w.isolation === seed.id)!.id
  const first = await gate(id, "candidate")
  first("ok")
  await gate(id, "confirmation")
  assert.deepEqual([process.listenerCount("SIGINT"), process.listenerCount("SIGTERM")], before)
  const unrelated = enqueue(planWork({ project: "unrelated" }))
  controller.abort("do not include in results")
  const stopped = await running
  assert.equal(stopped.status, "cancelled")
  assert.equal(stopped.probes.length, 1)
  assert.equal(stopped.remaining, 4)
  assert.equal(work(id).verdict, "cancelled")
  assert.equal((await wait(unrelated.id)).verdict, "pass")
  assert.equal(getEventListeners(controller.signal, "abort").length, 0)
  assert.doesNotMatch(JSON.stringify(stopped), /do not include/)
  assert.deepEqual(latestIsolation(seed.id), stopped)
})

test("discard a midpoint if the original evidence disappears while it runs", linux, async () => {
  const { commit, compare } = fixture("removed")
  commit("ok")
  commit("bad")
  const seed = await compare()
  const running = isolate(seed.id)
  writeFileSync(join(evidenceDir(seed.id), "balance", "candidate", "0"), "damaged")
  const observed = await running
  assert.equal(observed.status, "inconclusive")
  assert.equal(observed.remaining, 2)
  assert.match(observed.reason, /supporting evidence changed/)
  assert.equal(latestIsolation(seed.id), undefined)
})

// Three independent searches each run several isolated processes.
const repeatedSearch = { ...linux, timeout: 60_000 }
test("reconstruct one intact search even when two have identical stamps", repeatedSearch, async () => {
  const { commit, compare } = fixture("repeat")
  commit("ok")
  commit("bad")
  commit("bad")
  commit("bad")
  const seed = await compare(undefined, { checks: ["balance", "second"] })
  const first = await isolate(seed.id, { check: "balance" })
  const other = await isolate(seed.id, { check: "second" })
  const again = await isolate(seed.id, { check: "balance", expect: first.stamp })
  const count = recent("repeat").length
  assert.equal(again.stamp, first.stamp)
  assert.notEqual(again.passing.id, first.passing.id)
  assert.deepEqual(latestIsolation(seed.id), again)
  assert.deepEqual(latestIsolation(seed.id, "second"), other)
  const original = project("repeat")
  installProject({ ...original, profile: { ...original.profile, name: "Changed setup" } }, true)
  assert.equal(latestIsolation(seed.id), undefined)
  installProject(original, true)
  assert.deepEqual(latestIsolation(seed.id), again)
  assert.equal(recent("repeat").length, count)
  deleteWork(again.probes[0]!.id)
  assert.equal(latestIsolation(seed.id, "balance"), undefined)
  assert.deepEqual(latestIsolation(seed.id, "second"), other)
  writeFileSync(join(evidenceDir(other.failing.id), "second", "candidate", "0"), "damaged")
  assert.equal(latestIsolation(seed.id, "second"), undefined)
  assert.equal(recent("repeat").length, count - 1)
})
