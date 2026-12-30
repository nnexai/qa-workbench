import "./support.ts"
import { writeFileSync } from "node:fs"
import { join } from "node:path"
import { init } from "../src/local.ts"
import { inspectProject, installProject } from "../src/work/projects.ts"
import { directory, git } from "./work-fixture.ts"

init()
export function invoice(project: string) {
  const dir = directory()
  git(dir, "init", "-q")
  writeFileSync(
    join(dir, "invoice.test.mjs"),
    `import test from "node:test"
import assert from "node:assert/strict"
import {readFileSync} from "node:fs"
const actual=JSON.parse(readFileSync("invoice.json"))
for (const [name, expected] of Object.entries({total:2500,tax:250,refund:-2500,currency:"EUR"}))
  test(name, () => assert.equal(actual[name],expected))
`,
  )
  function change(total: number, tax: number, refund: number) {
    writeFileSync(join(dir, "invoice.json"), JSON.stringify({ total, tax, refund, currency: "EUR" }) + "\n")
  }
  function commit(message: string) {
    git(dir, "add", ".")
    git(dir, "commit", "-qm", message)
    return git(dir, "rev-parse", "HEAD")
  }
  const fix = () => change(2500, 250, -2500)
  const partial = () => change(2500, 500, 2500)
  fix()
  const good = commit("Original invoice")
  change(2250, 500, -2500)
  const bad = commit("Two mistakes")
  const profile = {
    format: "qa.project/v1",
    name: "Invoices",
    defaults: ["smoke"],
    checks: [
      { id: "smoke", title: "Invoice exists", report: "exit", command: ["test", "-s", "invoice.json"] },
      {
        id: "amounts",
        title: "Invoice amounts",
        report: "tap",
        command: ["node", "--test", "--test-reporter=tap", "invoice.test.mjs"],
        cases: ["total", "tax", "refund", "currency"].map((id) => ({ id, title: "Correct " + id, test: id })),
      },
    ],
  }
  installProject(inspectProject(dir, { id: project, profile }).project)
  const order = {
    project,
    against: good,
    checks: ["smoke", "amounts"],
    budget: 95,
    brief: "# Invoice\n- Correct tax\n- Correct total",
    criteria: [
      { text: "Correct tax", checks: ["amounts/tax"] },
      { text: "Correct total", checks: ["amounts/total"] },
    ],
  }
  return { dir, good, bad, order, partial, fix, change, commit }
}
