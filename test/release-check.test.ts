import { release, saveCheck, sites, suite } from "./suite-fixture.ts"
import { temp } from "./support.ts"
import { register } from "./verify-fixture.ts"
import { linux } from "./work-fixture.ts"
import { addJourney, apk, simulatedPhoneSuite } from "./phone-suite-fixture.ts"
import type {} from "../examples/release-check.ts"
import assert from "node:assert/strict"
import { spawn } from "node:child_process"
import { once } from "node:events"
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs"
import { createServer } from "node:http"
import { join } from "node:path"
import { test, type TestContext } from "node:test"
import { setTimeout as delay } from "node:timers/promises"
import { unzipSync } from "fflate"
import { doctor } from "../src/android/driver.ts"
import { launch } from "../src/browser.ts"
import { storeTest } from "../src/collections.ts"
import { read, root, saveConfig, configPath } from "../src/local.ts"
import { configSchema } from "../src/model.ts"
import { frozen, plan } from "../src/plan.ts"
import { serve } from "../src/server.ts"
import { makeBundle, verifyPackage } from "../src/verify/bundle.ts"
import { open } from "../src/verify/jobs.ts"
import { verificationSchema } from "../src/verify/plan.ts"
import { finishRecord, latestRecords, startRecord, updateRecord } from "../src/verify/records.ts"
import { verify } from "../src/verify/run.ts"
import { hash } from "../src/work/projects.ts"

const example = join(root, "examples/release-check.ts")
let jobs = 0
type Child = ReturnType<typeof spawn>
type Job = { env?: NodeJS.ProcessEnv; script?: string; reports?: string; started?: (child: Child) => void; seen?: (child: Child) => void }

// Like a CI runner, start the job as the leader of its own process group.
async function job(args: string[], { env, script = example, reports = join(temp, "job-" + ++jobs), started, seen }: Job = {}) {
  const child = spawn(process.execPath, [script, ...args], {
    cwd: temp, detached: true, stdio: ["ignore", "pipe", "pipe"],
    env: { ...process.env, QA_REPORTS: reports, ...env },
  })
  started?.(child)
  let output = ""
  for (const stream of [child.stdout, child.stderr])
    stream.on("data", (chunk) => {
      output += chunk
      if (seen && /^Verification \S+$/m.test(output)) { seen(child); seen = undefined }
    })
  const [status, signal] = await once(child, "close")
  const text = (name: string) => readFileSync(join(reports, name), "utf8")
  return {
    status, signal, output, reports, text,
    id: /^Verification (\S+)$/m.exec(output)?.[1] ?? "",
    files: existsSync(reports) ? readdirSync(reports).sort() : [],
  }
}
const all = ["junit.xml", "report.zip", "result.txt"]
const selection = (input: unknown) => {
  const file = join(temp, "selection-" + ++jobs + ".json")
  writeFileSync(file, JSON.stringify(input))
  return file
}
const audit = (reports: string) => verifyPackage(readFileSync(join(reports, "report.zip")))
async function until(check: () => unknown) {
  for (let i = 0; i < 400; i++) { if (await check()) return; await delay(50) }
  assert.fail("Timed out waiting")
}

async function shopPage(t: TestContext) {
  const site = createServer((_, res) => {
    res.setHeader("Content-Type", "text/html")
    res.end('<!doctype html><html lang="en"><title>Shop</title><link rel="icon" href="data:,"><main><h1>Lamps</h1></main></html>')
  }).listen(0, "127.0.0.1")
  await once(site, "listening")
  t.after(() => { site.closeAllConnections(); site.close() })
  const config = read(configPath)
  config.environments.page = { url: "http://127.0.0.1:" + (site.address() as { port: number }).port + "/", screenshots: true }
  saveConfig(configSchema.parse(config))
  const save = async (name: string, text: string) => {
    const p = await plan({ target: "page", goal: "Check heading", widths: [390], usePi: false, assertions: [{ title: "Catalogue heading", selector: "h1", text }] })
    storeTest([name, frozen(p), p.revision])
  }
  await save("heading", "Lamps")
  return save
}

test("a selection downloaded from the app passes on a real page and API, with an audited ZIP", { timeout: 120000 }, async (t) => {
  const { calls } = await sites(t, "api")
  await shopPage(t)
  const ui = await serve(0)
  t.after(() => ui.close())
  const browser = await launch()
  t.after(() => browser.close())
  const page = await browser.newPage({ acceptDownloads: true })
  page.setDefaultTimeout(9000)
  await page.goto(ui.url + "/#runs/suite")
  await page.getByLabel("Selection JSON file").setInputFiles({
    name: "suite.json", mimeType: "application/json",
    buffer: Buffer.from(JSON.stringify({ ...suite({ environment: "page" }, { environment: "api", release }), title: "Release 2" })),
  })
  const downloading = page.waitForEvent("download")
  await page.getByRole("button", { name: "Download selection", exact: true }).click()
  const file = join(temp, "qa-suite.json")
  await (await downloading).saveAs(file)
  assert.deepEqual(calls, [])

  const pass = await job(["--file", "qa-suite.json"])
  assert.equal(pass.status, 0, pass.output)
  assert.deepEqual(calls, ["api /build", "api /health", "api /build"])
  assert.deepEqual(pass.files, all)
  const result = pass.text("result.txt")
  assert(pass.output.includes(result))
  assert.match(result, /^Result · pass · exit 0\nVerification \S+ · recorded as pass\n/)
  assert.match(result, /  pass · environment\/page\n  pass · environment\/api\n    Verified release rc-2 · matched before and after the tests\n/)
  const checked = audit(pass.reports)
  assert(checked.intact && checked.ready && checked.id === pass.id)
  assert(result.includes("SHA-256 " + checked.sha256))
  assert.equal((await open(pass.id)).verified!.result.title, "Release 2")
  const pictures = (reports: string) => Object.keys(unzipSync(readFileSync(join(reports, "report.zip")))).filter((f) => f.endsWith(".png")).length
  assert.equal(pictures(pass.reports), 0)

  // A second job cannot replace the first report or add a run.
  const before = all.map((name) => hash(readFileSync(join(pass.reports, name))))
  const again = await job(["--file", "qa-suite.json"], { reports: pass.reports })
  assert.equal(again.status, 2)
  assert.match(again.output, /already exists\. Set QA_REPORTS/)
  assert.deepEqual(all.map((name) => hash(readFileSync(join(pass.reports, name)))), before)
  assert.equal(latestRecords().length, 1)
  assert.equal(calls.length, 3)

  const evidence = await job(["--environment", "page"], { env: { QA_INCLUDE: "evidence" } })
  assert.equal(evidence.status, 0, evidence.output)
  assert(pictures(evidence.reports) > 0)
  assert.match(evidence.output, /report\.zip · evidence · audited/)
})

test("failures, a wrong release and a missing app are red and quote no page or API values", { timeout: 120000 }, async (t) => {
  const { state } = await sites(t, "shop", "api")
  const save = await shopPage(t)
  await save("wrong-heading", "ExpectedCanary")
  state.shop!.healthy = false
  state.api!.build = "ObservedCanary"
  const failed = await job(["--file", selection(suite({ environment: "shop" }, { environment: "page" }, { environment: "api", release }, { android: "absent" }))])
  assert.equal(failed.status, 1, failed.output)
  assert.deepEqual(failed.files, all)
  assert.match(failed.output, /Result · fail · exit 1/)
  assert.match(failed.output, /  fail · environment\/shop\n    shop-health · Failed · /)
  assert.match(failed.output, /  fail · environment\/page\n    wrong-heading · Failed · Catalogue heading/)
  assert.match(failed.output, /  inconclusive · environment\/api\n/)
  assert.match(failed.output, /  inconclusive · android\/absent\n    Overall result · Not verified · /)
  assert.doesNotMatch(failed.output + failed.text("junit.xml"), /Canary|Lamps/)
  assert(audit(failed.reports).intact)

  const release2 = await job(["--file", selection(suite({ environment: "api", release }))])
  assert.equal(release2.status, 2, release2.output)
  assert.match(release2.output, /Result · incomplete · exit 2/)
  assert.match(release2.text("junit.xml"), /tests="2" failures="0" errors="2"/)
})

test("two selections for different builds each name their release and only a proven one is verified", { timeout: 120000 }, async (t) => {
  const { state, calls } = await sites(t, "shop", "api")
  const wanted = (environment: string, expected: string) => ({ environment, release: { ...release, expected } })
  const check = async (input: unknown, status: number, ...lines: string[]) => {
    const done = await job(["--file", selection(input)])
    assert.equal(done.status, status, done.output)
    const result = done.text("result.txt")
    assert(done.output.includes(result))
    for (const line of lines) assert(result.includes("\n" + line + "\n"), line + "\n" + result)
    assert.doesNotMatch(result, /Canary|127\.0\.0\.1/)
    if (!lines.some((line) => line.includes("Verified release"))) assert.doesNotMatch(result, /Verified release/)
  }
  const verified = "    Verified release rc-2 · matched before and after the tests"
  const missed = (id: string, reason: string) => "    Expected release " + id + " · not verified · " + reason

  await check(suite(wanted("api", "rc-2")), 0, "  pass · environment/api\n" + verified)
  await check(suite(wanted("api", "rc-3")), 2, "  inconclusive · environment/api\n" + missed("rc-3", "a different release before the tests"))

  // A verified release says nothing about the tests, and one target nothing about another.
  state.api!.healthy = false
  await check(suite(wanted("api", "rc-2"), wanted("shop", "rc-3")), 1,
    "  fail · environment/api\n" + verified, "  inconclusive · environment/shop\n" + missed("rc-3", "a different release before the tests"))
  state.api!.healthy = true

  // A suite-wide check holds back every target, even one whose own release matched.
  calls.length = 0
  await check({ ...suite(wanted("api", "rc-2"), wanted("shop", "rc-3")), releaseWindow: true }, 2,
    missed("rc-2", "not read before the tests"), missed("rc-3", "a different release before the suite"))
  assert(!calls.some((call) => call.endsWith("/health")))
  await check({ ...suite(wanted("api", "rc-2")), releaseWindow: true }, 0, verified)

  // The site changes during its tests, then stops naming a release at all.
  state.api!.hold = (path) => { if (path === "/health") state.api!.build = "ObservedCanary" }
  await check(suite(wanted("api", "rc-2")), 2, missed("rc-2", "a different release after the tests"))
  state.api!.build = undefined!
  await check(suite(wanted("api", "rc-2")), 2, missed("rc-2", "no usable reading before the tests"))
})

test("a check that needs review exits 3 with all reports", { ...linux, timeout: 60000 }, async () => {
  register("uncontrolled")
  const review = await job(["uncontrolled", "--challenge"])
  assert.equal(review.status, 3, review.output)
  assert.match(review.output, /Result · review · exit 3[\s\S]*  review · project\/uncontrolled\n    Deliberate faults · Not verified · /)
  assert.deepEqual(review.files, all)
})

test("a local release check uses the desktop workspace only when explicitly selected", { timeout: 60000 }, async (t) => {
  const { calls } = await sites(t, "desktop")
  const file = selection(suite({ environment: "desktop" }))
  const env = {
    QA_WORKBENCH_HOME: "",
    XDG_CONFIG_HOME: join(temp, "desktop-config"),
    XDG_DATA_HOME: join(temp, "desktop-data"),
  }
  const args = ["--default-workspace", "--file", file]
  const missing = await job(args, { env })
  assert.equal(missing.status, 2)
  assert.match(missing.output, /default Workbench workspace is missing/)
  cpSync(join(temp, "config"), join(env.XDG_CONFIG_HOME, "qa-workbench"), { recursive: true })
  const ambiguous = await job(args, { env: { ...env, QA_WORKBENCH_HOME: temp } })
  assert.equal(ambiguous.status, 2)
  assert.match(ambiguous.output, /either --default-workspace or QA_WORKBENCH_HOME/)
  assert.equal((await job(["--file", file], { env })).status, 2)
  assert.deepEqual(calls, [])
  const pass = await job(args, { env })
  assert.equal(pass.status, 0, pass.output)
  assert.deepEqual(calls, ["desktop /health"])
  assert.equal(audit(pass.reports).intact, true)
  assert(existsSync(join(env.XDG_DATA_HOME, "qa-workbench", "work", "verifications.sqlite")))
  assert(!latestRecords(-1).some((r) => r.id === pass.id))
})

test("a mistake in the setup starts nothing and leaves no report that looks finished", { timeout: 60000 }, async (t) => {
  const { calls } = await sites(t, "shop")
  const count = latestRecords(-1).length
  const file = selection(suite({ environment: "shop" }))
  const cases: [string[], NodeJS.ProcessEnv, RegExp][] = [
    [[], {}, /Name what to check/],
    [["--file", file], { QA_WORKBENCH_HOME: "" }, /Set QA_WORKBENCH_HOME/],
    [["--file", file], { QA_WORKBENCH_HOME: join(temp, "typo") }, /no Workbench data/],
    [["--file", file], { QA_INCLUDE: "evidance" }, /Set QA_INCLUDE to evidence/],
    [["--file", file], { QA_REPORTS: join(temp, "none/reports") }, /Could not create/],
    [["--file", file, "--out=mine.zip"], {}, /Leave out --out\./],
    [["--file", file, "--plan"], {}, /Leave out --plan\./],
  ]
  await Promise.all(cases.map(async ([args, env, message]) => {
    const refused = await job(args, { env })
    assert.equal(refused.status, 2, refused.output)
    assert.match(refused.output, message)
    assert.deepEqual(refused.files, [])
  }))
  assert(!existsSync(join(temp, "typo")))
  await Promise.all([["--file", join(temp, "absent.json")], ["--help"], ["--list"], ["--file", file, "--expect", "0".repeat(64)]].map(async (args) => {
    const refused = await job(args)
    assert.equal(refused.status, 2, refused.output)
    assert.deepEqual(refused.files, ["result.txt"])
    assert.match(refused.text("result.txt"), /^Result · not started\n./)
  }))
  assert.deepEqual(calls, [])
  assert.equal(latestRecords(-1).length, count)
})

// A slow site keeps the run active until the test lets go of it.
async function slowSuite(t: TestContext) {
  const { state, calls } = await sites(t, "first", "slow", "last")
  let release = () => {}
  const held = new Promise<void>((resolve) => (release = resolve))
  state.slow!.hold = () => held
  t.after(() => release())
  return { calls, file: selection(suite({ environment: "first" }, { environment: "slow" }, { environment: "last" })) }
}

for (const signal of ["SIGTERM", "SIGINT", "SIGHUP"] as const)
  test("a job interrupted by " + signal + " stops its run and keeps the finished measurements", { timeout: 60000 }, async (t) => {
    const { calls, file } = await slowSuite(t)
    const stopped = await job(["--file", file], {
      seen: async (child) => {
        await until(() => calls.some((c) => c.startsWith("slow")))
        // Signal the whole group twice, as an impatient operator or runner does.
        process.kill(-child.pid!, signal)
        // Some runners also end each process with the job's environment.
        const children = "/proc/" + child.pid + "/task/" + child.pid + "/children"
        if (signal === "SIGTERM" && existsSync(children))
          for (const pid of readFileSync(children, "utf8").trim().split(" ")) if (pid) process.kill(Number(pid), signal)
        await delay(100)
        try { process.kill(-child.pid!, signal) } catch { /* Already finished. */ }
      },
    })
    assert.equal(stopped.status, 130, stopped.output)
    assert.deepEqual(stopped.files, all)
    assert.match(stopped.output, /Interrupted\. [\s\S]*Result · cancelled · exit 130/)
    assert.match(stopped.output, /  pass · environment\/first\n  cancelled · environment\/slow\n[\s\S]*  cancelled · environment\/last\n/)
    assert(!calls.some((c) => c.startsWith("last")))
    assert.equal(audit(stopped.reports).verdict, "cancelled")
    assert((await open(stopped.id)).progress.ended)
  })

test("a job interrupted before its run has an ID still stops that run", { timeout: 60000 }, async (t) => {
  const { file } = await slowSuite(t)
  const known = new Set(latestRecords(-1).map((r) => r.id))
  const reports = join(temp, "early")
  const early = await job(["--file", file], {
    reports,
    started: async (child) => {
      await until(() => existsSync(join(reports, "result.txt")))
      process.kill(-child.pid!, "SIGTERM")
    },
  })
  assert(early.output.indexOf("Interrupted") < early.output.indexOf("Verification"), early.output)
  assert.equal(early.status, 130, early.output)
  assert.deepEqual(early.files, all)
  const added = latestRecords(-1).filter((r) => !known.has(r.id))
  assert.deepEqual(added.map((r) => [r.id, r.phase]), [[early.id, "finished"]])
})

test("a stop on the last progress update preserves a finished test and skips later targets", async (t) => {
  const { calls } = await sites(t, "first", "last")
  for (const mode of ["more", "only", "release"]) {
    calls.length = 0
    const stop = new AbortController()
    const first = { environment: "first", ...(mode === "release" && { release }) }
    const input = mode === "only" ? suite(first) : suite(first, { environment: "last" })
    const { result } = await verify(input, {
      signal: stop.signal,
      progress(p, preview) {
        if (preview) startRecord(p)
        else updateRecord(p)
        const target = p.targets[0]!
        // All observations are in. The queue just published that it is idle.
        if (target.phase === "running" && target.runs?.length && !target.browser) stop.abort()
      },
    })
    assert(stop.signal.aborted)
    finishRecord(result.id, result)
    const { progress, verified } = await open(result.id)
    assert.equal(progress.phase, "finished")
    assert.deepEqual(calls, mode === "release" ? ["first /build", "first /health"] : ["first /health"])
    assert.equal(progress.targets[0]!.phase, mode === "release" ? "cancelled" : "measured")
    assert.equal(result.items[0]!.rows[0]!.status, "pass")
    // A pinned release still needs a reading after the tests to count as a pass.
    assert.deepEqual(result.items.map((i) => i.verdict),
      mode === "only" ? ["pass"] : [mode === "release" ? "cancelled" : "pass", "cancelled"])
    const proof = verifyPackage(makeBundle(verified!, "evidence"))
    assert(proof.intact, proof.reasons.join(", "))
    assert.equal(proof.verdict, mode === "only" ? "pass" : "cancelled")
  }
})

test("a job killed outright leaves an unfinished note and a run that can be collected", { timeout: 60000 }, async (t) => {
  const { state, calls } = await sites(t, "slow")
  let release: () => void = () => {}
  const held = new Promise<void>((resolve) => (release = resolve))
  state.slow!.hold = () => held
  t.after(release)
  const killed = await job(["--environment", "slow"], {
    seen: async (child) => { await until(() => calls.length); process.kill(-child.pid!, "SIGKILL") },
  })
  assert.equal(killed.signal, "SIGKILL")
  assert.match(killed.text("result.txt"), new RegExp("^Result · not finished\nVerification " + killed.id + "\n[\\s\\S]*--stop " + killed.id))
  assert.equal((await open(killed.id)).progress.ended, undefined)
  // The same scope cannot start twice while that run is active.
  const second = await job(["--environment", "slow"])
  assert.equal(second.status, 2)
  assert.match(second.output, /already running/)
  release()
  assert.equal((await open(killed.id, true)).verified!.result.verdict, "pass")
})

// A stand-in for the CLI that damages one answer of the real one. Each fault
// happens after the run itself has passed, so the cases can share one run.
const faulty = String.raw`
import { spawnSync } from "node:child_process"
import { appendFileSync, rmSync } from "node:fs"
const args = process.argv.slice(2)
if (args.includes("--background") && process.env.RUN) {
  if (process.env.FAULT === "lost-after-id") {
    process.stdout.write(JSON.stringify({ id: process.env.RUN }), () => process.kill(process.pid, "SIGKILL"))
    await new Promise(() => {})
  }
  console.log(JSON.stringify({ id: process.env.RUN }))
  process.exit()
}
const real = spawnSync(process.execPath, [process.env.REAL_CLI, ...args], { encoding: "utf8", stdio: ["ignore", "pipe", "inherit"] })
const after = (name) => args[args.indexOf(name) + 1]
const fault = process.env.FAULT
let { stdout, status } = real
if (args.includes("--background") && fault === "lost-id" && status === 0) {
  process.kill(process.ppid, "SIGTERM")
  process.kill(process.pid, "SIGKILL")
}
if (args.includes("--result")) {
  if (fault === "zip") appendFileSync(after("--out"), "x")
  if (fault === "no-zip") rmSync(after("--out"))
  if (fault === "no-junit") rmSync(after("--junit"))
  if (fault === "silent") stdout = ""
  if (fault === "review") stdout = stdout.replace('"verdict": "pass"', '"verdict": "review"')
  if (fault === "other") stdout = stdout.replace(/"id": "[^"]+"/, '"id": "10000000-0000-4000-8000-000000000000"')
  if (fault === "crash") status = 7
}
if (args.includes("--audit") && fault === "audit") stdout = stdout.replace('"ready": true', '"ready": false')
process.stdout.write(stdout)
process.exitCode = status
`
test("a lost or altered report, result or audit after a pass never exits 0", { timeout: 120000 }, async (t) => {
  await sites(t, "shop")
  const copy = join(temp, "faulty")
  for (const dir of ["examples", "src"]) mkdirSync(join(copy, dir), { recursive: true })
  writeFileSync(join(copy, "package.json"), '{"type":"module"}')
  cpSync(example, join(copy, "examples/release-check.ts"))
  writeFileSync(join(copy, "src/cli.ts"), faulty)
  const file = selection(suite({ environment: "shop", release }))
  const run = (FAULT: string, RUN = "") =>
    job(["--file", file], { script: join(copy, "examples/release-check.ts"), env: { FAULT, RUN, REAL_CLI: join(root, "src/cli.ts") } })
  const { status, id, output } = await run("none")
  assert.equal(status, 0, output)
  assert.match(output, /Verified release rc-2/)
  assert.equal((await run("none", id)).status, 0)
  // The real worker received the request, but the command died before the
  // parent could learn its ID. Never submit that work a second time.
  const known = new Set(latestRecords(-1).map((r) => r.id))
  const unknown = await run("lost-id")
  assert.equal(unknown.status, 2, unknown.output)
  assert.match(unknown.text("result.txt"), /^Result · start unconfirmed\n.*qa verify --list/)
  const added = latestRecords(-1).filter((r) => !known.has(r.id))
  assert.equal(added.length, 1)
  assert.equal((await open(added[0]!.id, true)).verified!.result.verdict, "pass")
  // The submitter can die after writing its reply. Collect the known run,
  // but never let a successful measurement turn a killed job green.
  const interrupted = await run("lost-after-id", id)
  assert.equal(interrupted.status, 130, interrupted.output)
  assert.deepEqual(interrupted.files, all)
  assert.equal(audit(interrupted.reports).id, id)
  assert.match(interrupted.text("result.txt"), /^Result · cancelled · exit 130[\s\S]*recorded as pass/)
  assert.equal(latestRecords(-1).length, known.size + 1)
  await Promise.all(Object.entries({
    zip: /saved ZIP failed its audit/, "no-zip": /saved ZIP failed its audit/, "no-junit": /No JUnit file/,
    silent: /without a result/, review: /different result/, other: /without a result/, crash: /exit status contradicts/, audit: /different result/,
  }).map(async ([fault, message]) => {
    const damaged = await run(fault, id)
    assert.equal(damaged.status, 2, fault + damaged.output)
    assert.match(damaged.text("result.txt"), /^Result · incomplete · exit 2\n/, fault)
    assert.match(damaged.text("result.txt"), message, fault)
    assert.doesNotMatch(damaged.text("result.txt"), /Verified release/, fault)
    if (fault !== "no-junit") assert.match(damaged.text("result.txt"), /Expected release rc-2 · not verified · it matched, but/, fault)
  }))
})

test("the guide shows valid selections and names files that exist", () => {
  const guide = readFileSync(join(root, "docs/ci.md"), "utf8")
  const blocks = [...guide.matchAll(/```json\n([\s\S]+?)```/g)].map((m) => m[1]!.replace(/^ {3}/gm, ""))
  const entries = [...guide.matchAll(/^\|[^|]+\| `(\{.+?\})`/gm)].map((m) => JSON.parse(m[1]!))
  assert.equal(blocks.length, 1)
  assert.equal(entries.length, 3)
  verificationSchema.parse(JSON.parse(blocks[0]!))
  verificationSchema.parse(suite(...entries))
  for (const [, link] of guide.matchAll(/\]\(([^)#]+)/g)) assert(existsSync(join(root, "docs", link!)), link)
  const commands = guide.match(/node "\$QA_ROOT\/[^"]+"/g)!
  for (const command of commands) assert(existsSync(join(root, command.slice(15, -1))), command)
})

simulatedPhoneSuite()
test("Android journeys report each step and hold back the pass with the site", { timeout: 120000, skip: !(await doctor()).ok && "No private namespace or KVM device on this machine." }, async (t) => {
  await sites(t, "shop")
  await addJourney("timer", apk("1.0"))
  const file = selection(suite({ environment: "shop" }, { android: "timer" }))
  const pass = await job(["--file", file])
  assert.equal(pass.status, 0, pass.output)
  assert.match(pass.output, /  pass · android\/timer\n  pass · environment\/shop\n/)
  await addJourney("timer", apk("1.1", "Open"))
  const failed = await job(["--file", file])
  assert.equal(failed.status, 1, failed.output)
  assert.match(failed.output, /  fail · android\/timer\n    .*Open.* · Failed · .*\n  pass · environment\/shop\n/)
  assert.match(failed.output, /1 not run/)
})
