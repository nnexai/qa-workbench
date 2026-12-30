import "./support.ts"
import { invoice } from "./work-invoice.ts"
import { linux } from "./work-fixture.ts"
import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { rmSync } from "node:fs"
import { join } from "node:path"
import { test } from "node:test"
import { root } from "../src/local.ts"
import { evidenceDir } from "../src/work/artifacts.ts"
import { submit } from "../src/work/dispatch.ts"
import { board } from "../src/work/insights.ts"
import { sweep } from "../src/work/sweep.ts"

test(
  "default passes cannot hide a known optional failure, even after moving to the next commit",
  linux,
  async () => {
    const project = "invoices"
    const { fix, commit } = invoice(project)
    const status = () => board().projects.find((p) => p.id === project)!
    const attention = (plan = true) => sweep({ projects: [project], mode: "attention", plan }, false)
    const runDefaults = () => submit({ project }, undefined, true)
    assert.deepEqual((await attention()).plans[0]!.checks, ["smoke"])
    await runDefaults()
    assert.equal(status().verdict, "pass")
    assert.equal((await attention()).plans.length, 0)
    const bad = await submit({ project, checks: ["amounts"] }, undefined, true)
    assert.equal(bad.verdict, "fail")
    assert.equal((await runDefaults()).verdict, "pass")
    assert.equal(status().defaultVerdict, "pass")
    assert.equal(status().verdict, "fail")
    assert.deepEqual(status().attention, ["amounts"])
    const missing = spawnSync(
      process.execPath,
      [join(root, "src/cli.ts"), "work", "sweep", "--project", project, "--mode", "missing", "--json"],
      { encoding: "utf8" },
    )
    assert.equal(missing.status, 1, missing.stdout + missing.stderr)
    const result = JSON.parse(missing.stdout)
    assert.equal(result.items.length, 0)
    assert.equal(result.status[0].defaultVerdict, "pass")
    assert.deepEqual(result.status[0].attention, ["amounts"])
    const state = spawnSync(process.execPath, [join(root, "src/cli.ts"), "state", "--last", "1", "--json"], {
      encoding: "utf8",
    })
    assert.equal(state.status, 0, state.stdout + state.stderr)
    assert.deepEqual(JSON.parse(state.stdout).projectWork.status, result.status)
    fix()
    commit("Correct the invoice")
    assert.equal(status().verdict, "untested")
    assert.deepEqual(status().attention, ["smoke", "amounts"])
    await runDefaults()
    assert.equal(status().verdict, "review")
    assert.deepEqual(status().attention, ["amounts"])
    assert.deepEqual((await attention()).plans[0]!.checks, ["amounts"])
    const checked = await attention(false)
    assert.equal(checked.status?.[0]?.verdict, "pass")
    assert.deepEqual(checked.status?.[0]?.attention, [])
    assert.equal(status().checks[1]?.lesson?.kind, "recovered")
    rmSync(evidenceDir(checked.items[0]!.id), { recursive: true })
    assert.equal(status().verdict, "inconclusive")
    assert.deepEqual(status().attention, ["amounts"])
  },
)
