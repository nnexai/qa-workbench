import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { judge } from "../src/work/reports.ts"
import type { Attempt, Control } from "../src/work/types.ts"

// Measure only the small Node test fixtures created in these tests. These are
// inputs to the history and calibration decisions, never stored work receipts.
export function measure(
  dir: string,
  check: string,
  kind: Attempt["kind"],
  expected?: Control["failure"],
): Attempt {
  const started = Date.now()
  const run = spawnSync(process.execPath, ["--test", "--test-reporter=tap"], {
    cwd: dir,
    env: { PATH: process.env.PATH, HOME: dir },
    timeout: 5000,
    encoding: "utf8",
  })
  assert.ifError(run.error)
  assert(run.status === 0 || run.status === 1, run.stderr)
  const result = judge({ report: "tap" }, run.status, run.stdout, run.stderr, expected)
  assert.equal(result.outcome, run.status ? "fail" : "pass", result.reason)
  assert(result.tests?.namesHash)
  return {
    ...result,
    check,
    kind,
    started: new Date(started).toISOString(),
    durationMs: Date.now() - started,
    exit: run.status,
    artifacts: [],
  }
}
