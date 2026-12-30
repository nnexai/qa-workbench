import { temp } from "./support.ts"
import { linux, git, gitOnly } from "./work-fixture.ts"
import { register, cli, setup, update } from "./verify-fixture.ts"
import assert from "node:assert/strict"
import { test } from "node:test"
import { execFileSync } from "node:child_process"
import { join } from "node:path"
import { readFileSync, rmSync, writeFileSync } from "node:fs"
import { unzipSync } from "fflate"
import { root } from "../src/local.ts"
import { makeBundle, verifyPackage } from "../src/verify/bundle.ts"
import { execute, open, prepareJob } from "../src/verify/jobs.ts"
import { finishRecord, forget, startRecord, updateRecord } from "../src/verify/records.ts"
import { checkedResult } from "../src/verify/result.ts"
import { verify } from "../src/verify/run.ts"
import { evidenceDir } from "../src/work/artifacts.ts"
import { draft } from "../src/work/intake.ts"
import { installProject, project } from "../src/work/projects.ts"
import { openRequests } from "../src/work/requests.ts"
import { deleteWork, recent, work } from "../src/work/store.ts"
import { sweep } from "../src/work/sweep.ts"
import type { Control } from "../src/work/types.ts"

const wrong: Control = {
  id: "deny",
  check: "persist",
  title: "Deny the save",
  path: "input",
  before: "yes",
  after: "no",
  failure: "The reviewer <can> save",
}
const noEffect: Control = { ...wrong, id: "space", title: "Extra space", after: " yes" }
const opts = { ...linux, timeout: 60000 }
function setupFaults(id: string, controls: Control[] = [wrong], wait = 0) {
  const fixture = register(id, "yes", wait)
  function replace(controls: Control[]) {
    const p = project(id)
    p.profile.controls = controls
    installProject(p, true)
  }
  replace(controls)
  return {
    ...fixture,
    replace,
    input: { format: "qa.verify/v1", projects: [{ project: id, challenge: true }] },
  }
}
test(
  "a fresh fault trial is linked to its clean check and all supporting proof is audited on reopen",
  opts,
  async () => {
    const id = "challenged"
    const { dir } = setupFaults(id)
    const original = git(dir, "status", "--porcelain")
    const out = join(temp, "challenge.zip")
    const args = [id, "--challenge", "--checks", "persist,file"]
    const plan = cli([...args, "--plan"])
    const spec = plan.subjects[0].challenge
    assert.deepEqual(spec.uncovered, ["file"])
    assert.equal(spec.faults[0].id, wrong.id)
    assert.equal(spec.faults[0].patch.length, 64)
    assert.equal(recent(id).length, 0)
    const pending = cli([...args, "--expect", plan.stamp, "--background"])
    const report = cli(["--result", pending.id, "--wait", "--out", out, "--include", "evidence"])
    const item = report.items[0]
    assert.equal(report.ready, true)
    assert.equal(item.rows.length, 2)
    const fault = item.challenge.faults[0]
    assert.equal(fault.state, "caught")
    assert.equal(fault.patch, spec.faults[0].patch)
    assert.equal(work(fault.work).verdict, "fail")
    assert.equal(work(item.work).verdict, "pass")
    assert.equal(git(dir, "status", "--porcelain"), original)
    const bytes = readFileSync(out)
    const audit = verifyPackage(bytes)
    assert.equal(audit.intact, true, JSON.stringify(audit))
    assert.equal(audit.ready, true)
    const files = unzipSync(bytes)
    for (const name of ["index.html", "brief.md"]) {
      const text = Buffer.from(files[name]!).toString()
      assert.match(text, /1 of 1 deliberate fault caught twice/)
      assert.match(text, /controls\/01\/01\/index.html/)
      assert.match(text, /Checks without a deliberate fault · file/)
    }
    for (const change of [
      (copy: any) => (copy.bundle.attempts[1].tests.expected = "pass"),
      (copy: any) => (copy.bundle.attempts[0].tests.failed = 2),
      (copy: any) => (copy.bundle.attempts[2].tests.namesHash = "a".repeat(64)),
      (copy: any) => (copy.calibration.fingerprint = "e".repeat(64)),
      (copy: any) => (copy.verdict = "pass"),
    ]) {
      const altered = update(bytes, fault.proof.folder + "receipt.json", change)
      assert.equal(verifyPackage(altered).intact, false)
    }
    const only = work(fault.work)
    assert.equal(only.patchIntact, true)
    for (const change of [
      (copy: any) => (copy.items[0].challenge.faults[0].state = "missed"),
      (copy: any) => (copy.items[0].challenge.faults[0].proof.folder = "controls/02/01/"),
      (copy: any) => (copy.items[0].challenge.faults[0].work = item.work),
      (copy: any) => copy.items[0].challenge.faults.splice(0),
    ]) {
      assert.equal(verifyPackage(update(bytes, "verification.json", change)).intact, false)
    }
    const again = await execute({ repeat: report.id })
    assert.equal(again.result.ready, true)
    assert.notEqual(again.result.items[0]!.challenge!.faults[0]!.work, fault.work)
    rmSync(evidenceDir(fault.work), { recursive: true })
    const reopened = (await open(report.id)).verified!
    assert.equal(reopened.result.verdict, "inconclusive")
    assert.equal(reopened.result.items[0]!.rows[0]!.status, "pass")
    assert.equal(reopened.result.items[0]!.challenge!.faults[0]!.state, "inconclusive")
    assert.equal(verifyPackage(makeBundle(reopened)).intact, true)
    assert.equal((await open(again.result.id)).verified?.result.ready, true)
    rmSync(evidenceDir(again.result.items[0]!.work!), { recursive: true })
    const missing = (await open(again.result.id)).verified!
    assert.equal(missing.result.ready, false)
    assert.equal(missing.result.items[0]!.challenge!.faults[0]!.proof, undefined)
    assert.equal(verifyPackage(makeBundle(missing)).ready, false)
  },
)

test(
  "a passing test that misses a controlled defect is reported separately and holds the result",
  opts,
  async () => {
    const { input, replace } = setupFaults("missed", [wrong, noEffect])
    const { result, proofs } = await execute({ input })
    assert.equal(result.verdict, "review")
    assert.deepEqual(
      result.items[0]?.challenge?.faults.map((f) => f.state),
      ["caught", "missed"],
    )
    assert.equal(result.items[0]?.rows[0]?.status, "pass")
    assert.equal(proofs.length, 3)
    const audit = verifyPackage(makeBundle({ result, proofs }))
    assert.equal(audit.intact, true, JSON.stringify(audit))
    assert.equal(audit.ready, false)
    const copy = structuredClone(result)
    copy.items[0]!.challenge!.faults[1]!.state = "caught"
    assert.equal(verifyPackage(makeBundle({ result: copy, proofs })).intact, false)
    replace([wrong])
    const changed = await prepareJob({ repeat: result.id })
    assert.match((changed.subjects[0] as { blocked: string }).blocked, /deliberate faults changed/)
    assert.match(cli(["--repeat", result.id, "--add-controls", "--plan"], 2).error, /no matching controls/)
  },
)

test(
  "add the first matching control to an empty challenge without losing the ticket or its scope",
  opts,
  async () => {
    const id = "first-control"
    const { dir } = register(id)
    const checks = ["persist", "file"]
    const criteria = [{ text: "Save the change", checks: ["persist"] }]
    const input = { format: "qa.verify/v1", projects: [{ project: id, checks, criteria, challenge: true }] }
    const first = (await execute({ input })).result
    assert.equal(first.verdict, "review")
    assert.equal(openRequests(id).length, 1)
    const repeat = ["--repeat", first.id]
    const add = [...repeat, "--add-controls"]
    assert.match(cli([...add, "--plan"], 2).error, /original check/)
    assert.match(cli([id, "--add-controls", "--plan"], 2).error, /Unexpected/)
    const profile = join(temp, "first-control.profile.json")
    const faults = join(temp, "first-control.faults.json")
    writeFileSync(profile, JSON.stringify(project(id).profile))
    const install = (op: "add" | "inspect", controls: Control[]) => {
      writeFileSync(faults, JSON.stringify(controls))
      const command = [
        join(root, "src/cli.ts"),
        "project",
        op,
        dir,
        "--id",
        id,
        "--file",
        profile,
        "--controls",
        faults,
        "--json",
      ]
      if (op === "add") command.push("--replace")
      return JSON.parse(execFileSync(process.execPath, command, { encoding: "utf8", timeout: 10000 }))
    }
    assert.equal(install("inspect", [noEffect]).registered, false)
    assert.equal(project(id).profile.controls, undefined)
    assert.equal(install("add", [noEffect]).registered, true)
    assert.match(cli([...repeat, "--plan"], 2).subjects[0].blocked, /deliberate faults changed/)
    const stale = cli([...add, "--plan"])
    assert.equal(stale.subjects[0].challenge.faults[0].id, noEffect.id)
    install("add", [wrong])
    assert.match(cli([...add, "--expect", stale.stamp], 2).error, /changed/)
    assert.equal(recent(id).length, 1)
    const reviewed = cli([...add, "--plan"])
    assert.equal(reviewed.subjects[0].challenge.faults[0].id, wrong.id)
    assert.deepEqual(reviewed.subjects[0].challenge.uncovered, ["file"])
    const queued = cli([...add, "--expect", reviewed.stamp, "--background"])
    const out = join(temp, "first-control.zip")
    const result = cli(["--result", queued.id, "--wait", "--out", out])
    assert.equal(result.ready, true)
    const next = work(result.items[0].work)
    assert.equal(next.request, work(first.items[0]!.work!).request)
    assert.deepEqual(
      next.plan.checks.map((c) => c.id),
      checks,
    )
    assert.deepEqual(next.plan.order.criteria, criteria)
    assert.equal(result.items[0].challenge.faults[0].state, "caught")
    assert.equal(verifyPackage(readFileSync(out)).ready, true)
    assert.deepEqual(openRequests(id), [])
    assert.equal((await open(first.id)).verified!.result.verdict, "review")
    assert.match(cli([...add, "--plan"], 2).error, /latest intact verification/)
  },
)

test(
  "a stale substitution, no applicable controls or an unavailable clean result cannot certify a challenge",
  opts,
  async () => {
    const id = "unsupported"
    const { input, replace, commit } = setupFaults(id)
    const none = cli([id, "--challenge", "--checks", "file"], 3)
    assert.deepEqual(none.items[0].challenge.uncovered, ["file"])
    assert.match(cli(["--repeat", none.id, "--add-controls", "--plan"], 2).error, /original check/)
    const plan = await prepareJob({ input })
    replace([{ ...wrong, before: "absent" }])
    await assert.rejects(execute({ input, expect: plan.stamp }), /changed/)
    assert.equal(recent(id).length, 1)
    const stale = cli([id, "--challenge", "--plan"], 2)
    assert.match(stale.subjects[0].challenge.faults[0].blocked, /missing/)
    const blocked = (await execute({ input })).result
    assert.equal(blocked.verdict, "inconclusive")
    assert.equal(blocked.items[0]!.challenge!.faults[0]!.state, "blocked")
    commit("no")
    replace([{ ...wrong, before: "no", after: "worse" }])
    const failed = await execute({ input })
    assert.equal(failed.result.verdict, "fail")
    assert.equal(failed.result.items[0]!.challenge!.faults[0]!.state, "blocked")
    assert.equal(failed.proofs.length, 1)
    const forged = structuredClone(failed.result)
    forged.items[0]!.challenge!.faults[0]!.state = "caught"
    assert.throws(() => checkedResult(forged))
  },
)

test("a missed challenge holds only affected assignments until verified recovery", opts, async () => {
  const project = "weak"
  const { dir } = setupFaults(project, [noEffect])
  const brief = "# Save\n- Content is kept exactly\n- The file remains on disk"
  const criteria = [
    { text: "Content is kept exactly", checks: ["persist"] },
    { text: "The file remains on disk", checks: ["file"] },
  ]
  const input = { format: "qa.verify/v1", projects: [{ project, brief, criteria, challenge: true }] }
  const mappings = () => draft({ project, brief }).mappings
  const held = await execute({ input })
  const item = held.result.items[0]!
  assert.equal(held.result.verdict, "review")
  assert.equal(work(item.work!).verdict, "pass")
  assert.equal(verifyPackage(makeBundle(held)).intact, true)
  const review = openRequests(project)[0]!
  assert.equal(review.action, "review")
  assert.equal(review.verdict, "review")
  assert.equal(review.passed, 1)
  assert.equal(review.open[0]!.text, criteria[0]!.text)
  assert.equal(review.challenge?.repeat, "qa verify --repeat " + held.result.id)
  assert.match(review.reason, /missed a deliberate fault/)
  const again = mappings()
  assert.deepEqual(
    again.map((m) => m.basis),
    ["unmapped", "previous"],
  )
  assert.equal(again[0]!.checks, undefined)
  assert.equal(again[0]!.challenge?.verification, held.result.id)
  assert.equal(draft({ project, brief: "A reviewer can save" }).mappings[0]!.basis, "unmapped")
  assert.equal(draft({ project, brief: "[persist] This check was requested" }).mappings[0]!.basis, "explicit")
  const pending = await sweep({ mode: "requests", projects: [project], plan: true }, false)
  assert.match(pending.blocked[0]!.reason, /qa verify --repeat/)
  const next = cli([project, "--requirement", "-"], 2, dir, brief)
  assert.equal(next.ready, false)
  assert.deepEqual(
    next.items[0].criteria.map((c: { outcome: string }) => c.outcome),
    ["inconclusive", "pass"],
  )

  // Strengthen the existing test in the target checkout. The fault now
  // fails the intended case twice. A linked repeat can settle the request.
  const path = join(dir, "probe.mjs")
  writeFileSync(path, readFileSync(path, "utf8").replace(".trim()", ".trimEnd()"))
  git(dir, "add", ".")
  git(dir, "commit", "-qm", "Recognize leading whitespace")
  const fixed = await execute({ repeat: held.result.id })
  assert.equal(fixed.result.ready, true)
  assert.equal(
    openRequests(project).some((r) => r.request === item.work),
    false,
  )
  assert.deepEqual(
    mappings().map((m) => m.basis),
    ["previous", "previous"],
  )
  const fault = fixed.result.items[0]!.challenge!.faults[0]!
  rmSync(evidenceDir(fault.work!), { recursive: true })
  assert.equal(openRequests(project).find((r) => r.request === item.work)?.action, "review")
  assert.equal(mappings()[0]!.basis, "unmapped")
  forget(fixed.result.id)
  assert.equal(mappings()[0]!.challenge?.view, undefined)
  assert.equal(mappings()[0]!.basis, "unmapped")
  assert.equal(mappings()[1]!.basis, "previous")
})

test(
  "a clean measurement cannot teach a ticket during a pending or interrupted challenge",
  opts,
  async () => {
    const project = "still-testing"
    const { input } = setupFaults(project)
    const brief = "Every edit survives a restart"
    const request = {
      ...input,
      projects: [{ project, brief, criteria: [{ text: brief, checks: ["persist"] }], challenge: true }],
    }
    let observed = false
    const measurement = await verify(request, {
      progress(p, preview) {
        if (preview) startRecord(p)
        else updateRecord(p)
        if (p.targets[0]?.challenging && !observed) {
          observed = true
          assert.equal(work(p.targets[0].work!).verdict, "pass")
          const row = openRequests(project)[0]!
          assert.equal(row.action, "wait")
          assert.equal(row.challenge?.pending, true)
          assert.equal(draft({ project, brief }).mappings[0]!.basis, "unmapped")
        }
      },
    })
    assert.equal(observed, true)
    assert.equal(measurement.result.ready, true)
    finishRecord(measurement.result.id, undefined, "Interrupted before final publication")
    assert.equal(openRequests(project)[0]?.action, "review")
    assert.equal(draft({ project, brief }).mappings[0]!.basis, "unmapped")
  },
)

test(
  "an older branch or removing a challenged measurement cannot endorse an earlier mapping",
  opts,
  async () => {
    const project = "older"
    const { dir } = setupFaults(project, [noEffect])
    const brief = "The saved content preserves whitespace"
    const criteria = [{ text: brief, checks: ["persist"] }]
    const request = (options = {}) => ({ format: "qa.verify/v1", projects: [{ project, ...options }] })
    const path = join(dir, "probe.mjs")
    const weak = readFileSync(path, "utf8")
    writeFileSync(path, weak.replace(".trim()", ".trimEnd()"))
    git(dir, "add", ".")
    git(dir, "commit", "-qm", "Recognize leading whitespace")
    const base = git(dir, "rev-parse", "HEAD")
    const basis = () => draft({ project, brief }).mappings[0]!.basis
    await execute({ input: request({ brief, criteria }) })
    assert.equal(basis(), "previous")
    writeFileSync(path, weak)
    git(dir, "add", ".")
    git(dir, "commit", "-qm", "Ignore all whitespace")
    const missed = await execute({ input: request({ challenge: true }) })
    assert.equal(missed.result.verdict, "review")
    assert.equal(basis(), "unmapped")
    const earlier = await execute({ input: request({ challenge: true, ref: base }) })
    assert.equal(earlier.result.ready, true)
    assert.equal(basis(), "unmapped")
    deleteWork(missed.result.items[0]!.work!)
    assert.equal(basis(), "unmapped")
  },
)

test("explicit challenge rejects patches and collection-only targets", gitOnly, () => {
  const id = "no-patch-test"
  setupFaults(id)
  setup("saved-only")
  assert.match(cli([id, "--tracked", "--challenge", "--plan"], 2).error, /committed/)
  assert.match(cli(["--collection", "saved-only", "--challenge", "--plan"], 2).error, /project/)
})

test(
  "cancellation during the first fault cancels later controls without overwriting the clean observation",
  opts,
  async () => {
    const id = "challenge-stop"
    const { input } = setupFaults(id, [wrong, noEffect], 300)
    const controller = new AbortController()
    const measured = await verify(input, {
      signal: controller.signal,
      progress: (p) => {
        if (p.targets[0]?.challenging?.work) controller.abort()
      },
    })
    assert.equal(measured.result.verdict, "cancelled")
    const target = measured.result.items[0]!
    assert.equal(target.rows[0]!.status, "pass")
    assert.deepEqual(
      target.challenge?.faults.map((f) => f.state),
      ["cancelled", "cancelled"],
    )
    assert.equal(recent(id).length, 2)
    assert.equal(work(target.challenge!.faults[0]!.work!).verdict, "cancelled")
    assert.equal(verifyPackage(makeBundle(measured)).intact, true)
  },
)
