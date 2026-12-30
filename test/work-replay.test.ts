import "./support.ts"
import { directory, git, linux } from "./work-fixture.ts"
import { update } from "./verify-fixture.ts"
import assert from "node:assert/strict"
import { randomUUID } from "node:crypto"
import { unlinkSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { test } from "node:test"
import { unzipSync } from "fflate"
import { makeBundle, verifyPackage } from "../src/verify/bundle.ts"
import { execute } from "../src/verify/jobs.ts"
import { auditEvidence, evidence, evidenceDir } from "../src/work/artifacts.ts"
import { prepareControl } from "../src/work/calibrate.ts"
import { controlResult } from "../src/work/control-result.ts"
import { retry, submit, submitTrial, wait } from "../src/work/dispatch.ts"
import { exportBundle, verifyBundle } from "../src/work/export.ts"
import { inspectProject, installProject, project } from "../src/work/projects.ts"
import { replayJSON, replayLimit, sameReplay } from "../src/work/replay.ts"
import { deleteWork, enqueue, work } from "../src/work/store.ts"
import { selection } from "../src/work/summary.ts"
import { orderSchema, profileSchema } from "../src/work/types.ts"

const name = "inputs/worlds.json"
const script = `
import test from "node:test"
import assert from "node:assert/strict"
import { randomUUID } from "node:crypto"
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs"
const { QA_REPLAY_INPUT: input, QA_ARTIFACTS: dest, SLOT: slot } = process.env
test("journey", () => {
  let payload
  if (input) {
    assert.equal(input, "/bench/replay.json")
    payload = readFileSync(input, "utf8")
    assert.equal(JSON.parse(payload).slot, slot)
    assert.throws(() => writeFileSync(input, payload), e => ["EROFS","EPERM","EACCES"].includes(e.code))
    for (const dir of [dest, "/bench"]) assert(!existsSync(dir + "/other.txt"))
  } else {
    assert(!existsSync("/bench/replay.json"))
    payload = JSON.stringify({slot, seed: randomUUID()})
    writeFileSync(dest + "/other.txt", "never replay this")
  }
  mkdirSync(dest + "/inputs")
  if (slot === "changed" && input) payload += " "
  if (slot === "oversized") payload += " ".repeat(65536)
  if (slot === "ambiguous") payload = '{"seed":1,"seed":2}'
  if (slot !== "missing") writeFileSync(dest + "/inputs/worlds.json", payload)
  assert.equal(readFileSync("state","utf8").trim(), "ok")
})
`
const check = (id: string) => ({
  id,
  title: id,
  command: ["node", "--test", "--test-reporter=tap", "test.mjs"],
  env: { SLOT: id },
  artifacts: [name],
  replayArtifact: name,
  report: "tap",
  minimum: 1,
})
function fixture(id: string, ids = ["one"]) {
  const dir = directory()
  git(dir, "init", "-q")
  writeFileSync(join(dir, "test.mjs"), script)
  function commit(status: string) {
    writeFileSync(join(dir, "state"), status + "\n")
    git(dir, "add", ".")
    git(dir, "commit", "-qm", status)
    return git(dir, "rev-parse", "HEAD")
  }
  const base = commit("ok")
  const profile = { format: "qa.project/v1", name: id, checks: ids.map(check) }
  installProject(inspectProject(dir, { id, profile }).project)
  return { dir, base, commit }
}

test("only installed checks can choose a bounded JSON proof to replay", () => {
  const original = check("one")
  const accept = (override: object) =>
    profileSchema.safeParse({ format: "qa.project/v1", name: "test", checks: [{ ...original, ...override }] })
      .success
  assert.ok(accept({}))
  for (const invalid of ["../hidden.json", "/file.json", "state.txt", "report.log", "nested//file.json"])
    assert.ok(!accept({ replayArtifact: invalid, artifacts: [invalid] }))
  assert.ok(!accept({ artifacts: ["other.json"] }))
  assert.ok(!accept({ env: { QA_REPLAY_INPUT: "/other.json" } }))
  assert.ok(!orderSchema.safeParse({ project: "demo", replayArtifact: name }).success)
  assert.ok(replayJSON(Buffer.from("{}".padEnd(replayLimit))))
  assert.ok(!replayJSON(Buffer.from("{}".padEnd(replayLimit + 1))))
  assert.ok(!replayJSON(Buffer.from([34, 255, 34])))
  assert.ok(!replayJSON(Buffer.from('{"id":1,"id":2}')))
})

// Keep the nested receipt internally consistent, including its ZIP hashes.
// Only its disagreement with the clean run should invalidate the handoff.
function substituted(zip: Buffer, folder: string) {
  return update(zip, folder + "receipt.json", (r) => {
    for (const a of r.bundle.attempts) a.replay.sha256 = "0".repeat(64)
  })
}

test(
  "checks sharing an artifact name stay separate through confirmation, reference and isolation",
  linux,
  async () => {
    const id = "separate"
    const { base, commit } = fixture(id, ["one", "two"])
    commit("bad")
    commit("broken")
    const report = await execute({
      input: { format: "qa.verify/v1", projects: [{ project: id, against: base, investigate: true }] },
    })
    const subject = report.result.items[0]!
    const w = work(subject.work!)
    assert.equal(w.verdict, "fail")
    for (const r of w.results) {
      assert.equal(r.confirmation, "reproduced")
      assert.equal(r.comparison, "regression")
      const [first, repeat, reference] = r.attempts
      assert.deepEqual(first!.replay, { name, sha256: first!.artifacts.find((f) => f.name === name)!.sha256 })
      assert.ok(sameReplay(first, repeat, w.id))
      assert.ok(sameReplay(first, reference, w.id))
      assert.ok(!sameReplay(first, repeat, randomUUID()))
      assert.equal(JSON.parse(evidence(w.id, repeat!, 0).toString()).replayInput.from, w.id)
    }
    assert.notEqual(w.results[0]!.attempts[0]!.replay!.sha256, w.results[1]!.attempts[0]!.replay!.sha256)
    assert.ok(auditEvidence(w).intact)
    const search = subject.investigation
    assert.ok(search && "probes" in search)
    assert.equal(search.status, "isolated")
    const probe = work(search.probes[0]!.id)
    const [first, next] = probe.results[0]!.attempts
    assert.ok(sameReplay(w.results[0]!.attempts[0], first, w.id))
    assert.ok(sameReplay(first, next, probe.id))
    const zip = makeBundle(report)
    assert.ok(verifyPackage(zip).intact)
    assert.ok(!verifyPackage(substituted(zip, search.probes[0]!.proof.folder)).intact)
  },
)

test(
  "a linked fix replays the original assignment and can be verified after source deletion",
  linux,
  async () => {
    const id = "patch"
    const { dir, commit } = fixture(id, ["one", "two"])
    const p = project(id)
    p.profile.changes = { tests: ["test.mjs"], suites: [{ check: "two", when: ["state"] }] }
    installProject(p, true)
    commit("bad")
    const base = await submit(
      { project: id, checks: ["one"], criteria: [{ text: "journey", checks: ["one"] }] },
      undefined,
      true,
    )
    writeFileSync(join(dir, "state"), "ok\n")
    const fixed = await submitTrial(base.id, "tracked")
    assert.equal(fixed.verdict, "pass")
    assert.equal(fixed.results[0]!.comparison, "improved")
    const original = base.results[0]!.attempts[0]!
    assert.equal(fixed.plan.trial!.checks[0]!.replay, original.replay!.sha256)
    const added = fixed.results[1]!.attempts[0]!
    assert.equal(added.replay!.from, undefined)
    const again = await retry(fixed.id, undefined, undefined, true)
    assert.ok(sameReplay(added, again.results[1]!.attempts[0], fixed.id))
    assert.ok(verifyBundle(exportBundle(again, "evidence")).intact)
    for (const result of [fixed, again]) {
      const [first, ref] = result.results[0]!.attempts
      assert.ok(sameReplay(original, first, base.id))
      assert.ok(sameReplay(first, ref, result.id))
      assert.ok(auditEvidence(result).intact)
    }
    deleteWork(base.id)
    const retained = work(fixed.id)
    assert.ok(retained.trialRemoved)
    assert.ok(auditEvidence(retained).intact)
    for (const mode of ["summary", "evidence", "all"] as const) {
      const data = exportBundle(retained, mode)
      assert.ok(verifyBundle(data).intact)
      if (mode === "summary") {
        const files = unzipSync(data)
        assert.equal(
          Object.keys(files).some((file) => file.startsWith("evidence/")),
          false,
        )
        assert.ok(Buffer.from(files["brief.md"]!).includes(original.replay!.sha256))
      }
    }
    const altered = structuredClone(retained)
    altered.results[0]!.attempts[1]!.replay!.from = randomUUID()
    assert.ok(!auditEvidence(altered).intact)
    const changed = structuredClone(retained)
    changed.plan.trial!.checks[0]!.replay = "0".repeat(64)
    assert.ok(!auditEvidence(changed).intact)
  },
)

test(
  "retries keep the prior assignment, new checks choose once, missing proof never falls back",
  linux,
  async () => {
    const id = "follow"
    fixture(id, ["one", "two"])
    const base = await submit({ project: id, checks: ["one"] }, undefined, true)
    const later = await submit({ project: id }, base.id, true)
    const first = later.results[0]!.attempts[0]!
    assert.equal(later.verdict, "pass")
    assert.ok(sameReplay(base.results[0]!.attempts[0], first, base.id))
    assert.equal(later.results[1]!.attempts[0]!.replay!.from, undefined)
    const independent = await submit({ project: id }, undefined, true)
    assert.notEqual(selection(later, later.results[0]!), selection(independent, independent.results[0]!))
    deleteWork(base.id)
    const again = await retry(later.id, undefined, undefined, true)
    assert.ok(sameReplay(first, again.results[0]!.attempts[0], later.id))
    const index = first.artifacts.findIndex((a) => a.name === name)
    unlinkSync(join(evidenceDir(later.id), "one", "candidate", String(index)))
    const blocked = await retry(later.id, undefined, undefined, true)
    assert.equal(blocked.verdict, "inconclusive")
    assert.equal(blocked.results[0]!.attempts[0]!.artifacts.length, 0)
    assert.ok(auditEvidence(work(again.id)).intact)
  },
)

test("unusable or changed manifests cannot establish a comparison", linux, async () => {
  const id = "invalid"
  const { base, commit } = fixture(id, ["missing", "oversized", "ambiguous", "changed"])
  commit("ok ")
  const w = await submit({ project: id, against: base }, undefined, true)
  assert.equal(w.verdict, "inconclusive")
  for (const r of w.results) {
    assert.equal(r.outcome, "inconclusive")
    assert.equal(r.comparison, "uncertain")
    const [first, ref] = r.attempts
    if (r.id === "changed") {
      assert.equal(first!.outcome, "pass")
      assert.match(ref!.reason, /different replay inputs/)
    } else {
      assert.equal(first!.outcome, "inconclusive")
      assert.equal(ref!.artifacts.length, 0)
    }
  }
  assert.ok(auditEvidence(w).intact)
  assert.ok(verifyBundle(exportBundle(w, "evidence")).intact)
})

test("a deliberate fault must use the clean check's assignment", linux, async () => {
  const id = "faults"
  const { base } = fixture(id, ["one", "two"])
  const p = project(id)
  p.profile.controls = ["one", "two"].map((check) => ({
    id: check,
    check,
    title: check,
    path: "state",
    before: "ok",
    after: "broken",
    failure: "journey",
  }))
  installProject(p, true)
  const report = await execute({
    input: { format: "qa.verify/v1", projects: [{ project: id, checks: ["one"], challenge: true }] },
  })
  const item = report.result.items[0]!
  const fault = item.challenge!.faults[0]!
  assert.equal(fault.state, "caught")
  const w = work(item.work!)
  const trial = work(fault.work!)
  assert.ok(sameReplay(w.results[0]!.attempts[0], trial.results[0]!.attempts[0], w.id))
  const zip = makeBundle(report)
  assert.ok(verifyPackage(zip).ready)
  assert.ok(!verifyPackage(substituted(zip, fault.proof!.folder)).intact)
  const again = await execute({ repeat: report.result.id })
  assert.ok(verifyPackage(makeBundle(again, "evidence")).ready)
  const linked = work(again.result.items[0]!.work!)
  assert.ok(sameReplay(w.results[0]!.attempts[0], linked.results[0]!.attempts[0], w.id))

  const { plan, bytes } = prepareControl(p, base, p.profile.controls[1]!)
  const missing = await wait(enqueue(plan, w.id, false, bytes).id)
  assert.equal(controlResult(missing)!.state, "inconclusive")
  assert.equal(missing.results[0]!.attempts[0]!.artifacts.length, 0)
})

test(
  "offline proof rejects altered replay identity and missing or substituted declarations",
  linux,
  async () => {
    const id = "audit"
    const { base, commit } = fixture(id)
    commit("ok ")
    const w = await submit({ project: id, against: base }, undefined, true)
    assert.equal(w.verdict, "pass")
    const zip = exportBundle(w, "evidence")
    for (const bytes of [
      update(zip, "receipt.json", (r) => {
        r.bundle.attempts[1].replay.sha256 = "0".repeat(64)
      }),
      update(zip, "receipt.json", (r) => {
        delete r.bundle.attempts[0].replay
      }),
      update(zip, "receipt.json", (r) => {
        delete r.checks[0].replayArtifact
      }),
      update(zip, "receipt.json", (r) => {
        r.bundle.files.find((f: { name: string }) => f.name === name).name = "other.json"
      }),
    ])
      assert.equal(verifyBundle(bytes).intact, false)
  },
)
