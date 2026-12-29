import { temp } from "./support.ts"
import { directory, git, gitOnly, linux } from "./work-fixture.ts"
import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { test } from "node:test"
import { unzipSync } from "fflate"
import { dataDir, init, root } from "../src/local.ts"
import { evidenceDir } from "../src/work/artifacts.ts"
import { submit } from "../src/work/dispatch.ts"
import { exportBundle } from "../src/work/export.ts"
import { draft, readBrief } from "../src/work/intake.ts"
import { installProject, inspectProject, planWork, recipes } from "../src/work/projects.ts"
import { recent, work } from "../src/work/store.ts"

function checkout(id: string, profile: unknown) {
  const dir = directory()
  git(dir, "init", "-q")
  writeFileSync(join(dir, "notes.md"), "# Trial\n")
  git(dir, "add", ".")
  git(dir, "commit", "-qm", "Source")
  installProject(inspectProject(dir, { profile, id }).project)
  return dir
}
const load = (recipe: string) => JSON.parse(readFileSync(join(recipes, recipe, "project.json"), "utf8"))
const week =
  "# Weekly time report\n\nAcceptance criteria\n- Next period should advance to the next week with a tap, without downloading a report.\n- An overnight session is clipped at midnight in the weekly report, but both CSV downloads keep the whole session.\n- Verify Android notifications on a phone."

test("intake recognizes ticket headings, numbered items, ACs and plain text without silently dropping repeats", () => {
  assert.deepEqual(
    readBrief(
      "## Kalender\nAkzeptanzkriterien:\n1. Woche wechseln\n2) Aufgabe kopieren\n   und wieder öffnen.",
    ).clauses,
    ["Woche wechseln", "Aufgabe kopieren und wieder öffnen."],
  )
  assert.deepEqual(
    readBrief("**Critères d’acceptation**\n- [ ] Choisir\n* [x] Confirmer\nFinalement, vérifier le solde.")
      .clauses,
    ["Choisir", "Confirmer", "Finalement, vérifier le solde."],
  )
  assert.deepEqual(readBrief("Story\nAC1. Pick\n**AC-2:** Pick\n3) Submit").clauses, [
    "Pick",
    "Pick",
    "Submit",
  ])
  assert.deepEqual(readBrief("Check a form\non two devices.").clauses, ["Check a form on two devices."])
  assert.deepEqual(readBrief("# Private brief\nNo scanner needed").clauses, ["No scanner needed"])
  assert.deepEqual(
    readBrief("Acceptance criteria\n- Given this condition\n- When prompted\n- Optional input").clauses,
    ["Given this condition", "When prompted", "Optional input"],
  )
  for (const s of ["", "Acceptance criteria", "x".repeat(1001), "- Done\n".repeat(41), "a\0b"])
    assert.throws(() => readBrief(s))
})

test("suggestions select relevant default checks without claiming text coverage", gitOnly, () => {
  checkout("time", load("timekeeper"))
  const value = draft({ project: "time", brief: week })
  assert.equal(value.order.title, "Weekly time report")
  assert.equal(value.order.brief, week)
  assert.deepEqual(value.order.checks?.sort(), ["download", "navigation", "reports"])
  assert.equal(value.mappings.length, 3)
  assert.equal(value.mappings[0]?.suggestions[0]?.link, "navigation")
  assert.ok(value.mappings[1]?.suggestions.some((s) => s.link === "download"))
  assert.deepEqual(value.mappings[2]?.suggestions, [])
  assert.equal(planWork(value.order).gaps.length, 3)
  const title = load("timekeeper").checks[1].cases[2].title
  const exact = draft({ project: "time", brief: "- " + title })
  assert.deepEqual(exact.order.criteria, [{ text: title, checks: ["reports/midnight"] }])
  assert.equal(exact.mappings[0]?.basis, "title")
  const german =
    "## Kalender\nAkzeptanzkriterien\n- Aufgaben aus der Vorwoche in die neue Woche übernehmen\n- [identity] Person nach Neuladen behalten"
  checkout("family", load("planner"))
  const plan = draft({ project: "family", brief: german })
  assert.equal(plan.mappings[0]?.suggestions[0]?.link, "carry")
  assert.deepEqual(plan.order.checks, ["carry", "identity"])
  const two = draft({ project: "time", brief: "[qa:reports/midnight, download] Weekly reports with CSV" })
  assert.deepEqual(two.order.criteria, [
    { text: "Weekly reports with CSV", checks: ["reports/midnight", "download"] },
  ])
  assert.deepEqual(planWork(two.order).gaps, [])
  const unsupported = draft({
    project: "time",
    brief: "Verify the Android notification updates on the phone",
  })
  assert.equal(planWork(unsupported.order).gaps.length, 1)
  assert.throws(() => draft({ project: "time", brief: "[qa:absent] typo" }), /registered/)
  assert.throws(() => draft({ project: "time", brief: "[reports/none] typo" }), /registered/)
  assert.throws(() => draft({ project: "time", brief: "Run", command: ["true"] }))
  assert.throws(() => planWork({ project: "time", brief: week }))
  assert.equal(existsSync(join(dataDir, "work")), false)
})

const profile = {
  format: "qa.project/v1",
  name: "Draft",
  checks: [
    { id: "verify", title: "A note exists", command: ["test", "-s", "notes.md"], report: "exit" },
    { id: "formats", title: "Markdown heading", command: ["grep", "-q", "^#", "notes.md"], report: "exit" },
  ],
}
test("a second explicit link survives a new line, indentation and an additional heading", linux, async () => {
  init()
  checkout("explicit", {
    ...profile,
    checks: [profile.checks[0], { id: "rules", title: "Rules", report: "exit", command: ["false"] }],
  })
  for (const brief of [
    "[verify] File exists\n[rules] Rules must work",
    "- [verify] File exists\n  [rules] Rules must work",
    "# Contract\n- [rules] Rules must work\nAdditional acceptance criterion:\n- [verify] File exists",
  ]) {
    const { order } = draft({ project: "explicit", brief })
    assert.equal(order.criteria?.length, 2)
    assert.deepEqual(order.checks?.toSorted(), ["rules", "verify"])
    const measured = await submit(order, undefined, true)
    assert.equal(measured.verdict, "fail")
    assert.equal(measured.results.find((c) => c.id === "rules")?.outcome, "fail")
  }
  assert.throws(() => draft({ project: "explicit", brief: "[verify] File [rules] Rules" }), /own line/)
})
function cli(input: string, ...args: string[]) {
  const proc = spawnSync(
    process.execPath,
    [join(root, "src/cli.ts"), "work", ...args, "--requirement", "-", "--json"],
    {
      cwd: temp,
      env: { PATH: process.env.PATH, HOME: temp, QA_WORKBENCH_HOME: temp },
      timeout: 20000,
      input,
      encoding: "utf8",
    },
  )
  return { exit: proc.status, data: JSON.parse(proc.stdout) }
}

test(
  "plain text works end to end through stdin and explicit mappings without exporting the story body",
  linux,
  () => {
    checkout("note", profile)
    const brief =
      "PRIVATE BACKGROUND 47\n- PRIVATE BACKGROUND ITEM\nAcceptance criteria\n- [verify,formats] A note has content and a heading\n- Check its print layout"
    const preview = cli(brief, "draft", "note")
    assert.equal(preview.exit, 0)
    assert.equal(preview.data.order.brief, brief)
    assert.deepEqual(cli(brief, "plan", "note").data.gaps, ["Check its print layout"])
    assert.equal(recent("note").length, 0)
    const result = cli(brief, "run", "note", "--summary")
    assert.equal(result.exit, 2)
    assert.deepEqual(
      result.data.criteria.map((c: any) => c.outcome),
      ["pass", "inconclusive"],
    )
    const saved = work(result.data.id)
    assert.equal(saved.plan.order.brief, brief)
    assert.doesNotMatch(JSON.stringify(result.data), /PRIVATE BACKGROUND/)
    for (const bytes of Object.values(unzipSync(exportBundle(saved))))
      assert.doesNotMatch(Buffer.from(bytes).toString(), /PRIVATE BACKGROUND/)
    const pass = cli("- [formats] Confirm a title", "run", "note", "--summary")
    assert.equal(pass.exit, 0)
    assert.equal(pass.data.verdict, "pass")
  },
)

test(
  "reuse only an identical request's verified mapping within its original project and profile",
  linux,
  async () => {
    init()
    const dir = checkout("prior", profile)
    const brief = "# Notes\n- A saved note has a title"
    const ask = () => draft({ project: "prior", brief })
    const request = ask()
    assert.equal(request.mappings[0]?.basis, "unmapped")
    const evidence = await submit(
      { ...request.order, criteria: [{ text: request.mappings[0]!.text, checks: ["formats"] }] },
      undefined,
      true,
    )
    assert.equal(evidence.verdict, "pass")
    const reused = ask()
    assert.equal(reused.mappings[0]?.basis, "previous")
    assert.equal(reused.mappings[0]?.previous, evidence.id)
    assert.deepEqual(reused.order.criteria?.[0]?.checks, ["formats"])
    assert.equal(
      draft({ project: "prior", brief: brief.replace("Notes", "Charts") }).mappings[0]?.basis,
      "unmapped",
    )
    installProject(
      inspectProject(dir, { id: "prior", profile: { ...profile, name: "New profile" } }).project,
      true,
    )
    assert.equal(ask().mappings[0]?.basis, "unmapped")
    installProject(inspectProject(dir, { id: "prior", profile }).project, true)
    rmSync(evidenceDir(evidence.id), { force: true, recursive: true })
    assert.equal(ask().mappings[0]?.basis, "unmapped")
  },
)

test(
  "reusing a verified brief keeps additional assignments on an exact title and an explicit link",
  linux,
  async () => {
    init()
    for (const [id, brief] of [
      ["headings", "A note exists"],
      ["explicit-note", "[verify] Note present"],
    ] as const) {
      const dir = checkout(id, profile)
      const ask = () => draft({ project: id, brief })
      const first = ask()
      const criteria = first.order.criteria!.map((c) => ({ ...c, checks: ["verify", "formats"] }))
      const initial = await submit({ ...first.order, criteria }, undefined, true)
      assert.equal(initial.verdict, "pass")
      writeFileSync(join(dir, "notes.md"), "non-heading")
      git(dir, "commit", "-am", "Lose heading")
      const repeat = ask()
      assert.deepEqual(repeat.order.criteria, criteria)
      assert.deepEqual(repeat.order.checks, ["verify", "formats"])
      const result = await submit(repeat.order, undefined, true)
      assert.equal(result.verdict, "fail")
      assert.equal(result.results.find((r) => r.id === "formats")?.outcome, "fail")
    }
  },
)
