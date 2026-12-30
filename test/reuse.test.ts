import { compare, configure, copies, endpoint, guests, guestTests, health, journey, save, search, shared, shops, untouched, workspace } from "./reuse-fixture.ts"
import { temp } from "./support.ts"
import assert from "node:assert/strict"
import { execFile } from "node:child_process"
import { readFileSync, rmSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { afterEach, test } from "node:test"
import { promisify } from "node:util"
import { storeTest } from "../src/collections.ts"
import { authDir, cases, config, dataDir, loadCase, removeCase, root, saveConfig } from "../src/local.ts"
import { previewReuse, saveReuse } from "../src/reuse.ts"
import { execute } from "../src/verify/jobs.ts"

const away = { staging: "https://stage.shop.invalid/shop", production: "https://shop.invalid/shop" }
const pair = { from: "staging", to: "production" }
const review = (...tests: string[]) => previewReuse({ ...pair, tests })
async function reasons(name: string) {
  const { stamp, tests: [row] } = await review(name)
  assert.equal(stamp, undefined, name)
  assert.equal(row!.state, "blocked", name)
  assert.equal(row!.as, undefined)
  await assert.rejects(saveReuse({ ...pair, tests: [name] }, "0".repeat(64)), /Cannot reuse .*Nothing was saved/)
  return row!.obstacles.map((o) => o.text).join("\n")
}
afterEach(() => { for (const t of cases()) removeCase(t.name) })

test("reviewed copies are bound to the destination and both sites verify in one suite", { timeout: 60000 }, async (t) => {
  const { calls, state, urls } = await shops(t)
  configure(urls)
  await guestTests()
  const originals = guests.map(loadCase)
  const before = workspace()
  const input = { ...pair, tests: guests }
  const preview = await previewReuse(input)
  assert.deepEqual(preview.tests.map((r) => [r.state, r.as]), copies.map((name) => ["new", name]))
  assert.deepEqual([preview.from.address, preview.to.address], [urls.staging, urls.production])
  assert.deepEqual(preview.tests[1]!.steps, [
    "Type “desk” into the field “Find a product”", "Click the button “Find”", "Check · The text “1 found” is shown",
  ])
  assert.deepEqual(preview.tests.map((r) => r.endpoints), [
    [], [], [{ name: "items", path: "/api/items" }], [{ name: "health", path: "/api/health" }],
  ])
  assert.deepEqual(preview.tests.map((r) => r.interacts), [false, true, false, false])
  assert.equal(preview.verify, undefined)
  untouched(before)
  const saved = await saveReuse(input, preview.stamp!)
  assert.deepEqual(calls, [])
  assert.deepEqual(guests.map(loadCase), originals)
  assert.equal(readFileSync(join(process.env.QA_WORKBENCH_HOME!, "config/workspace.json"), "utf8"), before[0])
  for (const [i, name] of copies.entries()) {
    const { request } = loadCase(name)
    assert.equal(request.target, "production")
    assert.deepEqual(
      [request.goal, request.widths, request.checks, request.probes, request.recording],
      [originals[i]!.request.goal, originals[i]!.request.widths, originals[i]!.request.checks, originals[i]!.request.probes, originals[i]!.request.recording],
    )
  }
  // The old approval is spent. Another review reports the tests as saved.
  await assert.rejects(saveReuse(input, preview.stamp!), /changed since this review/)
  const again = await previewReuse(input)
  assert(again.tests.every((r) => r.state === "saved"))
  assert.deepEqual(again.verify, saved.verify)
  assert((await saveReuse(input, again.stamp!)).tests.every((r) => !r.saved))
  assert.equal(cases().length, 8)
  assert.deepEqual(calls, [])

  const passed = (await execute({ input: saved.verify })).result
  assert.equal(passed.verdict, "pass", JSON.stringify(passed.items))
  const traffic: string[] = [...calls]
  assert.deepEqual(new Set(traffic.map((c) => c.split(" ")[0])), new Set(["staging", "production"]))
  assert(traffic.every((c) => c.includes(" GET ")))
  // The copy measures its own site. A fault there leaves the first one green.
  state.broken = "production"
  const failed = (await execute({ input: { format: "qa.verify/v1", deployments: [
    { environment: "staging", tests: ["product-list"] }, { environment: "production", tests: ["production-product-list"] },
  ] } })).result
  assert.deepEqual(failed.items.map((i) => i.rows[0]?.status), ["pass", "fail"])
})

test("paths, endpoints and start addresses must match on both sites", async () => {
  configure(away, { sources: { ...shared, extra: endpoint("/api/extra"), csv: endpoint("/api/csv") } }, {
    url: "https://shop.invalid/",
    sources: { health: endpoint("/api/v2/health"), products: endpoint("/api/items"), csv: endpoint("/api/csv", { format: "csv" }) },
  })
  await guestTests()
  await save("extra", health({ source: "extra" }))
  await save("csv", health({ source: "csv" }))
  await save("entry", health({ source: "entry", path: undefined, op: "status", value: 200 }))
  assert.match(await reasons("staging-smoke"), /starts at \/shop on staging\. production starts at \/\./)
  assert.match(await reasons("entry"), /starts at \/shop/)
  assert.match(await reasons("staging-health"), /^The endpoint health is \/api\/health on staging but \/api\/v2\/health on production\.$/)
  assert.match(await reasons("extra"), /extra \(\/api\/extra\) is not registered on production\. Add it there first/)
  assert.match(await reasons("csv"), /read as json on staging but as csv/)
  // Every reason appears at once, with the name to look for.
  assert.match(await reasons("product-list"), /starts at \/shop[\s\S]*items .*not registered.*registered there as products\. Names must match/)
  // Only the start address of a browser or entry test matters.
  configure(away, {}, { url: "https://shop.invalid/other" })
  assert.equal((await review("staging-health")).tests[0]!.state, "new")
  configure({ ...away, production: "https://shop.invalid/shop?view=PrivateCanary" })
  const text = await reasons("staging-smoke")
  assert.match(text, /\/shop\?…/)
  assert.doesNotMatch(JSON.stringify(await review("staging-smoke")), /PrivateCanary/)
})

test("accounts, data, scripts, changes and private values never travel", async () => {
  const recipe = { title: "Custom look", effect: "inspect", steps: [{ op: "expect", id: "h", title: "H", selector: "h1", state: "visible" }] }
  const file = { kind: "file", title: "Ledger", file: join(temp, "ledger.json"), format: "json" }
  const own = {
    sources: { ...shared, ledger: file },
    fixtures: { people: { person: "DataCanary" } },
    accounts: { member: "member.json" }, accountInfo: { member: { title: "Member", text: "Hello" } },
    recipes: { look: recipe },
  }
  configure(away, own, own)
  writeFileSync(join(authDir, "member.json"), "{}")
  await save("member", { ...compare, recording: undefined, checks: ["render"], account: "member" })
  await save("data", { ...health({ value: undefined, from: "person" }), fixture: "people", environmentData: undefined })
  await save("custom", { goal: "Custom look", checks: ["look"] })
  await save("mixed", { goal: "Ledger", probes: [...health().probes, { id: "ledger", title: "Ledger", read: { source: "ledger", op: "exists" } }] })
  // The journey builder refuses these clicks. An imported recording can hold them.
  const shown = journey([{ do: "see", text: "Shop" }])
  const click = (control: object) => ({ ...shown, recording: { ...shown.recording, actions: [{ op: "click", ...control }, ...shown.recording.actions] } })
  await save("delete-list", click({ role: "button", name: "Delete list" }))
  await save("unnamed", click({ selector: "main button" }))
  await save("private", journey([{ do: "fill", name: "Find a product", text: "person@canary.test.io" }, { do: "see", text: "Shop" }]))
  storeTest(["model", { target: "staging", goal: "Review the cart", usePi: true }, "unused"])
  storeTest(["submits", { target: "staging", goal: "Order", checks: ["render"], usePi: false }, "x", undefined, true])
  assert.match(await reasons("member"), /It signs in\. Accounts and sessions stay with staging/)
  assert.match(await reasons("data"), /saved test data/)
  assert.match(await reasons("custom"), /look, defined only in the setup of staging/)
  assert.match(await reasons("mixed"), /local file source ledger|Only web journeys and HTTP tests/)
  assert.match(await reasons("delete-list"), /clicks “Delete list”/)
  assert.match(await reasons("unnamed"), /without a readable name/)
  assert.match(await reasons("private"), /looks private/)
  assert.match(await reasons("model"), /needs a model/)
  assert.match(await reasons("submits"), /Submitting tests are never reused/)
  assert.doesNotMatch(JSON.stringify(await previewReuse(pair)), /DataCanary|canary\.test/)

  // A journey may not depend on, or gain, permission to change data.
  for (const [staging, production, name] of [[{ agentWritePaths: ["/cart"] }, {}, "staging"], [{}, { agentWritePaths: ["/cart"] }, "production"]] as const) {
    configure(away, staging, production)
    await save("find-product", journey(search))
    await save("product-list", compare)
    assert.match(await reasons("find-product"), new RegExp("Journeys on " + name + " may send changes to /cart"))
    assert.equal((await review("product-list")).tests[0]!.state, "new")
  }
})

test("an outdated approval, a taken name or a failed write saves nothing", async (t) => {
  configure(away)
  await guestTests()
  const input = { ...pair, tests: guests }
  const stamp = async () => (await previewReuse(input)).stamp!
  const refused = async (approval: string, reason: RegExp) => {
    const before = workspace()
    await assert.rejects(saveReuse(input, approval), reason)
    untouched(before)
  }
  let approval = await stamp()
  await refused("0".repeat(64), /Nothing was saved/)
  // Any change to either website, even one that no selected test uses.
  for (const [staging, production] of [[{ description: "New" }, {}], [{}, { ready: "main" }], [{}, { url: "https://other.invalid/shop" }]] as const) {
    configure(away, staging, production)
    await refused(approval, /changed since this review|Cannot reuse/)
  }
  configure(away)
  assert.equal(await stamp(), approval)
  // The test itself was edited, so its steps were never reviewed.
  storeTest(["find-product", { ...loadCase("find-product").request, goal: "Edited" }, loadCase("find-product").revision])
  await refused(approval, /changed since this review/)
  approval = await stamp()
  // Another process takes a reviewed name. The new review picks a free one.
  storeTest(["production-smoke", { target: "production", goal: "Mine", checks: ["render"] }, "mine"])
  await refused(approval, /changed since this review/)
  const renamed = await previewReuse(input)
  assert.equal(renamed.tests[0]!.as, "production-smoke-2")
  assert.match(renamed.tests[0]!.notes.join(), /already taken\. That test stays unchanged/)

  approval = renamed.stamp!
  let writes = 0
  const original = JSON.stringify
  t.mock.method(JSON, "stringify", (...args: Parameters<typeof JSON.stringify>) => {
    if ((args[0] as { name?: string })?.name?.startsWith?.("production-") && args[2] && ++writes === 3) throw new Error("disk full")
    return original(...args)
  })
  await refused(approval, /disk full/)
  assert.equal(writes, 3)
  t.mock.restoreAll()
  const lock = join(dataDir, "../config/workspace.json.lock")
  writeFileSync(lock, JSON.stringify({ pid: process.pid }))
  await refused(approval, /Another process/)
  rmSync(lock)
  await saveReuse(input, approval)
  assert.equal(loadCase("production-smoke").request.goal, "Mine")
  // A copy that went stale is reviewed on its own site, never duplicated.
  const next = config()
  next.environments.production!.ready = "main"
  saveConfig(next)
  assert.match(await reasons("staging-health"), /production-health already holds these checks on production/)
})

test("differences, identical tests and long names are explicit", async () => {
  configure(away, { ready: "main", masks: [".name"], resources: ["https://cdn.invalid"], readPaths: ["/graphql"] },
    { locale: "en-US", screenshots: true, readPaths: ["/search"], sources: { ...shared, health: endpoint("/api/health", { showValues: true }) } })
  await guestTests()
  await save("twin", health())
  const long = "a-very-long-name-for-one-of-the-many-saved-tests"
  await save(long, health({ value: "stage.shop.invalid" }))
  const input = { ...pair, tests: [...guests, "twin", long] }
  const preview = await previewReuse(input)
  assert.match(preview.differences.join("\n"),
    /no ready selector[\s\S]*en-US and UTC on production[\s\S]*https:\/\/cdn\.invalid[\s\S]*\/graphql[\s\S]*POST requests to \/search[\s\S]*without 1 mask /)
  assert.match(preview.tests[3]!.notes.join(), /show the values from health/)
  assert.match(preview.tests[5]!.notes.join(), /mentions stage\.shop\.invalid/)
  // staging took no screenshots, so its copies do not start to.
  assert(preview.tests.every((r) => !r.screenshots))
  assert.equal(new Set(preview.tests.map((r) => r.as)).size, 6)
  assert(preview.tests.every((r) => r.as!.length <= 48))
  await saveReuse(input, preview.stamp!)
  const again = await previewReuse(input)
  assert.deepEqual(new Set(again.tests.map((r) => r.as)), new Set(preview.tests.map((r) => r.as)))
  assert(again.tests.every((r) => r.state === "saved"))
  configure({ staging: away.staging, production: away.staging })
  assert.match((await previewReuse(pair)).differences.join(), /would not cover a second deployment/)
  await assert.rejects(previewReuse({ from: "staging", to: "staging" }), /two different websites/)
  await assert.rejects(previewReuse({ from: "staging", to: "elsewhere" }), /not a registered website/)
  await assert.rejects(previewReuse({ from: "staging", to: "sample" }), /not a registered website/)
  await assert.rejects(previewReuse({ ...pair, tests: ["gone"] }), /not a saved test for staging/)
})

test("the CLI reviews, saves the reviewed selection and hands over one suite", { timeout: 60000 }, async () => {
  configure(away, { sources: { ...shared, extra: endpoint("/api/extra") } })
  await guestTests()
  await save("extra", health({ source: "extra" }))
  const run = async (args: string[], code = 0) => {
    const child = await promisify(execFile)(process.execPath, [join(root, "src/cli.ts"), ...args], { env: process.env }).catch(
      (e) => e as { stdout: string; stderr: string; code: number },
    )
    assert.equal("code" in child ? child.code : 0, code, child.stdout + child.stderr)
    return child.stdout || child.stderr
  }
  const base = ["reuse", "staging", "--to", "production"]
  const chosen = [...base, "--tests", guests.join(",")]
  const [overview, all, json, help] = await Promise.all([
    run(base), run([...base, "--all"], 2), run([...chosen, "--json"]), run(["reuse", "--help"]),
    run([...chosen, "--expect", "0".repeat(64)], 2), run([...base, "--expect", "0".repeat(64)], 2),
    run([...chosen, "--all"], 2), run([...chosen, "--out", join(temp, "early.json")], 2),
  ])
  assert.match(overview, /1 test cannot be reused\n {2}extra\n[\s\S]*4 tests fit[\s\S]*--tests /)
  assert.doesNotMatch(overview + all, /--expect/)
  assert.match(all, /Nothing can be saved while a selected test does not fit/)
  assert.match(help, /Exit status is 2/)
  const { stamp, save: command } = JSON.parse(json)
  assert.equal(command, "qa " + chosen.join(" ") + " --expect " + stamp)
  assert.equal(cases().length, 5)
  const out = join(temp, "suite.json")
  const text = await run([...chosen, "--expect", stamp, "--out", out])
  assert.match(text, /Saved 4 tests for production\. Neither website was contacted/)
  const [taken, plan] = await Promise.all([run([...chosen, "--out", out], 2), run(["verify", "--file", out, "--plan"])])
  assert.match(taken, /new file/)
  assert.deepEqual(JSON.parse(plan).subjects.map((s: { id: string; plan: { tests: unknown[] } }) => [s.id, s.plan.tests.length]),
    [["staging", 4], ["production", 4]])
})
