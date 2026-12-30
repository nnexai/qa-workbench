import { temp } from "./support.ts"
import { linux } from "./work-fixture.ts"
import { cli, register, setup } from "./verify-fixture.ts"
import assert from "node:assert/strict"
import { randomUUID } from "node:crypto"
import { readFileSync, rmSync, statSync } from "node:fs"
import { join } from "node:path"
import { DatabaseSync } from "node:sqlite"
import { test } from "node:test"
import { setTimeout as delay } from "node:timers/promises"
import { storeTest } from "../src/collections.ts"
import { rateLab } from "../src/lab-store.ts"
import { runPath } from "../src/local.ts"
import { editMarker } from "../src/marker.ts"
import { plan, frozen } from "../src/plan.ts"
import { serve } from "../src/server.ts"
import { makeBundle, verifyPackage } from "../src/verify/bundle.ts"
import { execute, open } from "../src/verify/jobs.ts"
import { latestRecords, record, startRecord } from "../src/verify/records.ts"
import { evidenceDir, workDir } from "../src/work/artifacts.ts"
import { recent, work } from "../src/work/store.ts"

const database = join(workDir, "verifications.sqlite")
const format = "qa.verify/v1"
const options = { ...linux, timeout: 60_000 }

test(
  "detached requests survive CLI exit and recheck the original proof before returning or exporting a pass",
  options,
  () => {
    const name = "detached"
    register(name, "yes", 550)
    const out = join(temp, "detached.zip")
    const input = cli([name, "--plan"])
    const pending = cli([name, "--expect", input.stamp, "--background"])
    assert.equal(pending.stamp, input.stamp)
    assert.equal(pending.view, "#projects/verify/" + pending.id)
    assert.equal(cli(["--list", "--last", "1"])[0].id, pending.id)
    const first = cli(["--result", "latest", "--wait", "--out", out, "--include", "evidence"])
    assert.equal(first.id, pending.id)
    assert.equal(first.ready, true, JSON.stringify(first))
    assert.equal(first.bundle.intact, true)
    assert.equal(statSync(database).mode & 0o777, 0o600)
    const later = cli([name])
    assert.notEqual(first.items[0].work, later.items[0].work)
    assert.equal(cli(["--result", first.id]).items[0].work, first.items[0].work)
    rmSync(evidenceDir(first.items[0].work), { recursive: true })
    const lost = cli(["--result", first.id, "--out", join(temp, "damaged.zip")], 2)
    assert.equal(lost.verdict, "inconclusive")
    assert.equal(lost.items[0].rows[0].recorded, "pass")
    assert.equal(lost.items[0].rows[0].status, "inconclusive")
    assert.equal(lost.items[0].proof, undefined)
    assert.equal(lost.bundle.ready, false)
    assert.equal(lost.bundle.intact, true)
    assert.equal(record(first.id).progress.recorded, "pass")
    assert.equal(verifyPackage(readFileSync(out), first.bundle.sha256).ready, true)
    assert.equal(cli(["--result", "latest"]).ready, true)
    assert.equal(cli(["--remove", first.id]).removed, true)
    assert.match(cli(["--result", first.id], 2).error, /not found/)
    assert.equal(recent(name).length, 2)
  },
)

test(
  "one active request per stamp, stop reaches the current job and skips remaining targets",
  options,
  async () => {
    // The test stops this job. Keep it alive for the test's entire deadline
    // so the intervening CLI calls cannot race a successful completion.
    register("waiting", "yes", options.timeout)
    register("later")
    const args = ["waiting", "later", "--background"]
    const job = cli(args)
    const deadline = Date.now() + 10000
    while (!record(job.id).progress.targets[0]?.work && Date.now() < deadline) await delay(50)
    const latest = cli(["--result", job.id], 2)
    assert.equal(latest.phase, "running")
    assert.ok(latest.targets[0].work)
    assert.equal(latest.targets[1].phase, "pending")
    assert.match(cli(args, 2).error, /already running/)
    assert.match(cli(["--remove", job.id], 2).error, /finish/)
    assert.equal(cli(["--stop", job.id]).id, job.id)
    const ended = cli(["--result", job.id, "--wait"], 130)
    assert.equal(ended.verdict, "cancelled")
    assert.equal(ended.ready, false)
    assert.equal(ended.items[1].verdict, "cancelled")
    assert.equal(work(latest.targets[0].work).verdict, "cancelled")
    assert.equal(recent("waiting").length, 1)
    assert.equal(recent("later").length, 0)
    assert.match(cli(["--stop", job.id], 2).error, /ended/)
    assert(cli(["--remove", job.id]).removed)
    assert.equal(work(latest.targets[0].work).verdict, "cancelled")
  },
)

test("an interrupted coordinator leaves one explicit record without claiming results or resubmitting work", async () => {
  const id = randomUUID()
  const p = {
    id,
    title: "An interrupted check",
    stamp: "9".repeat(64),
    started: new Date().toISOString(),
    targets: [{ kind: "project" as const, id: "orphan", title: "Unfinished", phase: "running" as const }],
  }
  startRecord(p)
  assert.throws(() => startRecord({ ...p, id: randomUUID() }), /already running/)
  const db = new DatabaseSync(database)
  try {
    db.prepare("UPDATE verification SET owner=? WHERE id=?").run(process.pid + "/0/other-boot", id)
  } finally {
    db.close()
  }
  const interrupted = await open(id, true)
  assert.equal(interrupted.progress.phase, "interrupted")
  assert.match(interrupted.progress.error!, /interrupted/)
  assert.equal(interrupted.progress.recorded, undefined)
  assert.equal(interrupted.verified, undefined)
  assert.equal(latestRecords().filter((r) => r.id === id).length, 1)
  assert.equal(recent("orphan").length, 0)
})

test(
  "a server can leave after admission and a second one retrieves the exact report and integrity-checked evidence",
  options,
  async (t) => {
    const { commit } = register("service", "yes", 1500)
    const first = await serve(0)
    const client = async (url: string) => {
      const token = (await (await fetch(url)).text()).match(/name="qa-key" content="([^"]+)"/)?.[1]
      assert(token)
      const headers = { "X-QA-Key": token }
      const path = url + "/api/verify"
      return {
        get: (item = "") => fetch(path + item, { headers }),
        post: (item: string, body: unknown, origin = url) =>
          fetch(path + "/" + item, {
            method: "POST",
            headers: { ...headers, "content-type": "application/json", origin },
            body: JSON.stringify(body),
          }),
      }
    }
    let id: string
    try {
      const { get, post } = await client(first.url)
      const input = { format, projects: [{ project: "service" }] }
      assert.equal((await fetch(first.url + "/api/verify")).status, 403)
      assert.equal((await post("plan", input, "https://outside.invalid")).status, 403)
      assert.equal(
        (await post("plan", { format, projects: [{ project: "service", command: ["fail"] }] })).status,
        400,
      )
      assert.equal((await post("plan", { ...input, path: "/tmp/project" })).status, 400)
      const preview = await (await post("plan", input)).json()
      assert.equal((await post("start", { input })).status, 400)
      assert.equal((await post("start", { input, expect: preview.stamp, patch: "do not apply" })).status, 400)
      commit("new")
      assert.equal((await post("start", { input, expect: preview.stamp })).status, 400)
      assert.equal(recent("service").length, 0)
      const { stamp } = await (await post("plan", input)).json()
      id = (await (await post("start", { input, expect: stamp })).json()).id
      assert(id)
      assert.equal((await (await get("/" + id)).json()).progress.phase, "running")
      assert.equal((await get("/" + id + "/evidence.zip")).status, 400)
      assert.equal((await post("remove", { id })).status, 400)
    } finally {
      await first.close()
    }
    const second = await serve(0)
    t.after(() => second.close())
    const { get, post } = await client(second.url)
    assert.equal((await (await get()).json()).recent[0].id, id)
    const { verified } = await open(id, true)
    assert.equal(verified?.result.verdict, "fail")
    const result = await (await get("/" + id + "/result.json")).json()
    assert.equal(result.items[0].rows[0].confirmation, "reproduced")
    const zip = await get("/" + id + "/evidence.zip")
    assert.equal(zip.headers.get("content-type"), "application/zip")
    const audit = verifyPackage(Buffer.from(await zip.arrayBuffer()), zip.headers.get("X-QA-SHA256")!)
    assert.equal(audit.intact, true, JSON.stringify(audit))
    assert.equal(audit.id, id)
    assert.equal(audit.ready, false)
    assert.equal(audit.include, "evidence")
    assert.equal((await post("remove", { id })).status, 200)
    assert.equal((await get("/" + id)).status, 400)
    assert.equal(work(result.items[0].work).verdict, "fail")
  },
)

test(
  "saved reports retain their original browser attempt and honor evidence concerns, withdrawn expectations and lost images",
  { timeout: 45000 },
  async () => {
    const id = "reopen"
    setup(id)
    const p = await plan({
      target: "control",
      goal: "Check title",
      checks: ["render"],
      widths: [320],
      screenshots: true,
    })
    storeTest(["visible", frozen(p), p.revision], [id])
    const input = { format, collections: [id] }
    const first = await execute({ input })
    const second = await execute({ input })
    assert(first.result.ready)
    assert(second.result.ready)
    const run = first.result.items[0]!.rows[0]!.run!
    const other = second.result.items[0]!.rows[0]!.run!
    assert.notEqual(run, other)
    const read = async () => (await open(first.result.id)).verified!
    const old = await read()
    assert.equal(old.result.items[0]?.rows[0]?.run, run)
    assert.equal(old.result.ready, true)
    assert.deepEqual(makeBundle(old, "evidence"), makeBundle(first, "evidence"))
    rateLab({ id: run, revision: null, subject: "run", rating: "misleading" })
    const disputed = await read()
    assert.equal(disputed.result.verdict, "review", JSON.stringify(disputed.result))
    assert.equal(verifyPackage(makeBundle(disputed)).ready, false)
    editMarker({ id: run, correction: { reason: "wrong-expectation" } })
    const withdrawn = await read()
    assert.equal(withdrawn.result.verdict, "inconclusive")
    assert.equal(withdrawn.proofs.length, 0)
    assert.equal((await open(second.result.id)).verified!.result.ready, true)
    rmSync(join(runPath(other), "shot-1.png"))
    const lost = (await open(second.result.id)).verified!
    assert.equal(lost.result.verdict, "inconclusive", JSON.stringify(lost.result))
    assert.equal(lost.result.items[0]?.rows[0]?.run, other)
    assert.equal(lost.proofs.length, 0)
    assert.equal(record(second.result.id).progress.recorded, "pass")
  },
)
