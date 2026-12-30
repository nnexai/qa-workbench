import "./support.ts"
import { directory, git, linux } from "./work-fixture.ts"
import assert from "node:assert/strict"
import { mkdirSync, readFileSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { test } from "node:test"
import { pathToFileURL } from "node:url"
import { init, root } from "../src/local.ts"
import { auditEvidence, evidence } from "../src/work/artifacts.ts"
import { submit } from "../src/work/dispatch.ts"
import { inspectProject, installProject } from "../src/work/projects.ts"

init()
const fixtures = join(root, "examples/replay/onlink")
const { default: report, checked } = await import(pathToFileURL(join(fixtures, "worlds.mjs")).href)
const door = ["knock-knock-320", "knock-knock-390", "knock-knock-1440"]
const line = ["somebody-on-your-line-390", "somebody-on-your-line-1440", "nobody-home"]
const phone = [
  "ring-for-a-stranger",
  "ring-the-wheelhouse",
  "ring-on-a-small-phone",
  "find-the-phone-320",
  "find-the-phone-1440",
]
const id = (n: number) => n.toString(16).padStart(8, "0") + "-0000-4000-8000-000000000000"

test("the Onlink reporter pairs late diagnostics with the right file, width and failed test", async () => {
  const events = []
  const a = { file: "/work/test/network-next-door.e2e.mjs", line: 12, nesting: 0 }
  const b = { file: "/work/test/network-overdub.e2e.mjs", line: 20, nesting: 0 }
  for (let i = 0; i < 3; i++)
    events.push(
      { type: "test:pass", data: { ...a, name: door[i] } },
      { type: i === 1 ? "test:fail" : "test:pass", data: { ...b, name: line[i] } },
      { type: "test:diagnostic", data: { ...b, message: "world · " + id(i + 4) } },
      { type: "test:diagnostic", data: { ...a, message: "world · " + id(i + 1) } },
    )
  const c = { file: "/work/test/network-extension.e2e.mjs", line: 61, nesting: 0 }
  for (const [i, name] of phone.entries())
    events.push(
      { type: i === 1 ? "test:fail" : "test:pass", data: { ...c, name } },
      { type: "test:diagnostic", data: { ...c, message: "world · " + id(i + 7) } },
    )
  const worlds = Object.fromEntries([...door, ...line, ...phone].map((name, i) => [name, id(i + 1)]))
  assert.equal((await report(events).next()).value, JSON.stringify(worlds) + "\n")
  await assert.rejects(report(events.slice(0, -1)).next(), /Missing or invalid/)
  await assert.rejects(report([...events, events.at(-1)]).next(), /Ambiguous/)
  assert.throws(() => checked({ ...worlds, "nobody-home": "invalid" }), /invalid/)
  assert.throws(() => checked({ ...worlds, untracked: id(7) }), /11 Onlink/)
})

// Exercise the actual opt-in fixture with three synthetic files and no browser
// dependency. The reference revision deliberately rejects every opening.
test(
  "invalid opening conditions block the Onlink test body instead of choosing another world",
  linux,
  async () => {
    const dir = directory()
    git(dir, "init", "-q")
    mkdirSync(join(dir, "test"))
    writeFileSync(join(dir, "eastport-adapter.mjs"), "export const loadWorld = world => world")
    writeFileSync(join(dir, "test/eastport-lab.mjs"), "export const rehearse = (world, options) => options")
    for (const [file, names] of [
      ["next-door", door],
      ["overdub", line],
      ["extension", phone],
    ] as const) {
      writeFileSync(
        join(dir, "test/network-" + file + ".e2e.mjs"),
        `
      import test from "node:test"
      import { writeFileSync } from "node:fs"
      for (const name of ${JSON.stringify(names)}) test(name, t => {
        if (process.env.QA_REPLAY_INPUT) writeFileSync("/proofs/unexpected.txt", name)
        t.diagnostic("world · " + (process.env.ONLINK_WORLD || "${id(4)}"))
      })
    `,
      )
    }
    const selector = join(dir, "test/eastport-worlds.mjs")
    writeFileSync(selector, "export const postsAreUp = () => false")
    git(dir, "add", ".")
    git(dir, "commit", "-qm", "closed")
    const base = git(dir, "rev-parse", "HEAD")
    writeFileSync(selector, "export const postsAreUp = () => true")
    git(dir, "commit", "-qam", "open")
    const profile = JSON.parse(readFileSync(join(fixtures, "project.json"), "utf8"))
    delete profile.nodeMajor
    delete profile.checks[0].browser
    const project = "world-precondition"
    installProject(inspectProject(dir, { id: project, profile, fixtures }).project)
    const w = await submit({ project, against: base }, undefined, true)
    const r = w.results[0]!
    assert.equal(r.attempts[0]!.tests?.passed, 11)
    assert.ok(r.attempts[0]!.replay)
    assert.equal(w.verdict, "inconclusive")
    assert.equal(r.comparison, "uncertain")
    const ref = r.attempts[1]!
    const stdout = ref.artifacts.findIndex((f) => f.name === "stdout.log")
    assert.match(
      evidence(w.id, ref, stdout).toString(),
      /recorded world no longer meets the opening conditions/,
    )
    assert.ok(!ref.artifacts.some((f) => f.name === "unexpected.txt"))
    assert.ok(!ref.replay)
    assert.ok(auditEvidence(w).intact)
  },
)
