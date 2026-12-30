import "./support.ts"
import assert from "node:assert/strict"
import { readFileSync, readdirSync } from "node:fs"
import { join } from "node:path"
import { test } from "node:test"
import { matchChanges } from "../src/work/changes.ts"
import { recipes } from "../src/work/projects.ts"
import { profileSchema } from "../src/work/types.ts"

function profile(name: string) {
  const read = (file: string) => JSON.parse(readFileSync(join(recipes, name, file + ".json"), "utf8"))
  return profileSchema.parse({ ...read("project"), changes: read("changes") })
}

test("all built-in rules point at installed checks, and paths cannot inject commands or permissions", () => {
  for (const item of readdirSync(recipes, { withFileTypes: true })) if (item.isDirectory()) profile(item.name)
  const p = profile("factory")
  const suite = { check: "desk", when: ["factory/web/*.tsx"] }
  for (const suites of [
    [suite, suite],
    [{ check: "desk" }],
    [{ ...suite, check: "unknown" }],
    [{ ...suite, command: ["true"] }],
    [{ ...suite, requires: ["factory/*"] }],
    ...["", "x//file", "../file", "dir/**.ts", "/root", "./file", "$(true)", "x[1]", "*.{js,ts}", "a\nb"].map(
      (file) => [{ ...suite, when: [file] }],
    ),
  ])
    assert.throws(() => profileSchema.parse({ ...p, changes: { tests: ["test/*.ts"], suites } }))
})

function route(id: string, paths: string[], missing: string[] = []) {
  const p = profile(id)
  return matchChanges(
    p.changes,
    new Set(p.defaults ?? p.checks.map((c) => c.id)),
    paths.map((path) => ({ path, removed: false })),
    (name) => !missing.includes(name),
  )
}

test("focused changes add checks once and leave unrelated default scopes alone", () => {
  const cases: [string, string[], string[]][] = [
    ["factory", ["factory/revise.py", "factory/reconciliation.py", "factory/test_exact.py"], ["exact"]],
    ["factory", ["factory/decisions.py", "factory/web/Repair.test.tsx"], ["lifecycle", "components"]],
    ["factory", ["factory/test_specifications.py"], ["lifecycle"]],
    ["factory", ["factory/ops/onlink/combined.py", "factory/test_onlink_combined.py"], ["combined"]],
    ["factory", ["factory/checks/pageProbe.test.mjs", "factory/agent/bin/page_probe.mjs"], ["probe"]],
    ["factory", ["factory/test_junit_outcomes.py", "factory/outcomes.py"], ["reports"]],
    ["factory", ["factory/gateway/model.test.mjs"], []],
    ["factory", ["factory/test_review_at_intake.py", "factory/test_submit_preview.py"], ["exact"]],
    [
      "planner",
      [
        "frontend/src/components/RoutineEditDialog.tsx",
        "frontend/src/components/RoutinesSheet.tsx",
        "frontend/src/utils/routines.ts",
      ],
      ["routine"],
    ],
    ["planner", ["backend/src/lib/routines.ts", "backend/src/lib/routines.test.ts"], ["routine"]],
    ["onlink", ["network-orders.mjs", "network-lines.mjs", "public/net-plan.mjs"], ["ferry", "world"]],
    ["onlink", ["public/net-plan.mjs"], ["ferry"]],
    ["onlink", ["public/index.html"], ["retry", "late-retry"]],
    ["onlink", ["test/eastport-regulars.e2e.mjs", "test/eastport.e2e.mjs"], ["coast", "eastport"]],
    ["onlink", ["test/press-after-trace.e2e.mjs", "test/world-network.e2e.mjs"], ["press"]],
    ["onlink", ["test/eastport-return.test.mjs", "test/coast-help.test.mjs"], []],
    ["onlink", ["docs/eastport.md", "docs/night-ferry.md"], []],
    [
      "timekeeper",
      ["lib/screens/edit_entry_screen.dart", "test/integration/session_editing_test.dart"],
      ["full"],
    ],
    ["timekeeper", ["test/integration/export_test.dart", "test/unit/report_service_test.dart"], []],
    ["workbench", ["test/work-export.test.ts", "test/requirements.test.ts"], []],
    ["workbench", ["test/plan.test.ts", "src/results.ts"], ["criteria"]],
    [
      "workbench",
      ["src/work/projects.ts", "src/work/recipe-drift.ts"],
      ["planning", "selection", "workers", "discovery"],
    ],
    ["workbench", ["src/work/runner.ts"], ["workers"]],
    ["workbench", ["src/work/sweep.ts", "src/verify/jobs.ts"], ["jobs", "tickets"]],
    [
      "workbench",
      ["test/regions.test.ts", "src/batch.ts", "test/feedback.test.ts"],
      ["batch", "history", "browser-extra"],
    ],
    ["dynamite", ["src/game/input.assignment.test.ts", "scripts/ai-seat-audit.test.ts"], []],
    ["pointtake", ["tests/test_app.py", "tests/footage.py"], []],
    ["md-search", ["README.md"], []],
    ["md-search", ["src/refinement/refinement.test.ts"], ["native", "types"]],
    ["md-search", ["src/chunker/parser.test.ts"], ["native", "types"]],
  ]
  for (const [id, files, expected] of cases) {
    const c = route(id, files)
    assert.deepEqual(
      c.added.map((g) => g.check),
      expected,
      files.join(", "),
    )
    assert.equal(c.review, false, files.join(", "))
  }
  const planner = route("planner", ["frontend/src/api/sse.ts", "frontend/src/state/store.ts"])
  assert.deepEqual(
    planner.added.map((g) => g.check),
    ["routine", "meals", "daily-live", "meal-conflicts"],
  )
  assert.deepEqual(
    route("planner", ["frontend/src/components/CookingEditPopover.tsx"]).added.map((g) => g.check),
    ["meals", "daily-live"],
  )
  assert.deepEqual(
    route("planner", ["backend/src/lib/dogDuty.test.ts"]).added.map((g) => g.check),
    ["daily-live"],
  )
})

test("full native commands cover the test paths advertised by the Onlink recipe", () => {
  const p = profile("onlink")
  for (const id of ["coast", "eastport", "lines", "network", "press"]) {
    const check = p.checks.find((c) => c.id === id)!
    const rule = p.changes!.suites.find((c) => c.check === id)!
    assert.deepEqual(
      check.command.filter((arg) => arg.endsWith(".e2e.mjs")),
      rule.tests,
    )
    assert.equal(
      check.command.some((arg) => arg.startsWith("--test-name-pattern")),
      false,
    )
    assert.equal(check.browser, true)
    assert.ok(!p.defaults!.includes(id))
  }
  const missing = route("onlink", ["public/index.html"], ["test/eastport-worlds.mjs"])
  assert.equal(missing.added.length, 0)
  assert.equal(missing.review, true)
})

test("missing prerequisites, filtered suites and native workflows keep honest review holds", () => {
  const missing = route(
    "planner",
    ["backend/src/lib/routines.ts", "backend/src/lib/routines.test.ts"],
    ["frontend/src/components/RoutinesSheet.tsx"],
  )
  assert.equal(missing.added.length, 0)
  assert.match(missing.attention[0]!.reason, /RoutinesSheet/)
  assert.equal(missing.tests.selected.count, 1)
  const factory = route("factory", ["factory/web/Repair.test.tsx"], ["factory/web/ReviewTime.test.tsx"])
  assert.equal(factory.tests.outside.count, 1)
  const onlink = route("onlink", [
    "network-switchboard.mjs",
    "test/net-same-patch.e2e.mjs",
    "test/network-same-patch.test.mjs",
    "test/network-next-door.e2e.mjs",
  ])
  assert.deepEqual(
    onlink.added.map((g) => g.check),
    ["world", "lines", "network"],
  )
  assert.equal(onlink.tests.partial.count, 0)
  assert.deepEqual(onlink.tests.selected.examples, [
    "test/net-same-patch.e2e.mjs",
    "test/network-same-patch.test.mjs",
    "test/network-next-door.e2e.mjs",
  ])
  assert.equal(onlink.tests.outside.count, 0)
  assert.equal(onlink.review, false)
  assert.equal(route("onlink", ["test/new-journey.e2e.mjs"]).review, true)
  const self = route("workbench", [
    "test/work-intake-web.test.ts",
    "test/work-requests.test.ts",
    "test/verify.test.ts",
  ])
  assert.equal(self.tests.outside.count, 0)
  assert.equal(self.tests.partial.count, 0)
  assert.equal(self.tests.selected.count, 3)
  assert.deepEqual(
    self.added.map((s) => s.check),
    ["decisions", "workers", "jobs", "tickets"],
  )
  assert.equal(self.review, false)
  const filtered = route("workbench", ["test/web.test.ts"])
  assert.deepEqual(filtered.tests.partial.examples, ["test/web.test.ts"])
  assert.equal(filtered.attention.length, 0)
  assert.equal(filtered.review, true)
  const older = route("workbench", ["test/work-requests.test.ts"], ["test/work-records.ts"])
  assert.equal(older.tests.outside.count, 1)
  assert.equal(older.added.length, 0)
  assert.equal(route("workbench", ["test/work-interop-reply.test.ts"]).review, true)
  assert.equal(route("workbench", ["test/pi.test.ts"]).review, true)
  assert.equal(route("md-search", ["src/embedding/local.test.ts"]).review, true)
  assert.deepEqual(route("md-search", ["src/unmapped.test.ts"]).tests.outside.examples, [
    "src/unmapped.test.ts",
  ])
  assert.equal(route("pointtake", ["tests/workflow.py"]).review, true)
  const item = route("factory", ["factory/web/ItemOutcome.test.tsx"], ["factory/web/ReviewTime.test.tsx"])
  assert.deepEqual(
    item.added.map((s) => s.check),
    ["item"],
  )
  assert.equal(item.review, false)
  const registry = route("factory", ["factory/test_registry.py", "factory/registry.py"])
  assert.deepEqual(
    registry.added.map((s) => s.check),
    ["registry"],
  )
  assert.deepEqual(registry.tests.partial.examples, ["factory/test_registry.py"])
  assert.equal(registry.tests.selected.count, 0)
  assert.equal(registry.review, true)
  for (const path of [
    "android/app/build.gradle.kts",
    "android/app/src/main/res/layout/timekeeper_widget_row.xml",
    "android/app/src/main/kotlin/com/example/timekeeper/TimekeeperWidget.kt",
    "lib/services/notification_action_handler.dart",
  ]) {
    const native = route("timekeeper", ["lib/services/widget_bridge.dart", path])
    assert.deepEqual(
      native.added.map((g) => g.check),
      ["full"],
    )
    assert.equal(native.review, true, path)
  }
})

test("each Workbench route names the actual test files and distinguishes a filtered command from a full run", () => {
  const p = profile("workbench")
  for (const c of p.checks) {
    const files = c.command.filter((arg) => arg.endsWith(".test.ts"))
    const rule = p.changes!.suites.find((s) => s.check === c.id)
    if (!files.length) {
      assert.equal(c.id, "types")
      continue
    }
    const partial = c.command.some((arg) => arg.startsWith("--test-name-pattern="))
    assert.deepEqual(rule?.[partial ? "partial" : "tests"], files, c.id)
    assert.equal(rule?.[partial ? "tests" : "partial"], undefined, c.id)
  }
  const touched = route("workbench", ["test/future-test.test.ts"])
  assert.equal(touched.review, true)
  assert.deepEqual(touched.tests.outside.examples, ["test/future-test.test.ts"])
})
