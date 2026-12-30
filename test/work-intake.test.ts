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

test(
  "an inline first criterion keeps its assignment, context and order across heading formats",
  gitOnly,
  () => {
    checkout("inline", load("planner"))
    for (const prefix of [
      "Acceptance criteria:",
      "### **Acceptance checks:**",
      "## **Acceptance criteria**: - [ ]",
      "__Akzeptanzkriterien:__ 1.",
      "Critères d’acceptation : **AC1:**",
      "Critères d'acceptation：**AC-1**:",
    ]) {
      const brief =
        "# Week\n" + prefix + " [identity] Keep the identity\n   after reload\n- [carry] Carry over"
      const value = draft({ project: "inline", brief })
      assert.equal(value.order.title, "Week")
      assert.deepEqual(
        value.order.criteria,
        [
          { text: "Keep the identity after reload", checks: ["identity"] },
          { text: "Carry over", checks: ["carry"] },
        ],
        prefix,
      )
      assert.throws(
        () => planWork({ ...value.order, criteria: value.order.criteria!.slice(1) }),
        /every criterion/,
      )
    }
    const plain = draft({ project: "inline", brief: "Acceptance criteria: Keep the balance\n- [carry] Copy" })
    assert.equal(plain.mappings[0]!.basis, "unmapped")
    assert.equal(planWork(plain.order).gaps.length, 1)
    assert.deepEqual(readBrief("1. First\nAdditional acceptance criterion: Second").clauses, [
      "First",
      "Second",
    ])
    assert.deepEqual(readBrief("Acceptance criteria: **Keep** punctuation: +1").clauses, [
      "**Keep** punctuation: +1",
    ])
  },
)

test("an additive heading keeps the earlier list without promoting background prose", () => {
  const numbered = "# Release criteria\n1. Color contract\nAdditional acceptance criterion\n2. File exists"
  assert.deepEqual(readBrief(numbered).clauses, ["Color contract", "File exists"])
  const brief = `# Release criteria
The release is scheduled next month.
- [ ] Color contract
  at 320 pixels
This paragraph gives context.
  It continues here.
- [x] Test contrast
## **Additional acceptance criterion:**
2) File exists`
  assert.deepEqual(readBrief(brief).clauses, ["Color contract at 320 pixels", "Test contrast", "File exists"])
  assert.deepEqual(readBrief(brief.replace("Additional acceptance criterion", "Acceptance criteria")).clauses, [
    "File exists",
  ])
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
test("one final period can match a unique title without changing the saved words or merging collisions", gitOnly, () => {
  checkout("period", {
    ...profile,
    checks: [
      { ...profile.checks[0], title: "Keep 2.5 MB" },
      { ...profile.checks[1], title: "Print the heading." },
    ],
  })
  const ask = (brief: string) => draft({ project: "period", brief }).mappings[0]!
  for (const [text, link] of [["Keep 2.5 MB.", "verify"], ["Print the heading", "formats"]] as const) {
    const mapped = ask(text)
    assert.equal(mapped.basis, "title")
    assert.deepEqual(mapped.checks, [link])
    assert.equal(mapped.text, text)
  }
  for (const text of [
    "Keep 2.5 MB?", "Keep 2.5 MB!", "Keep 2.5 MB...", "Keep 25 MB.",
    "keep 2.5 MB.", "Do not keep 2.5 MB.", "Keep 2.5 MB. Prove it online.",
  ])
    assert.equal(ask(text).basis, "unmapped", text)
  checkout("collision", {
    ...profile,
    checks: profile.checks.map((c, i) => ({ ...c, title: i ? "Store one copy" : "Store one copy." })),
  })
  for (const brief of ["Store one copy", "Store one copy."]) {
    const mapping = draft({ project: "collision", brief }).mappings[0]!
    assert.equal(mapping.basis, "unmapped")
    assert.equal(mapping.checks, undefined)
  }
  assert.deepEqual(ask("[formats] Keep 2.5 MB.").checks, ["formats"])
})

test("six pasted tickets distinguish a measured assertion from a related check or unsupported request", gitOnly, () => {
  for (const id of ["factory", "onlink"]) checkout(id, load(id))
  const ticket = (project: string, brief: string) => {
    const { order, mappings } = draft({ project, brief })
    const plan = planWork(order)
    assert.equal(order.brief, brief)
    assert.deepEqual(mappings.map((m) => m.text), readBrief(brief).clauses)
    assert.deepEqual(plan.gaps, mappings.filter((m) => !m.checks).map((m) => m.text))
    return {
      links: mappings.map((m) => m.checks?.[0]),
      first: mappings.map((m) => m.suggestions[0]),
      plan,
    }
  }
  const agreement = ticket("factory", `# Check how a changed agreement affects earlier evidence in the Decision Desk.

## Acceptance criteria
- A later reply stops the previous assessment from counting as current proof.
- The updated evidence fits a phone screen.
- Readers can tell which agreement the displayed evidence belongs to.`)
  assert.deepEqual(agreement.links, ["acceptance/reply", undefined, undefined])

  const inverse = ticket("factory", `# Approve the December export
- The hosted CSV matches the downloaded CSV byte for byte.
- The dates in the downloaded CSV must be earliest first.
- On a 390 px screen the triage request is submitted automatically.`)
  assert.equal(inverse.plan.gaps.length, 3)
  assert.match(inverse.first[0]!.title, /Unverified/)
  assert.match(inverse.first[1]!.title, /reversed.*Failed/)
  assert.match(inverse.first[2]!.title, /unchecked.*before submission/)

  const report = ticket("factory", `# Recheck a partial Factory report
## Acceptance criteria
- Send only the omitted criterion back for recheck, keeping the failed dates and missing hosted comparison visible.
- A revised agreement clears the Desk's assessment while retaining the original evidence.
- A replay cannot reuse a reviewer's capture through an identical worker file.`)
  assert.deepEqual(report.links, [undefined, "lifecycle/revision", "lifecycle/replay"])
  assert.equal(report.first[0]?.link, "lifecycle/gap")

  const ferry = ticket("onlink", `# Publish the Westbay night ferry
- The Market Steps booth stays closed until publication.
- A stranger at the Meridian Hotel can dial through the booth without refreshing.
- Each operator receives 340 CR. The passenger gets no payment or private callback.`)
  assert.equal(ferry.plan.gaps.length, 3)
  assert(ferry.first.every((s) => s?.link === "ferry" && s.optional))
  assert(ferry.plan.omitted.includes("ferry"))

  const gift = ticket("onlink", `# Private board gift across a restart
- A bystander never sees the two private names or a new contact.
- Confirming the board charges the giver 180 CR once.
- After a server restart, the recipient fits it and uses both lines.`)
  assert.equal(gift.plan.gaps.length, 3)
  assert(gift.first.every((s) => s?.link === "gift" && !s.optional))
  assert.deepEqual(gift.plan.checks.map((c) => c.id), ["gift"])

  const screens = ticket("onlink", `# First contact on three screens
## Acceptance criteria
- [x] Exchange numbers on a 320 px screen
- [ ] Exchange numbers on a 390 px screen.
- [ ] Exchange numbers on a 1440 px screen
- [ ] TalkBack announces the incoming call on Android.`)
  assert.deepEqual(screens.links, ["neighbours/phone-small", "neighbours/phone", "neighbours/desktop", undefined])
  assert.equal(screens.first[3], undefined)
})

test("a failing requirement survives a new line, indentation and an additional heading", linux, async () => {
  init()
  checkout("explicit", {
    ...profile,
    checks: [profile.checks[0], { id: "rules", title: "Rules", report: "exit", command: ["false"] }],
  })
  for (const brief of [
    "[verify] File exists\n[rules] Rules must work",
    "- [verify] File exists\n  [rules] Rules must work",
    "# Contract\n- [rules] Rules must work\nAdditional acceptance criterion:\n- [verify] File exists",
    "# Release criteria\n1. Rules\nAdditional acceptance criterion\n2. A note exists",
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
