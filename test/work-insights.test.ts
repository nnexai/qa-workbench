import "./support.ts"
import { git, linux } from "./work-fixture.ts"
import { register } from "./verify-fixture.ts"
import assert from "node:assert/strict"
import { readFileSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { test } from "node:test"
import { submit } from "../src/work/dispatch.ts"
import { board } from "../src/work/insights.ts"
import { installProject, project } from "../src/work/projects.ts"
import { deleteWork } from "../src/work/store.ts"
import { sweep } from "../src/work/sweep.ts"

function fixture(id: string) {
  const repo = register(id, "no")
  const p = project(id)
  p.profile.defaults = ["file"]
  installProject(p, true)
  const status = () => board().projects.find((t) => t.id === id)!
  const measure = (check = "persist") =>
    submit({ project: id, checks: [check], confirm: false }, undefined, true)
  return { ...repo, status, measure }
}

test("a renamed green optional test still needs attention after the next commit", linux, async () => {
  const id = "renamed"
  const { dir, commit, status, measure } = fixture(id)
  const failure = await measure()
  assert.equal(failure.verdict, "fail")
  const path = join(dir, "probe.mjs")
  const original = readFileSync(path, "utf8")
  writeFileSync(path, original.replace("The reviewer <can> save", "A different contract"))
  commit("yes")
  const replacement = await measure()
  assert.equal(replacement.verdict, "pass")
  assert.equal(status().checks.find((c) => c.id === "persist")?.outcome, "review")
  commit("yes ")
  await measure("file")
  assert.equal(status().defaultVerdict, "pass")
  assert.equal(status().verdict, "review")
  assert.deepEqual(status().attention, ["persist"])
  const lesson = status().checks.find((c) => c.id === "persist")?.lesson
  assert.equal(lesson?.kind, "stale")
  assert.deepEqual(lesson?.references, [replacement.id, failure.id])
  const plan = await sweep({ projects: [id], mode: "attention", plan: true }, false)
  assert.deepEqual(plan.plans[0]?.checks, ["persist"])
  writeFileSync(path, original)
  commit("yes  ")
  await measure()
  commit("yes   ")
  await measure("file")
  assert.equal(status().verdict, "pass")
  assert.deepEqual(status().attention, [])
})

test("a matching fix must be on the path to the unmeasured Git tip", linux, async () => {
  const { dir, base, commit, status, measure } = fixture("branch")
  assert.equal((await measure()).verdict, "fail")
  commit("yes")
  assert.equal((await measure()).verdict, "pass")
  git(dir, "checkout", "-q", "--detach", base)
  commit("yes ")
  await measure("file")
  assert.equal(status().verdict, "review")
  assert.deepEqual(status().attention, ["persist"])
  await measure()
  commit("yes  ")
  await measure("file")
  assert.equal(status().verdict, "pass")
})

test("a retained optional failure still needs a recheck after its report is removed", linux, async () => {
  const { commit, status, measure } = fixture("withdrawn-optional")
  const failure = await measure()
  await measure("file")
  deleteWork(failure.id)
  assert.equal(status().verdict, "review")
  assert.deepEqual(status().attention, ["persist"])
  const issue = status().checks.find((c) => c.id === "persist")!
  assert.deepEqual(issue.lesson?.references, [])
  assert.equal(issue.earlier, undefined)
  commit("yes")
  await measure("file")
  assert.deepEqual(status().attention, ["persist"])
  await measure()
  assert.equal(status().verdict, "pass")
})
