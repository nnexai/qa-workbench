import "./support.ts"
import { directory, git, gitOnly, linux } from "./work-fixture.ts"
import assert from "node:assert/strict"
import { existsSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { test } from "node:test"
import { init } from "../src/local.ts"
import { evidence } from "../src/work/artifacts.ts"
import { submit } from "../src/work/dispatch.ts"
import { projectDoctor } from "../src/work/doctor.ts"
import { source, trackedPatch } from "../src/work/git.ts"
import {
  fingerprint,
  inspectProject,
  installProject,
  planWork,
  prepareWork,
  projectInfo,
} from "../src/work/projects.ts"
import { recent, work } from "../src/work/store.ts"
import { sweep } from "../src/work/sweep.ts"

init()
const simple = { test: "node --test probe.test.mjs" }
function checkout(id: string, scripts: Record<string, string> = simple, name = "fixture") {
  const dir = directory()
  git(dir, "init", "-q")
  writeFileSync(join(dir, "probe.test.mjs"), 'import test from "node:test"\ntest("probe",()=>{})\n')
  writeFileSync(join(dir, "after.mjs"), 'console.log("checked by posttest")\nprocess.exitCode = 1\n')
  const file = join(dir, "package.json")
  const manifest = (scripts: Record<string, string>) =>
    writeFileSync(file, JSON.stringify({ name, scripts }) + "\n")
  const commit = () => {
    git(dir, "add", ".")
    git(dir, "commit", "-qm", "Update")
    return git(dir, "rev-parse", "HEAD")
  }
  manifest(scripts)
  const base = commit()
  const inspect = () => inspectProject(dir, { id }).project
  const original = inspect()
  installProject(original)
  return { dir, file, base, original, manifest, commit, inspect }
}

test("a new posttest blocks direct TAP until the profile is reviewed", linux, async () => {
  const project = "drift-hook"
  const { base, original, manifest, commit, inspect } = checkout(project)
  const old = await submit({ project }, undefined, true)
  assert.equal(old.verdict, "pass")
  assert.equal(original.profile.checks[0]!.report, "tap")
  manifest({ ...simple, posttest: "node after.mjs" })
  commit()

  const drift = /candidate.*scripts\.posttest was added.*inspect.*--replace/
  await assert.rejects(submit({ project }, undefined, true), drift)
  const result = await sweep({ projects: [project] }, false)
  assert.deepEqual(result.items, [])
  assert.match(result.blocked[0]!.reason, drift)
  const report = projectDoctor(project)
  assert.equal(report.available, false)
  assert.match(report.projects[0]!.issue!, /registered revision.*scripts\.posttest.*--replace/)
  assert.equal(recent(project).length, 1)
  assert.equal(work(old.id).verdict, "pass")
  assert.equal(planWork({ project, ref: base }).source.commit, base)

  const replacement = inspect()
  assert.deepEqual(replacement.profile.checks[0]!.command, ["npm", "test"])
  assert.ok(!JSON.stringify(projectInfo(replacement)).includes("after.mjs"))
  installProject(replacement, true)
  assert.equal(projectDoctor(project).available, true)
  if (existsSync("/usr/bin/npm")) {
    const updated = await submit({ project, confirm: false }, undefined, true)
    assert.equal(updated.verdict, "fail")
    const attempt = updated.results[0]!.attempts[0]!
    const stdout = attempt.artifacts.findIndex((a) => a.name === "stdout.log")
    assert.match(evidence(updated.id, attempt, stdout).toString(), /checked by posttest/)
  }
})

test("script changes block work even when the effective command is still npm test", gitOnly, () => {
  for (const [project, before, after, key] of [
    ["direct", simple, { test: "node --test other.test.mjs" }, "test"],
    ["vitest", { test: "vitest" }, { test: "vitest run" }, "test"],
    ["npm", { test: "node one.mjs" }, { test: "node two.mjs" }, "test"],
    ["prepare", { ...simple, pretest: "node before.mjs" }, simple, "pretest"],
    ["after", { ...simple, posttest: "node old.mjs" }, { ...simple, posttest: "node next.mjs" }, "posttest"],
  ] as const) {
    const { manifest, commit, original, inspect } = checkout(project, before)
    manifest({ ...before, lint: "node lint.mjs" })
    commit()
    assert.equal(planWork({ project }).profile, fingerprint(original))
    manifest(after)
    commit()
    assert.throws(() => planWork({ project }), new RegExp("candidate.*scripts\\." + key))
    assert.notEqual(fingerprint(inspect()), fingerprint(original))
  }
})

test("both sides of comparisons and the actual tracked or supplied patch tree must match", gitOnly, () => {
  const project = "compare"
  const { dir, base, manifest, commit } = checkout(project)
  writeFileSync(join(dir, "probe.test.mjs"), 'import test from "node:test"\ntest("next",()=>{})\n')
  assert.ok(prepareWork({ project }, "tracked").plan.source.patch)
  const compatible = commit()
  assert.equal(planWork({ project, against: base }).reference?.commit, base)
  manifest({ test: "node --test" })
  const patch = trackedPatch(dir, source(dir, "HEAD"))
  for (const change of ["tracked", { ...patch, origin: "file" }] as const)
    assert.throws(() => prepareWork({ project }, change), /patch trial.*scripts\.test/)
  assert.equal(planWork({ project }).source.commit, compatible)
  assert.deepEqual(trackedPatch(dir, source(dir, "HEAD")), patch)
  const other = commit()
  assert.throws(() => planWork({ project, against: base }), /candidate.*scripts\.test/)
  assert.throws(() => planWork({ project, ref: compatible, against: other }), /reference.*scripts\.test/)
  manifest(simple)
  assert.throws(() => prepareWork({ project }, "tracked"), /reference.*scripts\.test/)
})

test("missing and invalid package scripts block work without disclosing their text", gitOnly, () => {
  const project = "unreadable"
  const { dir, file, commit } = checkout(project)
  writeFileSync(file, "{private-note")
  commit()
  assert.throws(() => planWork({ project }), (error: Error) => {
    assert.match(error.message, /package\.json is invalid/)
    assert.doesNotMatch(error.message, /private-note/)
    return true
  })
  writeFileSync(file, "{}")
  commit()
  assert.throws(() => planWork({ project }), /scripts\.test is missing or invalid/)
  git(dir, "rm", "-q", "package.json")
  commit()
  assert.throws(() => planWork({ project }), /package\.json is missing/)
})

test("custom, bundled and older profiles keep their original commands", linux, () => {
  const project = "legacy"
  const { dir, manifest, commit, original } = checkout(project)
  const custom = inspectProject(dir, { id: "custom", profile: original.profile }).project
  assert.equal(custom.detectedScripts, undefined)
  installProject(custom)
  installProject({ ...original, detectedScripts: undefined }, true)
  manifest({ ...simple, posttest: "node after.mjs" })
  const head = commit()
  assert.equal(planWork({ project: "custom" }).source.commit, head)
  assert.equal(planWork({ project }).source.commit, head)
  const legacy = projectDoctor(project).projects[0]!
  assert.equal(legacy.available, true)
  assert.ok("note" in legacy && legacy.note)
  assert.match(legacy.note, /detected automatically.*--replace/)

  const builtIn = checkout("bundled", simple, "qa-workbench")
  assert.equal(builtIn.original.recipe, "workbench")
  assert.equal(builtIn.original.detectedScripts, undefined)
  builtIn.manifest({ test: "different" })
  const updated = builtIn.commit()
  assert.equal(planWork({ project: "bundled" }).source.commit, updated)
})
