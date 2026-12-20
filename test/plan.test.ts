import "./support.ts"
import { test } from "node:test"
import assert from "node:assert/strict"
import { existsSync, statSync } from "node:fs"
import { join } from "node:path"
import { authDir, init, configPath, saveConfig, write, getRun, runPath, saveCase } from "../src/local.ts"
import { frozen, parse, plan, resolve, sampleRequest } from "../src/plan.ts"
import { configSchema, groundedPlanSchema, type Row } from "../src/model.ts"
import { acceptanceItems, unmappedItems } from "../src/criteria.ts"
import { permitted } from "../src/browser.ts"
import { coverage, outcome } from "../src/results.ts"
import { start } from "../src/run.ts"
import { allowOrigin, waitForOrigin, pendingOrigin } from "../src/redirect.ts"
init()

const address = "https://site.invalid/"
const cfg = configSchema.parse({
  environments: {
    preview: {
      url: address,
      resources: ["https://static.invalid"],
      writePaths: ["/form", "/api/"],
      commitOrigins: ["https://sandbox.invalid"],
      fixtures: { draft: { title: "Local canary data" } },
      accounts: { reader: "reader.json" },
      recipes: {
        edit: {
          title: "Title check",
          keywords: ["draft validation"],
          fixture: "draft",
          steps: [
            { op: "fill", selector: "#title", from: "title" },
            { op: "expect", id: "valid", selector: "#save", title: "Save is enabled", state: "enabled" },
          ],
        },
        submit: {
          title: "Create an item",
          keywords: ["publish"],
          effect: "commit",
          widths: [768],
          steps: [
            { op: "click", selector: "#publish" },
            { op: "expect", id: "done", title: "Complete", selector: "#done", state: "visible" },
          ],
        },
      },
    },
  },
})
saveConfig(cfg)

test("stories stay free-form and explicit acceptance items must be accounted for", () => {
  const title = "As an author, I want to save my work."
  assert.deepEqual(acceptanceItems(title + "\n- Write a draft\n- Save"), [])
  const goal = [
    title,
    "## **Acceptance criteria:**",
    "- [ ] Save an empty draft.",
    "2) Save an edited draft.",
    "- If the title is absent, show a warning.",
    "- Optional: vary the viewport.",
    "- If prompted, dismiss the welcome message.",
    "Setup",
    "- Use test data.",
    "AC-4: Show the saved title on reload.",
  ].join("\n")
  const items = acceptanceItems(goal)
  assert.deepEqual(items, [
    "Save an empty draft.",
    "Save an edited draft.",
    "If the title is absent, show a warning.",
    "Show the saved title on reload.",
  ])
  assert.deepEqual(
    acceptanceItems("Acceptance criteria:\n- Given a draft\n- When I save\n- Then it is visible"),
    ["Then it is visible"],
  )
  assert.deepEqual(acceptanceItems("**AC1:** Given a draft, when I save, then it is visible"), [
    "Given a draft, when I save, then it is visible",
  ])
  assert.deepEqual(unmappedItems(items, [{ requirement: "Save" }, { requirement: goal }]), items)
  const schema = groundedPlanSchema(goal)
  const checkpoints = items.map((item, index) => ({
    id: "save-" + index,
    title: item,
    expected: item,
    requirement: index ? item : "empty draft",
  }))
  const p = { strategy: "Test each case", steps: ["Save"], checkpoints }
  assert(schema.safeParse(p).success)
  const incomplete = { ...p, checkpoints: checkpoints.slice(1) }
  assert.throws(() => schema.parse(incomplete), /Save an empty draft/)
  assert(
    schema.safeParse({ ...incomplete, gaps: ["Empty drafts require an unavailable permission."] }).success,
  )
  assert.throws(
    () => schema.parse({ ...p, checkpoints: [{ ...checkpoints[0], requirement: "Invented" }] }),
    /exact excerpt/,
  )
})

test("environment aliases, URLs and structured requests use the same check contract", async () => {
  assert.equal(parse(sampleRequest).target, "sample")
  const p = await plan("test preview for draft validation")
  assert.deepEqual(
    p.checks.map((c) => c.id),
    ["edit"],
  )
  assert.equal(p.fixture, "draft")
  assert.deepEqual(resolve("preview").env.fixtureFields, { draft: ["title"] })
  assert(!JSON.stringify(resolve("preview").env).includes("Local canary data"))
  assert.equal(p.effect, "interact")
  assert(!JSON.stringify(p).includes("Local canary data"))
  assert.deepEqual(p.checks, (await plan(JSON.stringify(frozen(p)))).checks)
  const adHoc = await plan(address + " for accessibility")
  assert.equal(adHoc.effect, "inspect")
  assert.equal(adHoc.screenshots, false)
  assert.deepEqual(
    adHoc.checks.map((c) => c.id),
    ["accessibility"],
  )
  const formal = await plan({
    target: address,
    goal: "Ready",
    assertions: [{ title: "Page heading", selector: "h1" }],
  })
  assert.deepEqual(
    formal.checks.map((c) => c.id),
    ["assertions"],
  )
  assert.equal((await plan(frozen(formal))).checks.length, 1)
})

test("quoted labels and phrases are observations and never select a submitting journey", async () => {
  const p = await plan('test preview for heading "Editor" and button "Publish", text “Draft validation”')
  assert.equal(p.effect, "inspect")
  assert.equal(p.request.assertions?.length, 3)
  assert.deepEqual(
    p.checks.map((c) => c.id),
    ["assertions"],
  )
  assert.deepEqual((await plan(frozen(p))).request.assertions, p.request.assertions)
  const quoted = await plan("test preview for button named 'Publish'")
  assert.equal(quoted.effect, "inspect")
  assert.equal(quoted.coverageGaps.length, 0)
  const ambiguous = await plan('test preview for button "Publish" then submit')
  assert.equal(ambiguous.effect, "inspect")
  assert(ambiguous.coverageGaps.length)
  assert.equal((await plan("test preview for draft validation")).effect, "interact")
  await assert.rejects(
    plan({
      target: "preview",
      goal: "Invalid",
      assertions: [{ title: "Bad role", role: "script", name: "bad" }],
    }),
  )
})
test("configured journeys match full titles and non-English keywords without matching punctuation", async () => {
  const c = structuredClone(cfg)
  c.environments.preview!.recipes.edit!.title = "Check keyboard behavior in the list"
  c.environments.preview!.recipes.edit!.keywords = ["表單", "écriture", "!!!"]
  for (const term of ["表單", "Écriture", "keyboard behavior in the list"]) {
    const p = await plan("test preview for " + term, c)
    assert.deepEqual(
      p.checks.map((c) => c.id),
      ["edit"],
    )
    assert(p.checks[0]!.instructions.length)
  }
  assert((await plan("test preview for draft", c)).coverageGaps.length)
})

test("unknown scope is a coverage gap even if fallback diagnostics pass", async () => {
  const p = await plan("test preview for invalidated memberships")
  assert(p.coverageGaps.length > 0)
  assert.throws(() => frozen(p), /coverage gaps/)
  const rows = p.checks.flatMap((c) =>
    p.widths.map((width) => ({ check: c.id, id: c.id, width, status: "pass" }) as Row),
  )
  assert.equal(coverage({ plan: p, rows }).missing.length, 0)
  assert.equal(outcome({ plan: p, rows }), "inconclusive")
})
test("outcomes distinguish missing coverage, reviews, cancellation and reproducible failures", async () => {
  const p = await plan({ target: "sample", goal: "Empty", checks: ["validation"], widths: [320] })
  const rows = [{ check: "validation", width: 320, id: "valid", status: "pass" } as Row]
  assert.equal(outcome({ plan: p, rows }), "inconclusive")
  rows.push({ ...rows[0]!, id: "empty", status: "review" })
  assert.equal(outcome({ plan: p, rows }), "review")
  rows[1]!.status = "inconclusive"
  assert.equal(coverage({ plan: p, rows }).reached, 1)
  rows[0]!.status = "fail"
  assert.equal(outcome({ plan: p, rows }, false), "fail")
  assert.equal(outcome({ plan: p, rows }, false, true), "cancelled")
})
test("non-HTTP targets, credentials, unsafe filenames, invalid widths and secrets in options are rejected", async () => {
  for (const target of [
    "__proto__",
    "constructor",
    "missing",
    "file:///tmp",
    "https://u:p@site.invalid",
    "https://site.invalid/?token=unsafe",
    "javascript:alert(1)",
    "https://site.invalid/\\private",
  ]) {
    await assert.rejects(plan({ target, goal: "Check" }))
  }
  for (const values of [
    { widths: [0] },
    { widths: [320, 320] },
    { fixture: "bad" },
    { account: "unknown" },
    { checks: ["edit", "edit"] },
    { checks: ["missing"] },
    { apiKey: "no" },
    { usePi: true },
  ])
    await assert.rejects(plan({ target: "preview", goal: "Check", ...values }))
  assert.throws(() => runPath("../files"))
  assert.throws(() => saveCase("../secret", {}, ""))
  assert.throws(() => getRun("constructor"))
  assert.equal(statSync(configPath).mode & 0o777, 0o600)
})
test("an account is local, scoped to a profile and disables screenshots", async () => {
  const req = { target: "preview", goal: "Check", account: "reader", checks: ["render"] }
  await assert.rejects(plan(req), /saved sign-in/)
  write(join(authDir, "reader.json"), { cookies: [], origins: [] })
  const p = await plan(req)
  assert.equal(p.account, "reader")
  assert.equal(p.screenshots, false)
  assert(!JSON.stringify(p).includes("reader.json"))
  await assert.rejects(plan({ ...req, checks: ["edit"] }), /verify the sign-in/)
  await assert.rejects(plan({ ...req, checks: ["submit"] }), /verify the sign-in/)
  await assert.rejects(plan({ ...req, target: address }), /account/)
})
test("a submitting recipe cannot fan out, silently run or inherit approval", async () => {
  const p = await plan("test preview for publish")
  assert.equal(p.effect, "commit")
  assert.deepEqual(p.widths, [768])
  assert.throws(() => start(p), /one execution/)
  assert(!("allowCommit" in frozen(p)))
  await assert.rejects(plan({ ...p.request, widths: [320, 768] }), /alone/)
  await assert.rejects(plan({ ...p.request, checks: ["edit", "submit"] }), /alone/)
  await assert.rejects(plan({ ...p.request, allowCommit: true }))
})
test("browser policy separates page reads, configured writes and submitting origins", async () => {
  const res = resolve("preview")
  const check = (id: string) => res.env.checks.find((c) => c.id === id)!
  assert(permitted(address, "GET", true, res, check("render")))
  assert(!permitted(address + "form", "POST", false, res, check("render")))
  assert(permitted(address + "form", "POST", false, res, check("edit")))
  assert(!permitted(address + "form-extra", "POST", false, res, check("edit")))
  assert(permitted(address + "api/save", "PUT", false, res, check("edit")))
  assert(!permitted(address + "api/../bad", "PUT", false, res, check("edit")))
  assert(!permitted("https://static.invalid", "GET", true, res, check("render")))
  assert(permitted("https://static.invalid/file", "GET", false, res, check("render")))
  assert(!permitted("https://sandbox.invalid", "GET", true, res, check("edit")))
  assert(permitted("https://sandbox.invalid", "POST", true, res, check("submit")))
  assert(!permitted("https://sandbox.invalid.site.invalid", "POST", true, res, check("submit")))
  assert(!permitted("file:///bad", "GET", true, res, check("submit")))
})
test("pending origin approval is exact and one-use", async () => {
  const id = crypto.randomUUID(),
    origin = "https://sandbox.invalid"
  write(join(runPath(id), "run.json"), { id, verdict: "running" })
  const decision = waitForOrigin(id, origin, new AbortController().signal, () => {})
  assert.equal(pendingOrigin(id)?.origin, origin)
  assert.throws(() => allowOrigin(id, "https://wrong.invalid"), /no matching/)
  allowOrigin(id, origin)
  assert.equal(await decision, true)
  assert(!existsSync(join(runPath(id), "approval.json")))
  assert.throws(() => allowOrigin(id, origin))
})

test("test data context distinguishes temporary overrides and never serializes their values", async () => {
  const { dataContext } = await import("../src/test-data.ts")
  const profile = cfg.environments.preview!
  const hints = dataContext(profile, "draft", ["title", "temporary"], (s) => s)
  assert.deepEqual(hints, {
    testData: { selected: "draft", fields: [] },
    temporaryFields: ["title", "temporary"],
  })
  const normal = dataContext(profile, "draft", undefined, (s) => s)
  assert.deepEqual(normal.testData?.fields, ["title"])
  assert(!JSON.stringify(normal).includes("Local canary data"))
})

test("the workspace model is used as the runner default without replacing role choices", async () => {
  const request = { target: address, goal: "Inspect this page", usePi: true, checks: ["render"] }
  const fallback = configSchema.parse({ runnerModel: "localtest/default" })
  const shared = await plan(request, fallback)
  for (const role of ["planner", "executor", "reviewer", "reporter"] as const) {
    assert.deepEqual(shared.models[role], { model: "localtest/default", thinking: "medium" })
  }
  fallback.models.executor = { model: "localtest/executor", thinking: "low" }
  const custom = await plan(request, fallback)
  assert.deepEqual(custom.models, fallback.models)
  assert.throws(() => configSchema.parse({ runnerModel: "blank model" }))
})
