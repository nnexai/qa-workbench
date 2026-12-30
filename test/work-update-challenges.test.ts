import "./support.ts"
import { git, linux } from "./work-fixture.ts"
import { cli, register } from "./verify-fixture.ts"
import assert from "node:assert/strict"
import { readFileSync, rmSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { test } from "node:test"
import { execute } from "../src/verify/jobs.ts"
import { finishRecord, startRecord, updateRecord } from "../src/verify/records.ts"
import { verify } from "../src/verify/run.ts"
import { evidenceDir } from "../src/work/artifacts.ts"
import { submit } from "../src/work/dispatch.ts"
import { installProject, project } from "../src/work/projects.ts"
import { deleteWork } from "../src/work/store.ts"
import { sweep } from "../src/work/sweep.ts"
import type { Control } from "../src/work/types.ts"

const opts = { ...linux, timeout: 60000 }
const deny: Control = {
  id: "deny",
  title: "Deny save",
  check: "persist",
  path: "input",
  before: "yes",
  after: "no",
  failure: "The reviewer <can> save",
}
const space = { ...deny, id: "space", title: "Insert a leading space", after: " yes" }

function fixture(id: string, controls?: Control[]) {
  const repo = register(id)
  const p = project(id)
  p.profile.defaults = ["persist", "file"]
  p.profile.changes = { tests: ["probe.mjs"], suites: [{ check: "persist", tests: ["probe.mjs"] }] }
  function install(controls?: Control[]) {
    p.profile.controls = controls
    installProject(p, true)
  }
  install(controls)
  async function challenge(checks?: string[], ticket = false) {
    const criteria = ticket ? [{ text: "Save the change", checks: ["persist"] }] : undefined
    const item = { project: id, checks, criteria, challenge: true }
    const { result } = await execute({ input: { format: "qa.verify/v1", projects: [item] } })
    return { ...result.items[0]!, verification: result.id }
  }
  function strengthen() {
    const file = join(repo.dir, "probe.mjs")
    writeFileSync(file, readFileSync(file, "utf8").replace(".trim()", ".trimEnd()"))
    return repo.commit("yes")
  }
  const update = (plan = true, mode = "updates") => sweep({ projects: [id], mode, plan }, false)
  const defaults = () => submit({ project: id }, undefined, true)
  return { ...repo, p, install, challenge, strengthen, update, defaults }
}

test("a narrow miss survives ordinary defaults and removal without becoming a project baseline", opts, async () => {
  const f = fixture("partial", [space])
  const missed = await f.challenge(["persist"])
  assert.equal(missed.challenge?.faults[0]?.state, "missed")
  const ordinary = await f.defaults()
  assert.equal(ordinary.verdict, "pass")
  const blocked = await f.update(false)
  assert.equal(blocked.status?.[0]?.verdict, "pass")
  assert.match(blocked.blocked[0]!.reason, /missed a deliberate fault/)
  assert.equal(blocked.items.length, 0)
  assert.equal((await f.update(true, "requests")).blocked.length, 0)
  deleteWork(missed.work!)
  assert.match((await f.update()).blocked[0]!.reason, /removed/)
  f.install([{ ...space, after: "no" }])
  assert.equal((await f.challenge(["persist"])).challenge?.faults[0]?.state, "caught")
  assert.equal((await f.update()).skipped[0]?.work, ordinary.id)
})

test("recovery needs the missed control on the exact check, with intact proof", opts, async () => {
  const f = fixture("two-faults", [deny, space])
  const failed = await f.challenge()
  assert.deepEqual(failed.challenge?.faults.map((t) => t.state), ["caught", "missed"])
  f.install([deny])
  await f.challenge(["persist"])
  assert.match((await f.update()).blocked[0]!.reason, /Restore control space/)
  f.install([{ ...space, after: "never" }])
  const repaired = await f.challenge(["persist"])
  assert.equal(repaired.challenge?.faults[0]?.state, "caught")
  assert.equal((await f.update()).skipped[0]?.work, failed.work)
  rmSync(evidenceDir(repaired.challenge.faults[0]!.work!), { recursive: true })
  await f.defaults()
  assert.match((await f.update()).blocked[0]!.reason, /proof/)
})

test("lost product proof cannot clear the recorded control identity", opts, async () => {
  const f = fixture("lost-original", [space])
  await f.defaults()
  const { result } = await verify(
    { format: "qa.verify/v1", projects: [{ project: "lost-original", challenge: true }] },
    {
      progress(p, plan) {
        if (plan) startRecord(p)
        else updateRecord(p)
        const t = p.targets[0]!
        if (t.challenging?.work) rmSync(evidenceDir(t.work!), { recursive: true, force: true })
      },
    },
  )
  finishRecord(result.id, result)
  assert.equal(result.items[0]?.proof, undefined)
  assert.equal(result.items[0]?.challenge?.faults[0]?.id, "space")
  f.install([deny])
  assert.equal((await f.challenge(["persist"])).challenge?.faults[0]?.state, "caught")
  await f.defaults()
  assert.match((await f.update()).blocked[0]!.reason, /Restore control space/)
})

test("a successful challenge must lead to this Git tip and belong to this installed profile", opts, async () => {
  const f = fixture("branches", [space])
  await f.challenge()
  const fixed = f.strengthen()
  assert.equal((await f.challenge()).challenge?.faults[0]?.state, "caught")
  assert.equal((await f.update()).blocked.length, 0)
  git(f.dir, "checkout", "-q", "--detach", f.base)
  const sibling = f.commit("yes ")
  await f.defaults()
  assert.match((await f.update()).blocked[0]!.reason, /missed a deliberate fault/)
  assert.equal((await f.challenge(["persist"])).challenge?.faults[0]?.state, "missed")
  git(f.dir, "checkout", "-q", "--detach", fixed)
  assert.equal((await f.challenge(["persist"])).challenge?.faults[0]?.state, "caught")
  const blocked = (await f.update()).blocked[0]!
  assert.match(blocked.reason, new RegExp("containing " + sibling.slice(0, 10)))
  assert.doesNotMatch(blocked.reason, /qa verify/)
  f.p.profile.name = "Different installed profile"
  f.install([space])
  const fresh = await f.update()
  assert.equal(fresh.blocked.length, 0)
  assert.equal(fresh.plans[0]?.origin, "baseline")
})

test("no applicable control needs setup, while uncovered companion checks remain informational", opts, async () => {
  const f = fixture("unsupported")
  const unsupported = await f.challenge()
  assert.deepEqual(unsupported.challenge?.faults, [])
  const blocker = (await f.update()).blocked[0]!
  assert.match(blocker.reason, /Install.*persist/)
  assert.doesNotMatch(blocker.reason, /--repeat/)
  f.install([deny])
  const qualified = await f.challenge()
  assert.deepEqual(qualified.challenge?.uncovered, ["file"])
  assert.equal(qualified.challenge?.faults[0]?.state, "caught")
  assert.equal((await f.update()).blocked.length, 0)
  // Explicitly challenging just the uncovered check is a different request.
  await f.challenge(["file"])
  await f.challenge()
  const narrow = (await f.update()).blocked[0]!
  assert.match(narrow.reason, /Install a control.*file/)
  assert.doesNotMatch(narrow.reason, /--repeat/)
})

test("an unsupported ticket needs setup before it can be challenged", opts, async () => {
  const f = fixture("no-ticket-control")
  const ticket = await f.challenge(["persist"], true)
  for (const mode of ["updates", "requests"]) {
    const result = await f.update(true, mode)
    const blocked = result.blocked.find((b) => b.previous === ticket.work)!
    assert.match(blocked.reason, /Install a control.*persist/)
    assert.doesNotMatch(blocked.reason, /--repeat/)
  }
})

test("the product can be remeasured after a failure prevented running the control", opts, async () => {
  const f = fixture("broken-first", [deny])
  f.commit("yes but broken")
  const first = await f.challenge()
  assert.equal(first.verdict, "fail")
  assert.equal(first.challenge?.faults[0]?.state, "blocked")
  assert.equal((await f.update()).held?.[0]?.verdict, "fail")
  f.commit("yes")
  const ordinary = await f.update(false)
  assert.equal(ordinary.items[0]?.verdict, "pass")
  assert.match(ordinary.blocked[0]!.reason, /qa verify broken-first --checks persist --challenge/)
  const fresh = cli(["broken-first", "--checks", "persist", "--challenge"])
  assert.equal(fresh.items[0].challenge.faults[0].state, "caught")
  const done = await f.update()
  assert.equal(done.blocked.length, 0)
  assert.equal(done.skipped[0]?.work, ordinary.items[0]?.id)
})

test("a challenged ticket has its own hold and cannot be fixed by a separate project challenge", opts, async () => {
  const f = fixture("ticket-only", [space])
  const ticket = await f.challenge(undefined, true)
  const ordinary = await f.defaults()
  const initial = await f.update()
  assert.deepEqual(initial.blocked.map((s) => s.previous), [ticket.work])
  assert.equal(initial.skipped[0]?.work, ordinary.id)
  f.strengthen()
  const passing = await f.challenge()
  assert.equal(passing.challenge?.faults[0]?.state, "caught")
  for (const mode of ["updates", "requests"]) {
    const result = await f.update(true, mode)
    assert.deepEqual(result.blocked.map((s) => s.previous), [ticket.work])
    assert.equal(result.plans.length, mode === "updates" ? 1 : 0)
  }
  assert.equal(cli(["--repeat", ticket.verification]).ready, true)
  assert.equal((await f.update(true, "requests")).blocked.length, 0)
})
