import { temp } from "./support.ts"
import { linux, git, gitOnly } from "./work-fixture.ts"
import { register, cli, setup } from "./verify-fixture.ts"
import assert from "node:assert/strict"
import { test } from "node:test"
import { join } from "node:path"
import { readFileSync, rmSync } from "node:fs"
import { unzipSync } from "fflate"
import { pack } from "../src/proof-zip.ts"
import { makeBundle, verifyPackage } from "../src/verify/bundle.ts"
import { execute, open, prepareJob } from "../src/verify/jobs.ts"
import { checkedResult } from "../src/verify/result.ts"
import { verify } from "../src/verify/run.ts"
import { evidenceDir } from "../src/work/artifacts.ts"
import { installProject, hash, project } from "../src/work/projects.ts"
import { recent, work } from "../src/work/store.ts"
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
function update(buffer: Buffer, path: string, edit: (v: any) => void) {
  const files = unzipSync(buffer)
  const change = (at: string, fn: (v: any) => void) => {
    const raw = JSON.parse(Buffer.from(files[at]!).toString())
    fn(raw)
    files[at] = Buffer.from(JSON.stringify(raw))
  }
  change(path, edit)
  const folder = path.substring(0, path.lastIndexOf("/") + 1)
  for (const dir of folder ? [folder, ""] : [""]) {
    const name = dir + "manifest.json"
    change(name, (v) => {
      for (const file of v.files) {
        const value = files[dir + file.path]!
        file.size = value.length
        file.sha256 = hash(Buffer.from(value))
      }
    })
  }
  return pack(files)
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
