import "./support.ts"
import { spawnSync } from "node:child_process"
import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { join } from "node:path"
import { test } from "node:test"
import { recipes } from "../src/work/projects.ts"
import { judge } from "../src/work/reports.ts"
import { profileSchema } from "../src/work/types.ts"

const folder = join(recipes, "md-search")
const read = (name: string) => JSON.parse(readFileSync(join(folder, name + ".json"), "utf8"))
const native = profileSchema.parse(read("project")).checks.find((c) => c.id === "native")!
const canRun = spawnSync("python3", ["--version"]).status === 0

test("the native Bun test selection, file minimums and grouped case count agree", () => {
  const paths = native.command.slice(4).map((s) => s.split("="))
  const tests = read("changes").suites.find((s: { check: string }) => s.check === native.id).tests
  assert.deepEqual(
    tests,
    paths.map(([name]) => name),
  )
  assert.equal(tests.length, 37)
  assert.equal(paths.reduce((n, [, minimum]) => n + Number(minimum), 0) - 2, native.minimum)
  assert.ok(!tests.includes("src/embedding/local.test.ts"))
  assert.ok(!tests.includes("src/reranker/local.test.ts"))
})

const sample = String.raw`
import runpy,sys,time,copy
from xml.etree import ElementTree as ET
native=runpy.run_path(sys.argv[1])
file="src/example.test.ts"
result=ET.fromstring('''<testsuites name="bun test" tests="1" failures="0" assertions="1" skipped="0">
<testsuite name="src/example.test.ts" file="src/example.test.ts" tests="1" failures="0" assertions="1" skipped="0">
<testsuite name="Example" file="src/example.test.ts" tests="1" failures="0" assertions="1" skipped="0">
<testcase file="src/example.test.ts" name="check # example" assertions="1"/>
</testsuite></testsuite></testsuites>''')
case=result[0][0][0]
mode=sys.argv[2]
status=0
def update(name,value):
 for suite in [result,result[0],result[0][0]]:suite.set(name,str(value))
if mode=="fail":
 status=1
 update("failures",1)
 ET.SubElement(case,"failure")
elif mode=="skip":
 update("skipped",1)
 ET.SubElement(case,"skipped")
elif mode=="status":
 status=1
elif mode=="partial":
 result[0][0].set("tests","2")
elif mode=="duplicate" or mode=="pair":
 result[0][0].append(copy.deepcopy(case))
 update("tests",2)
 update("assertions",2)
 if mode=="pair":
  native["PAIRS"].add((file,"Example","check # example"))
elif mode=="mismatch":
 case.set("file","new.test.ts")
elif mode=="error":
 ET.SubElement(case,"error")
data=ET.tostring(result)
if mode=="truncated":data=data[:-10]
selected={file:2 if mode=="minimum" else 1}
if mode=="missing": selected["missing"]=1
counts,rows=native["read_report"](data,selected,status)
native["tap"](rows,time.monotonic())
`

test(
  "Bun's complete name tree feeds the existing TAP checks, including explicit skips and grouped cases",
  { skip: !canRun },
  () => {
    const run = (mode: string) =>
      spawnSync("python3", ["-I", "-B", "-c", sample, join(folder, "native.py"), mode], {
        encoding: "utf8",
        timeout: 5000,
      })
    for (const mode of [
      "status",
      "partial",
      "duplicate",
      "truncated",
      "mismatch",
      "error",
      "minimum",
      "missing",
    ]) {
      const child = run(mode)
      assert.equal(child.status, 1, mode)
      assert.equal(child.stdout, "")
    }
    for (const [mode, expected] of [
      ["pass", "pass"],
      ["skip", "inconclusive"],
      ["fail", "fail"],
      ["pair", "pass"],
    ] as const) {
      const child = run(mode)
      assert.equal(child.status, 0, child.stderr)
      const result = judge(
        { report: "tap" },
        mode === "fail" ? 1 : 0,
        child.stdout,
        "",
        "src/example.test.ts > Example > check # example" + (mode === "pair" ? " [2 examples]" : ""),
      )
      assert.equal(result.outcome, expected, result.reason)
      if (mode !== "skip") assert.equal(result.tests?.expected, expected)
      assert.ok(result.tests?.namesHash)
    }
  },
)
