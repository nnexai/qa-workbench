import "./support.ts"
import { directory, git, gitOnly } from "./work-fixture.ts"
import assert from "node:assert/strict"
import { readFileSync, readdirSync, symlinkSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { test } from "node:test"
import { controlPatch, trackedFile, withPatch } from "../src/work/git.ts"
import { fingerprint, inspectProject, projectInfo, recipes } from "../src/work/projects.ts"
import { judge } from "../src/work/reports.ts"
import { profileSchema } from "../src/work/types.ts"

const control = {
  id: "wrong-total",
  title: "Count one extra",
  check: "suite",
  path: "test.js",
  before: "a+b",
  after: "$&+1",
  failure: "correct result",
}
const recipe = {
  format: "qa.project/v1",
  name: "Control",
  checks: [{ id: "suite", report: "tap", title: "Calculate totals", command: ["node", "--test"] }],
}

test("all built-in controls have distinct IDs and an existing named-test runner", () => {
  const read = (name: string, file: string) => JSON.parse(readFileSync(join(recipes, name, file), "utf8"))
  for (const name of readdirSync(recipes, { withFileTypes: true })
    .filter((d) => d.isDirectory())
    .map((d) => d.name)) {
    const controls = read(name, "controls.json")
    profileSchema.parse({ ...read(name, "project.json"), controls })
  }
  for (const controls of [
    [control, control],
    [{ ...control, after: control.before }],
    [{ ...control, before: "" }],
    [{ ...control, path: "../other.js" }],
    [{ ...control, after: "two\nlines" }],
    [{ ...control, check: "unknown" }],
    [{ ...control, command: ["true"] }],
  ])
    assert.throws(() => profileSchema.parse({ ...recipe, controls }))
  assert.throws(() =>
    profileSchema.parse({
      ...recipe,
      checks: [{ ...recipe.checks[0], report: "exit" }],
      controls: [control],
    }),
  )
})

test(
  "one literal replacement in a private Git index preserves line endings and ignores checkout edits",
  gitOnly,
  () => {
    const root = directory()
    git(root, "init", "-q")
    for (const code of ["a+b", "å 😀\r\na+b\r\n", "α\nβ\nγ\nδ\nε\nζ\nreturn a+b;", "\nreturn a+b;\nlast\n"]) {
      writeFileSync(join(root, control.path), code)
      git(root, "add", ".")
      git(root, "commit", "-qm", "Pin")
      const commit = git(root, "rev-parse", "HEAD")
      writeFileSync(join(root, control.path), "private edit")
      const { bytes } = controlPatch(root, commit, control)
      withPatch(root, commit, bytes, (repo, tree, count) => {
        assert.equal(count, 1)
        assert.equal(
          trackedFile(repo, tree, control.path)?.toString(),
          code.replace(control.before, () => control.after),
        )
      })
      assert.equal(readFileSync(join(root, control.path), "utf8"), "private edit")
    }
    const install = (controls?: unknown[]) =>
      inspectProject(root, { profile: { ...recipe, controls } }).project
    const p = install([control])
    assert.equal(fingerprint(install()), fingerprint(p))
    assert.doesNotMatch(JSON.stringify(projectInfo(p)), /a\+b|\$&\+1/)
    symlinkSync("test.js", join(root, "link.js"))
    writeFileSync(join(root, control.path), "aaa")
    git(root, "add", ".")
    git(root, "commit", "-qm", "Ambiguity")
    const commit = git(root, "rev-parse", "HEAD")
    for (const before of ["aa", "missing"])
      assert.throws(() => controlPatch(root, commit, { ...control, before }), /missing or ambiguous/)
    assert.throws(
      () => controlPatch(root, commit, { ...control, path: "link.js", before: "test" }),
      /regular/,
    )
  },
)

test("a control matches the actual case path even when display labels look identical", () => {
  const report = [
    "TAP version 13",
    "ok 1 - cart > saves",
    "    not ok 1 - saves",
    "    1..1",
    "not ok 2 - cart",
    "  ---",
    "  type: 'suite'",
    "  ...",
    "1..2",
    "# tests 2",
    "# suites 1",
    "# pass 1",
    "# fail 1",
    "# cancelled 0",
    "# skipped 0",
    "# todo 0",
    "# duration_ms 2",
    "",
  ].join("\n")
  const read = (name: string | string[]) => judge({ report: "tap" }, 1, report, "", name).tests
  assert.deepEqual(read("cart > saves")?.failures, ["cart > saves"])
  assert.equal(read("cart > saves")?.expected, "pass")
  assert.equal(read(["cart", "saves"])?.expected, "fail")
  assert.equal(read("saves")?.expected, "inconclusive")
})
