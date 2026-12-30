import "./support.ts"
import { invoice } from "./work-invoice.ts"
import { register } from "./verify-fixture.ts"
import { linux } from "./work-fixture.ts"
import { test } from "node:test"
import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { join } from "node:path"
import { root } from "../src/local.ts"
import { latestRecords } from "../src/verify/records.ts"
import { assign, openRequests } from "../src/work/requests.ts"
import { recent, work } from "../src/work/store.ts"

function run(status: number, args: string[], input = "") {
  const cmd = spawnSync(process.execPath, [join(root, "src/cli.ts"), ...args], {
    encoding: "utf8",
    input,
    timeout: 30000,
  })
  assert.equal(cmd.status, status, cmd.stderr + cmd.stdout.slice(0, 800))
  return cmd.stdout || cmd.stderr
}
const options = { ...linux, timeout: 60000 }
test(
  "a missing criterion has a one-line reviewed correction that retains the original scope",
  options,
  () => {
    const project = "assignment"
    const { good, bad } = invoice(project)
    const criteria = [{ text: "The invoice exists", checks: ["smoke"] }, { text: "Tax" }, { text: "Total" }]
    const request = { project, ref: good, checks: ["smoke"], criteria, budget: 64 }
    const text = run(
      2,
      ["verify", "--file", "-", "--brief"],
      JSON.stringify({ format: "qa.verify/v1", projects: [request] }),
    )
    const earlier = latestRecords()[0]!.id
    const original = recent(project)[0]!.id
    assert.ok(text.includes("qa work revise " + original + " --assign 2=CHECK --plan"))
    assert.ok(text.includes("qa project show " + project))
    assert.doesNotMatch(text, /qa verify --repeat/)
    const command = ["work", "revise", original, "--assign"]
    const one = "2=amounts/tax",
      both = one + ",3=amounts/total,3=smoke"
    const half = JSON.parse(run(0, [...command, one, "--plan"]))
    assert.deepEqual(half.gaps, ["Total"])
    assert.match(run(2, [...command, both, "--expect", half.stamp]), /changed/)
    assert.match(run(2, [...command, both, "--file", "-", "--plan"]), /either --assign/)
    assert.match(run(2, [...command, "2=amounts/unknown", "--plan"]), /registered case/)
    assert.match(run(2, [...command, "2=missing", "--plan"]), /registered checks/)
    for (const entry of ["0=smoke", "01=smoke", "02=smoke", "1=", "12=smoke", "2 =smoke", "1=smoke"])
      assert.throws(() => assign(original, [entry]), /numbered criteria|No criterion|already assigned/)
    assert.equal(recent(project).length, 1)
    const full = JSON.parse(run(0, [...command, both, "--plan"]))
    assert.equal(full.source.commit, good)
    assert.notEqual(full.source.commit, bad)
    assert.equal(full.order.budget, 64)
    assert.deepEqual(full.order.criteria, [
      criteria[0],
      { text: "Tax", checks: ["amounts/tax"] },
      { text: "Total", checks: ["amounts/total", "smoke"] },
    ])
    const done = JSON.parse(run(0, [...command, both, "--expect", full.stamp, "--summary"]))
    assert.equal(done.verdict, "pass")
    assert.equal(done.previous, original)
    assert.equal(done.request, original)
    assert.deepEqual(
      done.criteria.map((c: { outcome: string }) => c.outcome),
      ["pass", "pass", "pass"],
    )
    assert.equal(openRequests(project).length, 0)
    assert.deepEqual(work(original).plan.order.criteria, criteria)
    assert.match(run(2, [...command, one, "--plan"]), /newer follow-up/)
    const old = run(2, ["verify", "--result", earlier, "--brief"])
    assert.match(old, /Latest linked request · pass/)
    assert.doesNotMatch(old, /qa work revise /)
    assert.equal(recent(project).length, 2)
  },
)

test("an empty challenge recommends getting a control before repeating the same checks", options, () => {
  register("nocontrol")
  const text = run(3, ["verify", "nocontrol", "--challenge", "--brief"])
  assert.match(text, /No deliberate faults registered/)
  assert.match(text, /Install a reviewed profile with controls/)
  assert.match(text, /qa verify --repeat [a-f0-9-]+ --add-controls --plan/)
  assert.doesNotMatch(text, /--repeat [a-f0-9-]+ --plan|Inspect the deliberate faults/)
})
