import { temp } from "./support.ts"
import { git, linux } from "./work-fixture.ts"
import { cli, register, setup } from "./verify-fixture.ts"
import assert from "node:assert/strict"
import { readFileSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { DatabaseSync } from "node:sqlite"
import { test } from "node:test"
import { unzipSync } from "fflate"
import { storeTest } from "../src/collections.ts"
import { root } from "../src/local.ts"
import { plan, frozen } from "../src/plan.ts"
import { verifyPackage } from "../src/verify/bundle.ts"
import { execute, open, prepareJob } from "../src/verify/jobs.ts"
import { latestRecords, forget } from "../src/verify/records.ts"
import { workDir } from "../src/work/artifacts.ts"
import { submit } from "../src/work/dispatch.ts"
import { installProject, project } from "../src/work/projects.ts"
import { openRequests, revise } from "../src/work/requests.ts"
import { deleteWork, recent, work } from "../src/work/store.ts"

const format = "qa.verify/v1"
const options = { ...linux, timeout: 60000 }
test(
  "a repeat follows the original ref, pins its comparison, and closes the same request only after new proof",
  options,
  async () => {
    const id = "follow"
    const { base, commit, dir } = register(id)
    git(dir, "branch", "baseline", base)
    const failed = commit("no")
    const input = {
      format,
      title: "Verify exact requirement",
      projects: [
        {
          project: id,
          checks: ["file", "persist"],
          against: "baseline",
          criteria: [{ text: "The reviewer can save", checks: ["persist"] }],
        },
      ],
    }
    const first = cli(["--file", "-"], 1, root, JSON.stringify(input))
    assert.equal(first.items[0].rows[0].comparison, "regression")
    const original = first.items[0].work
    assert.equal(openRequests(id)[0]!.id, original)
    const old = cli(["--repeat", first.id, "--plan"])
    const head = commit("yes")
    git(dir, "branch", "-f", "baseline", failed)
    assert.match(cli(["--repeat", first.id, "--expect", old.stamp], 2).error, /changed/)
    assert.equal(recent(id).length, 1)
    const plan = cli(["--repeat", "latest", "--plan"])
    assert.equal(plan.subjects[0].plan.source.commit, head)
    assert.equal(plan.subjects[0].plan.reference.commit, base)
    assert.equal(plan.subjects[0].previous, original)
    const pending = cli(["--repeat", first.id, "--expect", plan.stamp, "--background"])
    const out = join(temp, "linked.zip")
    const latest = cli(["--result", pending.id, "--wait", "--out", out])
    assert.equal(latest.previous.id, first.id)
    assert.equal(latest.previous.verdict, "fail")
    assert.equal(latest.previous.targets[0].commit, failed)
    assert.equal(latest.items[0].commit, head)
    assert.equal(latest.items[0].reference, base)
    assert.equal(latest.items[0].criteria[0].outcome, "pass")
    const current = work(latest.items[0].work)
    assert.equal(current.previous, original)
    assert.equal(current.request, original)
    assert.deepEqual(
      current.plan.checks.map((c) => c.id),
      ["persist", "file"],
    )
    assert.deepEqual(openRequests(id), [])
    const bytes = readFileSync(out)
    assert.equal(verifyPackage(bytes).ready, true)
    const files = unzipSync(bytes)
    for (const name of ["brief.md", "index.html"]) {
      const text = Buffer.from(files[name]!).toString()
      assert(text.includes(first.id))
      assert(text.includes(failed.slice(0, 10)))
      assert(text.includes("Earlier result"))
    }
    assert.equal((await open(first.id)).verified!.result.verdict, "fail")
    assert.equal((await open(latest.id)).previousAvailable, true)
    forget(first.id)
    assert.equal((await open(latest.id)).previousAvailable, false)
    assert.equal((await open(latest.id)).verified!.result.verdict, "pass")
  },
)

test(
  "repeating an older report uses later explicit assignments and never removes a check",
  options,
  async () => {
    const id = "assignments"
    register(id)
    const text = "Check the save result"
    const { result } = await execute({
      input: { format, projects: [{ project: id, checks: ["file"], criteria: [{ text }] }] },
    })
    assert.equal(result.verdict, "inconclusive")
    const first = result.items[0]!.work!
    const old = await prepareJob({ repeat: result.id })
    const follow = revise(first, { criteria: [{ text, checks: ["persist"] }] })
    const linked = await submit(follow.order, follow.previous, true)
    await assert.rejects(execute({ repeat: result.id, expect: old.stamp }), /changed/)
    const fresh = await execute({ repeat: result.id })
    const current = work(fresh.result.items[0]!.work!)
    assert.equal(current.previous, linked.id)
    assert.equal(current.request, first)
    assert.equal(fresh.result.ready, true)
    assert.deepEqual(current.plan.order.criteria, [{ text, checks: ["persist"] }])
    assert.deepEqual(
      current.plan.checks.map((c) => c.id),
      ["persist", "file"],
    )
    const again = await execute({ repeat: result.id })
    assert.equal(work(again.result.items[0]!.work!).previous, current.id)
    assert.equal((await open(result.id)).verified!.result.verdict, "inconclusive")
  },
)

test(
  "a stale profile, branch rewind, missing predecessor or corrupted selection cannot narrow a repeated request",
  options,
  async () => {
    const id = "scope"
    const { dir, base, commit } = register(id)
    const head = commit("no")
    git(dir, "branch", "release", head)
    const { result } = await execute({ input: { format, projects: [{ project: id, ref: "release" }] } })
    const source = project(id)
    const altered = structuredClone(source)
    altered.profile.checks[0]!.title = "A different test"
    installProject(altered, true)
    const mismatch = await execute({ repeat: result.id })
    assert.equal(mismatch.result.verdict, "inconclusive")
    assert.match(mismatch.result.items[0]!.issues.join(" "), /installed checks changed/)
    const blockedAgain = await execute({ repeat: mismatch.result.id })
    assert.match(blockedAgain.result.items[0]!.issues.join(" "), /installed checks changed/)
    installProject(source, true)
    git(dir, "branch", "-f", "release", base)
    const older = await execute({ repeat: blockedAgain.result.id })
    assert.match(older.result.items[0]!.issues.join(" "), /no longer follows/)
    git(dir, "branch", "-f", "release", head)
    deleteWork(result.items[0]!.work!)
    const lost = await execute({ repeat: older.result.id })
    assert.match(lost.result.items[0]!.issues.join(" "), /not found/)
    assert.equal(recent(id).length, 0)
    const db = new DatabaseSync(join(workDir, "verifications.sqlite"))
    try {
      db.prepare("UPDATE verification SET selection='{}' WHERE id=?").run(result.id)
    } finally {
      db.close()
    }
    await assert.rejects(execute({ repeat: result.id }), /no longer matches/)
    assert.equal(recent(id).length, 0)
  },
)

test(
  "a repeat preserves membership and never runs a newly added saved browser test",
  { timeout: 30000 },
  async () => {
    const id = "members"
    setup(id)
    const p = await plan({
      target: "control",
      goal: "Check title",
      checks: ["render"],
      widths: [320],
      screenshots: true,
    })
    const save = (name: string) => storeTest([name, frozen(p), p.revision], [id])
    save("first-saved")
    const { result } = await execute({ input: { format, collections: [id] } })
    assert.equal(result.ready, true)
    const second = await execute({ repeat: result.id })
    assert(second.result.ready)
    assert.notEqual(result.items[0]!.rows[0]!.run, second.result.items[0]!.rows[0]!.run)
    save("new-saved")
    const changed = await execute({ repeat: result.id })
    assert(changed.result.items[0]!.issues[0]?.includes("saved test list"))
    assert.equal(changed.result.ready, false)
    assert.equal(changed.result.items[0]!.rows.length, 0)
    assert.equal(latestRecords(1)[0]!.targets[0]!.runs, undefined)
    assert.equal((await open(result.id)).verified!.result.ready, true)
  },
)

test("patch trials and injected overrides cannot be repeated as clean project runs", options, async () => {
  const id = "private-repeat"
  const { dir } = register(id, "no")
  writeFileSync(join(dir, "input"), "yes\n")
  const result = cli([id, "--tracked"])
  assert.equal(latestRecords(1)[0]?.repeatable, undefined)
  assert.match(cli(["--repeat", result.id], 2).error, /private change/)
  assert.match(cli(["--repeat", result.id, "--checks", "file"], 2).error, /Unexpected/)
  assert.match(cli(["--repeat", result.id, id], 2).error, /no other targets/)
  assert.equal(recent(id).length, 1)
})
