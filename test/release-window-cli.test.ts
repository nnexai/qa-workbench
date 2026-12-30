import { release, sites, suite } from "./suite-fixture.ts"
import { temp } from "./support.ts"
import assert from "node:assert/strict"
import { execFile } from "node:child_process"
import { writeFileSync } from "node:fs"
import { join } from "node:path"
import { test } from "node:test"
import { root } from "../src/local.ts"

const file = join(temp, "suite.json")
const cli = (...args: string[]) =>
  new Promise<{ code: number; out: string }>((resolve) =>
    execFile(process.execPath, [join(root, "src/cli.ts"), "verify", ...args], { cwd: root, timeout: 30000 },
      (error, stdout, stderr) => resolve({ code: Number(error?.code ?? 0), out: stdout || stderr })))

test("the CLI previews, waits in the background, explains a miss and audits the archive", async (t) => {
  const { calls, state } = await sites(t, "front", "back")
  writeFileSync(file, JSON.stringify({ ...suite({ environment: "front", release }, { environment: "back", release }), releaseWindow: true }))
  const preview = await cli("--file", file, "--plan", "--json")
  assert.equal(preview.code, 0)
  const plan = JSON.parse(preview.out)
  assert.deepEqual(plan.releaseWindow.checks.map((c: { environment: string }) => c.environment), ["front", "back"])
  assert.deepEqual(calls, [])
  const started = JSON.parse((await cli("--file", file, "--expect", plan.stamp, "--background", "--json")).out)
  const zip = join(temp, "window.zip")
  const collected = await cli("--result", started.id, "--wait", "--out", zip, "--json")
  assert.equal(collected.code, 0, collected.out)
  assert.equal(JSON.parse(collected.out).releaseWindow.checks[1].after.status, "match")
  assert.equal(calls.length, 10)
  const audit = await cli("--audit", zip, "--json")
  assert.deepEqual([audit.code, JSON.parse(audit.out).ready], [0, true])
  // The next release is not deployed everywhere yet, so nothing is tested.
  state.back!.build = "rc-1"
  calls.splice(0)
  const missed = await cli("--repeat", started.id, "--brief")
  assert.equal(missed.code, 2)
  assert.match(missed.out, /Suite-wide release check[\s\S]*Nothing was tested\. 1 of 2 release checks not confirmed/)
  assert.match(missed.out, /\*\*back\*\* · not confirmed/)
  assert.deepEqual(calls.sort(), ["back /build", "front /build"])
})
