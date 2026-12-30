import "./support.ts"
import { linux, git, gitOnly } from "./work-fixture.ts"
import { register, cli, update } from "./verify-fixture.ts"
import assert from "node:assert/strict"
import { test } from "node:test"
import { rmSync, readFileSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { unzipSync } from "fflate"
import { makeBundle, verifyPackage } from "../src/verify/bundle.ts"
import { brief } from "../src/verify/brief.ts"
import { boundary } from "../src/verify/investigation-notes.ts"
import { execute, open, prepareJob } from "../src/verify/jobs.ts"
import { checkedResult } from "../src/verify/result.ts"
import { verify } from "../src/verify/run.ts"
import { evidenceDir } from "../src/work/artifacts.ts"
import { isolate } from "../src/work/isolate.ts"
import { recent, work } from "../src/work/store.ts"

function advance(dir: string) {
  git(dir, "commit", "--allow-empty", "-qm", "intervening commit")
  return git(dir, "rev-parse", "HEAD")
}
const input = (project: string, opts: Record<string, unknown> = {}) => ({
  format: "qa.verify/v1",
  projects: [{ project, investigate: true, ...opts }],
})
const opts = { ...linux, timeout: 60000 }

test(
  "a single request rechecks a prior pass and identifies one adjacent transition with portable, pinned measurements",
  opts,
  async () => {
    const id = "pin-investigation"
    const { base, dir, commit } = register(id)
    const prior = await execute({ input: input(id, { investigate: undefined }) })
    advance(dir)
    const ok = advance(dir)
    await execute({ input: input(id, { investigate: undefined, checks: ["file"] }) })
    const bad = commit("no")
    advance(dir)
    const tip = advance(dir)
    const request = input(id)
    const plan = await prepareJob({ input: request })
    const s = plan.subjects[0]!
    assert.ok(s.kind === "project" && "plan" in s)
    assert.deepEqual(s.investigation, {
      origin: "pass",
      baseline: prior.result.items[0]!.work,
      distance: 5,
      limit: 6,
    })
    assert.equal(s.plan.reference?.commit, base)
    assert.equal(recent(id).length, 2)
    const v = await execute({ input: request, expect: plan.stamp })
    const t = v.result.items[0]!,
      d = t.investigation
    assert.ok(d && "probes" in d, JSON.stringify(t))
    assert.equal(d.status, "isolated")
    assert.equal(t.verdict, "fail")
    assert.deepEqual(boundary(d, base, tip), { passing: ok, failing: bad, remaining: 1 })
    assert.deepEqual(
      d.probes.map((p) => [p.commit, p.outcome]),
      [
        [ok, "pass"],
        [bad, "fail"],
      ],
    )
    assert.equal(work(t.work!).results[0]!.attempts.length, 3)
    for (const p of d.probes) assert.equal(work(p.id).results[0]!.attempts.length, 2)
    assert.equal(v.proofs.length, 3)
    assert.equal(t.tests?.failed, 1)
    assert.equal(verifyPackage(makeBundle(v)).intact, true)
    const bytes = makeBundle(v, "evidence"),
      audit = verifyPackage(bytes)
    assert.equal(audit.intact, true, audit.reasons.join())
    assert.equal(audit.verdict, "fail")
    const files = unzipSync(bytes)
    assert.ok(files["probes/01/02/receipt.json"])
    for (const file of ["brief.md", "index.html"]) {
      const text = Buffer.from(files[file]!).toString()
      assert.match(text, /probes\/01\/02\/index.html/)
      assert.ok(text.includes(bad.slice(0, 12)))
    }
    assert.match(brief(v.result), /adjacent/)
    assert.doesNotMatch(brief(v.result), /Preview isolation/)
    const mutate = (path: string, fn: (v: any) => void) =>
      assert.equal(verifyPackage(update(bytes, path, fn)).intact, false)
    for (const fn of [
      (r: any) => (r.isolation.step = 2),
      (r: any) => (r.isolation.stamp = "a".repeat(64)),
      (r: any) => (r.source.commit = tip),
      (r: any) => (r.profile = "b".repeat(64)),
      (r: any) => r.bundle.attempts.forEach((a: any) => (a.tests.namesHash = "a".repeat(64))),
    ])
      mutate("probes/01/01/receipt.json", fn)
    mutate("probes/01/02/receipt.json", (r) =>
      r.bundle.attempts.forEach((a: any) => (a.tests.failuresHash = "a".repeat(64))),
    )
    for (const fn of [
      (r: any) => r.items[0].investigation.probes.reverse(),
      (r: any) => (r.items[0].investigation.probes[0].outcome = "fail"),
      (r: any) => (r.items[0].investigation.distance = 2),
      (r: any) => (r.items[0].investigation.status = "limited"),
      (r: any) => r.items[0].investigation.probes[0].proof.verified++,
    ])
      mutate("verification.json", fn)
    const repeat = await prepareJob({ repeat: v.result.id })
    const next = repeat.subjects[0]!
    assert.ok(next.kind === "project" && "plan" in next)
    assert.equal(next.plan.reference?.commit, base)
    assert.equal(next.investigation?.distance, 5)
    // Re-running the same isolation manually creates another run, not replacement proof.
    await isolate(t.work!, { check: d.check })
    const reopened = (await open(v.result.id)).verified!
    assert.deepEqual(reopened.result.items[0]!.investigation, d)
    rmSync(evidenceDir(d.probes[0]!.id), { recursive: true })
    const lost = (await open(v.result.id)).verified!
    assert.equal(lost.result.items[0]!.investigation?.status, "inconclusive")
    assert.equal(lost.result.verdict, "fail")
    assert.equal(lost.proofs.length, 1)
    assert.ok(lost.result.items[0]!.proof)
    assert.equal(verifyPackage(makeBundle(lost)).intact, true)
    rmSync(evidenceDir(t.work!), { recursive: true })
    const missing = (await open(v.result.id)).verified!
    assert.equal(missing.proofs.length, 0)
    assert.equal(missing.result.items[0]!.proof, undefined)
    assert.equal(verifyPackage(makeBundle(missing)).intact, true)
  },
)

test("explicit comparisons, bounded history and changed previews guard the search", gitOnly, async () => {
  const id = "reviewed-range"
  const { dir, base } = register(id)
  assert.match(cli([id, "--investigate", "--plan"], 2).subjects[0].blocked, /first-parent/)
  advance(dir)
  advance(dir)
  const view = cli([id, "--investigate", "--plan"])
  assert.equal(view.subjects[0].investigation.origin, "parent")
  assert.equal(view.subjects[0].investigation.distance, 1)
  const args = [id, "--investigate", "--against", base]
  const scope = cli([...args, "--plan"])
  assert.equal(scope.subjects[0].investigation.origin, "chosen")
  assert.equal(scope.subjects[0].investigation.distance, 2)
  advance(dir)
  await assert.rejects(verify(input(id, { against: base }), { expect: scope.stamp }), /changed/)
  assert.match(cli([id, "--investigate", "--since", ":empty", "--plan"], 2).subjects[0].blocked, /committed/)
  assert.equal(recent(id).length, 0)
})

test("an adjacent regression and a clean check require no probes", opts, async () => {
  const id = "no-probes"
  const { base, commit, dir } = register(id)
  const tip = commit("no")
  const adjacent = cli([id, "--investigate", "--checks", "persist"], 1)
  assert.equal(adjacent.items[0].investigation.status, "isolated")
  assert.deepEqual(adjacent.items[0].investigation.probes, [])
  assert.deepEqual(boundary(adjacent.items[0].investigation, base, tip), {
    passing: base,
    failing: tip,
    remaining: 1,
  })
  const clean = commit("yes")
  const measured = await execute({ input: input(id, { against: base }) })
  assert.equal(measured.result.items[0]!.investigation?.status, "not-needed")
  assert.equal(measured.result.verdict, "pass")
  assert.equal(measured.result.items[0]!.commit, clean)
  assert.equal(measured.proofs.length, 1)
  const fake = structuredClone(measured.result)
  fake.items[0]!.investigation = adjacent.items[0].investigation
  assert.throws(() => checkedResult(fake), /proof/)
  advance(dir)
  const candidate = await prepareJob({ input: input(id) })
  const p = candidate.subjects[0]!
  assert.ok(p.kind === "project" && "plan" in p)
  assert.equal(p.investigation?.origin, "pass")
  rmSync(evidenceDir(measured.result.items[0]!.work!), { recursive: true })
  await assert.rejects(verify(input(id), { expect: candidate.stamp }), /changed/)
  assert.equal(cli([id, "--investigate", "--plan"]).subjects[0].investigation.origin, "parent")
})

test("the first changed suite ends the diagnosis without weakening the original failure", opts, async () => {
  const id = "moved-suite"
  const { base, dir, commit } = register(id)
  const file = join(dir, "probe.mjs")
  const before = readFileSync(file, "utf8")
  writeFileSync(file, before.replace("reviewer", "operator"))
  git(dir, "add", ".")
  advance(dir)
  writeFileSync(file, before)
  commit("no")
  const seen: string[] = []
  const v = await verify(input(id, { against: base }), {
    progress: (p) => {
      const d = p.targets[0]?.investigating
      if (d) seen.push(d.work)
    },
  })
  assert.equal(seen.length, 1)
  const t = v.result.items[0]!
  assert.equal(t.verdict, "fail")
  const d = t.investigation!
  assert.ok("reason" in d)
  assert.equal(d.status, "inconclusive")
  assert.match(d.reason, /suite changed/)
  assert.equal(v.proofs.length, 1)
  assert.equal(verifyPackage(makeBundle(v)).intact, true)
})

test(
  "stopping an intermediate check keeps the verified product measurement and cancels that probe",
  opts,
  async () => {
    const id = "stopped-midway"
    const { base, dir, commit } = register(id)
    advance(dir)
    commit("no")
    const controller = new AbortController()
    let probe: string | undefined
    const v = await verify(input(id, { against: base }), {
      signal: controller.signal,
      progress: (p) => {
        if (p.targets[0]?.investigating) {
          probe = p.targets[0]!.investigating.work
          controller.abort()
        }
      },
    })
    assert.ok(probe)
    assert.equal(work(probe).verdict, "cancelled")
    assert.equal(v.result.items[0]!.investigation?.status, "cancelled")
    assert.equal(v.result.items[0]!.verdict, "fail")
    assert.equal(v.proofs.length, 1)
  },
)
