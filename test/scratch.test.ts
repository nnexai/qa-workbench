import "./support.ts"
import { test } from "node:test"
import assert from "node:assert/strict"
import { randomUUID } from "node:crypto"
import { join } from "node:path"
import { symlinkSync, statSync } from "node:fs"
import { init, configPath } from "../src/local.ts"
import { runScript, Scratch, runtimes, readScratch, scratchDir, scratchFiles } from "../src/scratch.ts"
import { scrubber, LimitReached } from "../src/pi.ts"
import type { Role } from "../src/model.ts"

init()
const hasPython = runtimes().includes("Python")
test("shared files are bounded, private and separate for each run", async () => {
  const scratch = new Scratch(scrubber({ name: "Sample Private" }))
  const id = randomUUID()
  scratch.attach(id)
  const run = (role: Role, name: string, args: unknown) =>
    scratch
      .tools(role, false)
      .find((t) => t.name === name)!
      .run(args)
  await run("planner", "qa_write", { name: "plan.txt", content: "Review Sample Private" })
  const out = (await run("executor", "qa_read", { name: "plan.txt" })) as { content: string }
  assert.equal(out.content, "Review [fixture name]")
  assert.equal(statSync(join(scratchDir(id), "plan.txt")).mode & 0o777, 0o600)
  const other = new Scratch(String)
  other.attach(randomUUID())
  assert.deepEqual(other.list(), [])
  assert(!scratch.tools("reviewer", false).some((t) => t.name === "qa_script"))
  assert.throws(() => scratch.write("../private", "test"))
  assert.throws(() => scratch.write("result.json", "untrusted"))
  assert.throws(() => scratch.write("invalid", "a\0b"))
  assert.throws(() => scratch.write("huge", "t".repeat(262145)))
  assert.throws(() => readScratch(id, "../run.json"))
  symlinkSync(configPath, join(scratchDir(id), "canary.txt"))
  assert(!scratchFiles(id).some((e) => e.name === "canary.txt"))
  assert.throws(() => readScratch(id, "canary.txt"))
})

test(
  "isolated Python receives only scratch data; regular text outputs and controlled calls return",
  { skip: !hasPython },
  async () => {
    const script = `import json, os, socket
import qa
assert "QA_WORKBENCH_HOME" not in os.environ
assert not os.path.exists("/private/unavailable.txt")
assert not os.access("/etc/passwd",os.R_OK)
try:
    s=socket.create_connection(("127.0.0.1",1),timeout=1)
    raise AssertionError("Unexpected network access")
except OSError:
    pass
data=json.load(open("data.json"))
assert qa.look()["field"]==1
result=qa.fill(ref=1,text=data["text"])
assert result["ok"] is True
qa.fill(ref=2,from_="first")
open("answer.json","w").write(json.dumps({"count":len(data["text"])}))
open("plan.json","w").write("untrusted")
os.symlink("data.json","link.txt")
print("done")`
    const files = new Scratch(String)
    files.put("plan.json", { given: true })
    files.write("data.json", '{"text":"value"}')
    const actions: unknown[] = []
    const result = await files.script({
      role: "executor",
      name: "execute.py",
      code: script,
      dispatch: async (a) => {
        actions.push(a)
        return actions.length === 1 ? { field: 1 } : { ok: true }
      },
    })
    assert.equal(result.exit, 0, result.stderr)
    assert.deepEqual(actions, [
      { op: "look" },
      { op: "fill", ref: 1, text: "value" },
      { op: "fill", ref: 2, from: "first" },
    ])
    assert.deepEqual(JSON.parse(files.files["plan.json"]!), { given: true })
    assert.deepEqual(JSON.parse(files.files["answer.json"]!), { count: 5 })
    assert(!files.files["link.txt"])
    assert(!files.files["qa.py"])
    const bad = await runScript("bad.py", {
      "bad.py": "open('result', 'w').write('x'); raise ValueError('failed')",
    })
    assert.notEqual(bad.exit, 0)
    assert.deepEqual(bad.files, {})
    await assert.rejects(
      runScript("a.py", { "a.py": "import qa; qa.look()" }, undefined, async () => {
        throw new LimitReached("Stop")
      }),
      LimitReached,
    )
    await assert.rejects(runScript("bad.py", { "bad.py": "", "../outside": "" }))
  },
)

test(
  "JavaScript scripts can loop over measured actions",
  { skip: !runtimes().includes("JavaScript") },
  async () => {
    const script = `import qa from "./qa.cjs"
import fs from "node:fs"
for(let i=0;i<3;i++) {
  if(!qa.fill({ref:2,text:String(i)}).ok)throw new Error()
}
fs.writeFileSync("output.txt","ready")
`
    const actions: unknown[] = []
    const result = await runScript("check.mjs", { "check.mjs": script }, undefined, async (a) => {
      actions.push(a)
      return { ok: true }
    })
    assert.equal(result.exit, 0, result.stderr)
    assert.equal(actions.length, 3)
    assert.equal(result.files["output.txt"], "ready")
    assert(!result.files["qa.cjs"])
  },
)
