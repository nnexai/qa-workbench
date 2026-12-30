import { temp } from "./support.ts"
import { directory, git, gitOnly, linux } from "./work-fixture.ts"
import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { test } from "node:test"
import { configDir, dataDir, init, root } from "../src/local.ts"
import { auditEvidence, evidenceDir } from "../src/work/artifacts.ts"
import { retry, submit, wait } from "../src/work/dispatch.ts"
import { board } from "../src/work/insights.ts"
import { forgetProject, inspectProject, installProject, project } from "../src/work/projects.ts"
import { deleteWork, recent, work } from "../src/work/store.ts"
import { acceptance, receipt } from "../src/work/summary.ts"
import { sweep } from "../src/work/sweep.ts"

function cli(args: string[], expected = 0, input?: unknown) {
  const cmd = spawnSync(process.execPath, [join(root, "src/cli.ts"), ...args, "--json"], {
    cwd: temp,
    timeout: 20000,
    encoding: "utf8",
    input: input === undefined ? "" : JSON.stringify(input),
    env: { HOME: temp, PATH: process.env.PATH, QA_WORKBENCH_HOME: temp },
  })
  assert.equal(cmd.status, expected, cmd.stderr + cmd.stdout)
  return JSON.parse(cmd.stdout)
}

function checkout() {
  const dir = directory()
  git(dir, "init", "-q")
  writeFileSync(
    join(dir, "package.json"),
    JSON.stringify({ name: "sample", scripts: { test: "node --test" } }),
  )
  function commit(value = "good", name = "saves") {
    writeFileSync(join(dir, "value"), value)
    writeFileSync(
      join(dir, "save.test.mjs"),
      [
        'import {test} from "node:test"',
        'import {readFileSync} from "node:fs"',
        'import assert from "node:assert/strict"',
        'test("' +
          name +
          '", () => assert.equal(readFileSync("value","utf8"), "good", "Saved value has changed"))',
      ].join("\n"),
    )
    git(dir, "add", "package.json", "save.test.mjs", "value")
    git(dir, "commit", "-qm", value + "/" + name)
    return git(dir, "rev-parse", "HEAD")
  }
  const base = commit()
  return { dir, base, commit }
}

const profile = {
  format: "qa.project/v1",
  name: "Studio",
  defaults: ["save", "proof"],
  checks: [
    { id: "save", report: "tap", title: "Saves", command: ["node", "--test", "--test-reporter=tap"] },
    {
      id: "proof",
      report: "exit",
      title: "Observation",
      command: ["cp", "value", "/proofs/value.txt"],
      artifacts: ["value.txt"],
    },
    { id: "extra", report: "exit", title: "Additional check", command: ["true"] },
  ],
}
function connect(id: string) {
  const repo = checkout()
  installProject(inspectProject(repo.dir, { id, profile }).project)
  return repo
}
const status = (id: string) => board().projects.find((p) => p.id === id)!

test(
  "CLI registration is explicit, plans are read-only and orders never grant new capabilities",
  { ...gitOnly, timeout: 30000 },
  () => {
    const { dir, base } = checkout()
    const args = [dir, "--id", "sample"]
    const preview = cli(["project", "inspect", ...args])
    assert.equal(preview.registered, false)
    assert.equal(preview.snapshot.commit, base)
    assert.equal(preview.project.profile.checks[0].report, "tap")
    assert.equal(existsSync(configDir), false)
    assert.equal(existsSync(dataDir), false)
    assert.equal(cli(["project", "--schema"]).properties.format.const, "qa.project/v1")
    assert.equal(cli(["work", "--schema"]).additionalProperties, false)
    assert.equal(cli(["project", "add", ...args]).registered, true)
    assert.match(cli(["project", "add", ...args], 2).error, /already exists/)
    assert.equal(cli(["project", "list"]).projects[0].id, "sample")
    assert.equal(cli(["project", "show", "sample"]).root, dir)
    writeFileSync(join(dir, "value"), "local change")
    const plan = cli(["work", "plan", "--file", "-"], 0, {
      project: "sample",
      criteria: [{ text: "Save the value", checks: ["test"] }, { text: "Keyboard only" }],
    })
    assert.deepEqual(plan.gaps, ["Keyboard only"])
    assert.equal(plan.source.trackedChanges, true)
    assert.equal(plan.source.commit, base)
    assert.equal(existsSync(join(dataDir, "work")), false)
    for (const bad of [{ command: ["echo"] }, { checks: ["other"] }, { ref: "-h" }, { against: "HEAD" }])
      assert.ok(cli(["work", "submit", "--file", "-"], 2, { project: "sample", ...bad }).error)
    assert.deepEqual(recent(), [])
    cli(["project", "remove", "sample"])
    assert.equal(readFileSync(join(dir, "value"), "utf8"), "local change")
  },
)

test(
  "a missing criterion stays unverified and a delivery survives branch and project removal",
  linux,
  async () => {
    init()
    const project = "criterion"
    const { dir, base } = connect(project)
    git(dir, "branch", "trial", base)
    const order = {
      project,
      ref: "trial",
      key: "external-18",
      checks: ["proof"],
      criteria: [{ text: "Write and save", checks: ["save", "proof"] }, { text: "Keyboard only" }],
    }
    const w = await submit(order, undefined, true)
    assert.equal(w.verdict, "inconclusive")
    assert.deepEqual(
      acceptance(w)?.map((c) => c.outcome),
      ["pass", "inconclusive"],
    )
    assert.deepEqual(receipt(w).tests, { passed: 1, failed: 0, skipped: 0 })
    git(dir, "branch", "-D", "trial")
    forgetProject(project)
    assert.equal((await submit(order)).id, w.id)
    await assert.rejects(submit({ ...order, title: "Conflicting delivery" }), /different work order/)
    await assert.rejects(retry(w.id), /not found/)
    assert.equal(cli(["work", "wait", w.id, "--summary"], 2).id, w.id)
    assert.equal(cli(["work", "verify", w.id]).intact, true)
    const zip = join(temp, "work.zip")
    const exportArgs = ["work", "export", w.id, "--out", zip]
    assert.equal(cli(exportArgs).include, "summary")
    assert.ok(cli(exportArgs, 2).error)
    const audit = cli(["work", "verify", "--file", zip])
    assert.equal(audit.id, w.id)
    assert.equal(audit.intact, true)
    writeFileSync(zip, readFileSync(zip).subarray(0, 100))
    assert.equal(cli(["work", "verify", "--file", zip], 2).intact, false)
  },
)

test(
  "integrity loss invalidates a pass until restored and never reuses cached verification after an edit",
  linux,
  async () => {
    const id = "integrity"
    connect(id)
    const w = await submit({ project: id, criteria: [{ text: "Saved", checks: ["proof"] }] }, undefined, true)
    assert.equal(w.verdict, "pass")
    assert.equal(status(id).verdict, "pass")
    const index = w.results
      .find((r) => r.id === "proof")!
      .attempts[0]!.artifacts.findIndex((f) => f.name === "value.txt")
    const file = join(evidenceDir(w.id), "proof", "candidate", String(index))
    const original = readFileSync(file)
    assert.equal(original.toString(), "good")
    writeFileSync(file, "evil")
    const damaged = work(w.id)
    assert.equal(damaged.verdict, "inconclusive")
    assert.equal(damaged.integrity?.recorded, "pass")
    assert.deepEqual(damaged.integrity?.damaged, ["proof/candidate/value.txt"])
    assert.equal(acceptance(damaged)?.[0]?.outcome, "inconclusive")
    assert.equal(status(id).verdict, "inconclusive")
    assert.equal(status(id).passed, 1)
    assert.equal(board().history.find((s) => s.id === w.id)?.verdict, "inconclusive")
    assert.equal(recent(id)[0]?.verdict, "inconclusive")
    assert.equal(auditEvidence(damaged).intact, false)
    assert.equal(cli(["work", "wait", w.id], 2).verdict, "inconclusive")
    assert.equal(cli(["work", "verify", w.id], 2).intact, false)
    assert.ok(cli(["work", "export", w.id, "--out", join(temp, "invalid.zip")], 2).error)
    writeFileSync(file, original)
    assert.equal(work(w.id).verdict, "pass")
    assert.equal(status(id).verdict, "pass")
    const out = join(temp, "review-copy")
    const take = ["work", "evidence", w.id, "--check", "proof", "--name", "value.txt", "--out", out]
    assert.equal(cli(take).bytes, 4)
    assert.equal(readFileSync(out, "utf8"), "good")
    assert.ok(cli(take, 2).error)
    rmSync(file)
    assert.equal(status(id).verdict, "inconclusive")
    forgetProject(id)
    assert.equal(board().history.find((s) => s.id === w.id)?.verdict, "inconclusive")
    deleteWork(w.id)
    assert.equal(existsSync(evidenceDir(w.id)), false)
    assert.deepEqual(recent(id), [])
  },
)

test(
  "project totals stay at the pinned revision, track failures and distinguish changed coverage from a fix",
  { ...linux, timeout: 60_000 },
  async () => {
    const id = "follow-up"
    const { dir, commit } = connect(id)
    const run = (check: string) => submit({ project: id, checks: [check] }, undefined, true)
    const bad = commit("wrong")
    const failure = await run("save")
    assert.equal(failure.verdict, "fail")
    const failed = status(id).checks[0]!
    assert.equal(failed.lesson?.kind, "reproduced")
    assert.match(failed.lesson?.title ?? "", /Saved value has changed/)
    await run("proof")
    assert.equal(status(id).verdict, "fail")
    const missing = cli(["work", "sweep", "--mode", "missing", "--project", id], 1)
    assert.equal(missing.items.length, 0)
    assert.equal(missing.status[0].verdict, "fail")
    const fixed = commit()
    const stale = status(id)
    assert.equal(stale.verdict, "untested")
    assert.deepEqual(stale.missing, ["save", "proof"])
    assert.equal(stale.checks[0]!.lesson?.kind, "stale")
    assert.equal(stale.checks[0]!.earlier?.id, failure.id)
    const recheck = await retry(failure.id, fixed, bad, true)
    assert.equal(recheck.results[0]!.comparison, "improved")
    const partial = status(id)
    assert.equal(partial.checks[0]!.lesson?.kind, "recovered")
    assert.equal(partial.verdict, "untested")
    const next = await sweep({ mode: "attention", projects: [id] }, false)
    assert.equal(next.status?.[0]?.verdict, "pass")
    assert.deepEqual(
      work(next.items[0]!.id).plan.checks.map((c) => c.id),
      ["proof"],
    )
    commit("bad-again")
    await run("save")
    commit("good", "different test")
    await run("save")
    const changed = status(id).checks[0]!
    assert.equal(changed.outcome, "review")
    assert.equal(changed.lesson?.kind, "changed")
    assert.equal(changed.lesson?.references.length, 2)
    const another = cli(["work", "sweep", "--mode", "attention", "--project", id], 3)
    assert.equal(another.status[0].verdict, "review")
    assert.equal(status(id).checks[0]!.lesson?.kind, "changed")
    commit("good")
    await run("save")
    assert.equal(status(id).checks[0]!.lesson?.kind, "recovered")
    installProject({ ...project(id), profile: { ...project(id).profile, name: "New setup" } }, true)
    const replaced = status(id)
    assert.deepEqual(replaced.missing, ["save", "proof"])
    assert.equal(replaced.checks[0]!.lesson, undefined)
    assert.equal(git(dir, "status", "--porcelain"), "")
  },
)

test("foreground sweeps recheck earlier receipts after the last project finishes", linux, async () => {
  const removed = "sweep-removed"
  const damaged = "sweep-damaged"
  const moving = "sweep-moving"
  connect(removed)
  connect(damaged)
  const { dir } = checkout()
  const slow = {
    id: "tail",
    title: "Last check",
    report: "exit",
    command: ["node", "-e", "setTimeout(()=>{},900)"],
  }
  const tail = { ...profile, checks: [slow], defaults: [slow.id] }
  installProject(inspectProject(dir, { id: moving, profile: tail }).project)
  const fallback = await submit({ project: removed }, undefined, true)
  assert.equal(fallback.verdict, "pass")

  const pending = sweep({ projects: [removed, damaged, moving] }, false)
  const first = recent(removed)[0]!
  const second = recent(damaged)[0]!
  assert.notEqual(first.id, fallback.id)
  git(dir, "commit", "--allow-empty", "-qm", "Advance while queued")
  assert.equal((await wait(second.id)).verdict, "pass")
  deleteWork(first.id)
  rmSync(evidenceDir(second.id), { recursive: true })
  const result = await pending
  // The earlier green receipt on the board cannot replace this delivery.
  assert.equal(result.status?.find((p) => p.id === removed)?.verdict, "pass")
  assert.match(result.blocked.find((b) => b.work === first.id)!.reason, /not found/)
  assert.ok(!result.items.some((w) => w.id === first.id))
  assert.equal(result.items.find((w) => w.id === second.id)?.verdict, "inconclusive")
  assert.match(result.blocked.find((b) => b.id === moving)!.reason, /changed/)
  assert.equal(result.items.find((w) => w.project === moving)?.verdict, "pass")
  assert.deepEqual(recent(removed).map((w) => w.id), [fallback.id])
  assert.equal(recent(damaged).length, 1)
  assert.equal(recent(moving).length, 1)
})

test("a broken checkout blocks its own sweep entry only", linux, async () => {
  const broken = connect("missing-repo")
  const ok = "sweep-ok"
  connect(ok)
  rmSync(broken.dir, { recursive: true })
  const data = await sweep({ projects: ["missing-repo", ok] }, false)
  assert.equal(data.blocked[0]?.id, "missing-repo")
  assert.equal(data.items[0]?.project, ok)
  assert.equal(data.items[0]?.verdict, "pass")
  const health = cli(["project", "doctor"], 2)
  assert.equal(health.isolation.available, true)
  assert.equal(health.projects.find((p: any) => p.id === ok).available, true)
  assert.equal(health.projects.find((p: any) => p.id === "missing-repo").available, false)
  const state = cli(["state", "--last", "1"])
  assert.ok(state.projectWork.registered.includes(ok))
  assert.equal(state.projectWork.recent[0].id, data.items[0]!.id)
  assert.equal(recent(ok).length, 1)
})

test(
  "an unavailable reference leaves candidate proof but cannot satisfy an acceptance criterion",
  linux,
  async () => {
    const id = "unavailable-ref"
    const { dir, base } = connect(id)
    git(dir, "update-index", "--add", "--cacheinfo", "160000," + base + ",nested")
    git(dir, "commit", "-qm", "reference contained a submodule")
    const old = git(dir, "rev-parse", "HEAD")
    git(dir, "update-index", "--force-remove", "nested")
    git(dir, "commit", "-qm", "remove submodule")
    const item = await submit(
      {
        project: id,
        checks: ["proof"],
        against: old,
        criteria: [{ text: "No regression", checks: ["proof"] }],
      },
      undefined,
      true,
    )
    assert.equal(item.verdict, "inconclusive")
    assert.equal(item.results[0]!.attempts[0]!.outcome, "pass")
    assert.equal(receipt(item).checks[0]!.outcome, "inconclusive")
    assert.equal(receipt(item).criteria?.[0]?.outcome, "inconclusive")
    assert.deepEqual(receipt(item).unfinished, ["proof"])
    assert.equal(recent(id)[0]!.passed, 0)
  },
)

test(
  "generic discovery preserves npm lifecycle hooks and recognizes simple Node file selections",
  gitOnly,
  () => {
    const { dir } = checkout()
    for (const [test, hook, expected] of [
      ["node --test test/*.test.mjs", "", "tap"],
      ["node --test", "posttest", "exit"],
      ["vitest run", "", "vitest"],
      ["vitest run", "pretest", "exit"],
      ["node --test && npm run lint", "", "exit"],
    ] as const) {
      const scripts = hook ? { test, [hook]: "node verify-coverage.js" } : { test }
      writeFileSync(join(dir, "package.json"), JSON.stringify({ scripts }))
      git(dir, "commit", "-qam", "switch test workflow")
      const check = inspectProject(dir, { id: "lifecycle" }).project.profile.checks[0]!
      assert.equal(check.report, expected)
      if (expected === "exit") assert.deepEqual(check.command, ["npm", "test"])
      if (expected === "tap") assert.equal(check.command.at(-1), "test/*.test.mjs")
    }
  },
)
