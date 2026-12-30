import { temp } from "./support.ts"
import { linux } from "./work-fixture.ts"
import { cli, register, setup } from "./verify-fixture.ts"
import { accessible, fits } from "./web-checks.ts"
import assert from "node:assert/strict"
import { spawn, spawnSync } from "node:child_process"
import { randomUUID } from "node:crypto"
import { once } from "node:events"
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs"
import { createServer } from "node:http"
import { homedir } from "node:os"
import { join } from "node:path"
import { DatabaseSync } from "node:sqlite"
import { test } from "node:test"
import { setTimeout as delay } from "node:timers/promises"
import axe from "axe-core"
import { PNG } from "pngjs"
import { phoneDir, phoneResult } from "../src/android/evidence.ts"
import { launch } from "../src/browser.ts"
import { storeTest } from "../src/collections.ts"
import { configDir, root, saveConfig } from "../src/local.ts"
import { configSchema } from "../src/model.ts"
import { frozen, plan } from "../src/plan.ts"
import { serve } from "../src/server.ts"
import { execute, open } from "../src/verify/jobs.ts"
import { junit, unfinishedJunit } from "../src/verify/junit.ts"
import { latestRecords, startRecord } from "../src/verify/records.ts"
import { reopen } from "../src/verify/reopen.ts"
import { checkedResult, totals, type Target } from "../src/verify/result.ts"
import { evidenceDir, workDir } from "../src/work/artifacts.ts"
import { recent } from "../src/work/store.ts"

const format = "qa.verify/v1"
const id = (n: number) => "10000000-0000-4000-8000-" + String(n).padStart(12, "0")
const digest = "d".repeat(64)
const sha = "a".repeat(40)

// An independent parser rebuilds the counts from the elements, like a CI
// system would, and compares them with every advertised attribute.
const reader = String.raw`
import json, sys, xml.etree.ElementTree as ET
r = ET.fromstring(sys.stdin.buffer.read())
assert r.tag == "testsuites"
def number(cases, tag): return sum(c.find(tag) is not None for c in cases)
def check(node, cases):
    assert int(node.get("tests")) == len(cases) > 0
    for field, tag in (("failures","failure"),("errors","error"),("skipped","skipped")):
        assert int(node.get(field)) == number(cases, tag), field
    float(node.get("time"))
check(r, r.findall("./testsuite/testcase"))
suites, seen = [], set()
for s in r.findall("testsuite"):
    cases = s.findall("testcase")
    check(s, cases)
    items = []
    for c in cases:
        key = (c.get("classname"), c.get("name"))
        assert key not in seen, key
        seen.add(key)
        float(c.get("time"))
        assert len(c) <= 1
        x = c[0] if len(c) else None
        items.append(dict(name=c.get("name"), time=float(c.get("time")), outcome="pass" if x is None else x.tag,
          type=None if x is None else x.get("type"), message=None if x is None else x.get("message"),
          body=None if x is None else (x.text or "").strip()))
    suites.append(dict(name=s.get("name"), cases=items,
      properties={p.get("name"): p.get("value") for p in s.findall("./properties/property")}))
print(json.dumps(dict(name=r.get("name"), suites=suites, tests=int(r.get("tests")), failures=int(r.get("failures")),
  errors=int(r.get("errors")), skipped=int(r.get("skipped")))))
`
type Parsed = {
  name: string
  tests: number
  failures: number
  errors: number
  skipped: number
  suites: {
    name: string
    properties: Record<string, string>
    cases: { name: string; time: number; outcome: string; type: string; message: string; body: string }[]
  }[]
}
function parse(xml: string | Buffer): Parsed {
  const p = spawnSync("python3", ["-I", "-c", reader], { input: xml, encoding: "utf8", timeout: 10000 })
  assert.equal(p.status, 0, p.stderr)
  return JSON.parse(p.stdout)
}
const outcomes = (p: Parsed, suite = 0) => p.suites[suite]!.cases.map((c) => [c.name, c.outcome, c.type])

const normal = { id: "unit", title: "unit", status: "pass" } as const
function project(name: string, extra: Partial<Target> = {}): Target {
  return {
    id: name,
    title: name,
    kind: "project",
    commit: sha,
    verdict: "pass",
    issues: [],
    rows: [normal],
    tests: { passed: 1, failed: 0, skipped: 0 },
    ...extra,
  }
}
function report(items: Target[], title = "Release") {
  const result = checkedResult({
    format: "qa.verification/v1",
    id: id(1),
    stamp: "f".repeat(64),
    title,
    started: "2026-03-16T12:34:56.000Z",
    ended: "2026-03-16T12:35:58.500Z",
    ...totals(items),
    items: items.map((s, i) => ({
      ...(s.kind === "project" && {
        work: id(i + 10),
        proof: { folder: "proof/" + String(i + 1).padStart(2, "0") + "/", verified: 3 },
      }),
      ...s,
    })),
  })
  const { xml } = junit({ result, proofs: [] })
  return { xml, parsed: parse(xml) }
}

test("only a current pass is green and one cause gives one entry", () => {
  const { parsed } = report([
    project("good", { omitted: ["publish"], trackedChanges: true }),
    project("broken", {
      verdict: "fail",
      tests: { passed: 1, failed: 2, skipped: 0 },
      rows: [
        { ...normal, status: "fail", reason: "2 failed, 1 passed, 0 skipped.", confirmation: "reproduced", failures: ["tax", "total"] },
        { ...normal, id: "file", title: "file" },
      ],
      criteria: [
        { text: "Private requirement", checks: ["unit"], outcome: "fail" },
        { text: "Private requirement", checks: [], outcome: "inconclusive" },
      ],
      issues: ["No assigned proof for 1 acceptance criterion."],
      next: "Inspect the failing examples.",
    }),
    project("disputed", { verdict: "review", issues: ["unit · This commit both passed and failed the same check."] }),
    project("moved", { verdict: "inconclusive", issues: ["The selected revision changed while work was running."] }),
    project("unproven", { verdict: "inconclusive", proof: undefined, issues: ["The proof is missing, incomplete or changed."] }),
    { kind: "project", id: "blocked", title: "blocked", verdict: "inconclusive", proof: undefined, rows: [], issues: ["Not registered."] },
    { kind: "project", id: "stopped", title: "stopped", verdict: "cancelled", proof: undefined, rows: [], issues: ["Stopped before this target started."] },
    { kind: "project", id: "lost-failure", title: "lost", verdict: "fail", proof: undefined, rows: [], issues: ["The work could not be read."] },
    { kind: "collection", id: "empty", title: "empty", verdict: "inconclusive", rows: [], issues: ["No saved tests in this selection."] },
    {
      kind: "collection",
      id: "mixed",
      title: "mixed",
      verdict: "inconclusive",
      issues: [],
      proof: { folder: "proof/10/", verified: 1 },
      rows: [
        { ...normal, id: "ready", title: "ready", run: id(50), simulated: true },
        ...(["separate", "agent", "unavailable", "withdrawn", "review", "cancelled"] as const).map((status) => ({
          ...normal,
          id: status,
          title: status,
          status,
        })),
      ],
    },
    project("faults", {
      verdict: "review",
      challenge: {
        profile: digest,
        uncovered: [],
        faults: [
          { id: "caught", check: "unit", title: "Caught", state: "caught", reason: "Caught", fingerprint: digest, patch: digest, work: id(70), proof: { folder: "controls/11/01/", verified: 2 } },
          { id: "missed", check: "unit", title: "Missed", state: "missed", reason: "The tests passed", fingerprint: digest, patch: digest, work: id(71), proof: { folder: "controls/11/02/", verified: 2 } },
        ],
      },
    }),
    project("changed", {
      verdict: "review",
      reference: "b".repeat(40),
      rows: [{ ...normal, comparison: "improved", movement: { nowPassing: ["tax"], newFailures: [], stillFailing: [] } }],
      changes: {
        from: "parent", base: sha, files: 2, review: true, attention: [],
        added: [{ check: "unit", files: { count: 1, examples: ["src/a.ts"] } }],
        tests: {
          outside: { count: 1, examples: ["test/other.ts"] },
          selected: { count: 0, examples: [] }, removed: { count: 0, examples: [] }, partial: { count: 0, examples: [] },
        },
      },
    }),
  ])
  assert.deepEqual(outcomes(parsed, 11), [["unit", "pass", null], ["Overall result", "error", "qa.review"]])
  assert.match(parsed.suites[11]!.cases[1]!.message, /outside the selected checks · test\/other\.ts/)
  assert.doesNotMatch(parsed.suites[11]!.cases[1]!.body, /Added unit/)
  assert.deepEqual(outcomes(parsed), [["unit", "pass", null]])
  assert.equal(parsed.suites[0]!.properties["qa.excluded.checks"], "publish")
  assert.equal(parsed.suites[0]!.properties["qa.excluded.tracked-edits"], "true")
  assert.deepEqual(outcomes(parsed, 1), [
    ["unit", "failure", "qa.fail"],
    ["file", "pass", null],
    ["Criterion 2", "error", "qa.coverage-gap"],
  ])
  const failed = parsed.suites[1]!.cases[0]!
  assert.equal(failed.message, "Failed · 2 failed, 1 passed, 0 skipped.")
  assert.match(failed.body, /Reproduced in a second clean copy\nFailed test · tax\nFailed test · total/)
  assert(failed.body.includes("qa work show " + id(11) + " --summary\nNext · Inspect the failing examples."))
  assert.doesNotMatch(JSON.stringify(parsed), /Private requirement/)
  assert.deepEqual(outcomes(parsed, 2), [["unit", "error", "qa.review"]])
  assert.match(parsed.suites[2]!.cases[0]!.message, /both passed and failed/)
  assert.deepEqual(outcomes(parsed, 3), [["unit", "pass", null], ["Overall result", "error", "qa.inconclusive"]])
  assert.deepEqual(outcomes(parsed, 4), [["unit", "error", "qa.inconclusive"]])
  assert.equal(parsed.suites[4]!.properties["qa.proof.verified"], "0")
  assert.deepEqual(outcomes(parsed, 5), [["Overall result", "error", "qa.inconclusive"]])
  assert.deepEqual(outcomes(parsed, 6), [["Overall result", "error", "qa.cancelled"]])
  assert.deepEqual(outcomes(parsed, 7), [["Overall result", "failure", "qa.fail"]])
  assert.match(parsed.suites[8]!.cases[0]!.message, /No saved tests/)
  assert.deepEqual(
    outcomes(parsed, 9).map(([name, outcome]) => name + " " + outcome),
    ["ready pass", ...["separate", "agent", "unavailable", "withdrawn", "review", "cancelled"].map((s) => s + " error")],
  )
  assert.equal(parsed.suites[9]!.properties["qa.simulated"], "ready")
  assert.deepEqual(outcomes(parsed, 10), [
    ["unit", "pass", null],
    ["Deliberate fault missed · Missed", "error", "qa.fault-missed"],
  ])
  assert.equal(parsed.skipped, 0)
})

test("hostile names stay valid and private, and the file cannot contradict a verdict", () => {
  const secrets = [
    "ghp_" + "Ab1".repeat(12),
    "hunter-two",
    "eyJhbGciOiJIUzI1NiIsInR5.eyJzdWIiOiIxMjM0NTY3ODkw.SflKxwRJSMeKKF2QT4",
    homedir() + "/checkout/app",
    configDir + "/accounts/admin",
    "/opt/actions-runner/_work/app",
    "C:\\agent\\_work\\app",
    "person@example.test",
    "https://user:pw@host.invalid/x?key=1",
  ]
  const { xml, parsed } = report(
    [
      project("shop", {
        title: 'Shop "quoted" & <b>bold</b> ]]>',
        verdict: "fail",
        tests: { passed: 0, failed: 9, skipped: 0 },
        rows: [
          {
            ...normal,
            title: "Größe 数量 🧪 \u001b[31mred\u001b[0m \u001b]0;title\u0007 a\u0000b\uFFFFc\uD800d\u202e ##vso[task.complete] ]]>",
            status: "fail",
            reason: "pass\u200bword=" + secrets[1] + "\r\n::error::injected",
            failures: [
              ...secrets.map((s, i) => "case " + i + " " + (i === 1 ? "API_TOKEN: " : "") + s),
              "GET /items/3 <returns> 'ok' & \"done\"",
              "x".repeat(6000),
              "extra",
            ],
          },
        ],
      }),
    ],
    "<!DOCTYPE x [<!ENTITY a 'b'>]> &a;",
  )
  assert.equal(parsed.name, "QA Workbench · <!DOCTYPE x [<!ENTITY a 'b'>]> &a;")
  assert.equal(parsed.suites[0]!.properties["qa.target.title"], 'Shop "quoted" & <b>bold</b> ]]>')
  const [failed] = parsed.suites[0]!.cases
  assert.equal(failed!.name, "unit · Größe 数量 🧪 red a bcd # #vso[task.complete] ]]>")
  for (const s of secrets) assert(!xml.includes(s), s)
  assert.doesNotMatch(xml, /_work|hunter|host\.invalid|\u001b|\u202e/)
  assert(failed!.body.includes("GET /items/3 <returns> 'ok' & \"done\""))
  assert.match(failed!.body, /Failed test · 2 more/)
  assert.doesNotMatch(failed!.body, /^::/m)
  assert(failed!.body.split("\n").every((line) => [...line].length < 240))

  const started = { id: id(1), title: "Interrupted", started: "2026-03-16T12:34:56.000Z" }
  const none = parse(unfinishedJunit({ ...started, targets: [] }, "The record changed.").xml)
  assert.equal(none.errors, 1)
  // A result that was edited after checking cannot be exported as a pass.
  const ok = checkedResult({
    format: "qa.verification/v1", ...started, ended: started.started, stamp: digest,
    ...totals([project("ok")]),
    items: [{ ...project("ok"), work: id(2), proof: { folder: "proof/01/", verified: 1 } }],
  })
  assert.equal(parse(junit({ result: ok, proofs: [] }).xml).errors, 0)
  for (const edit of [
    (v: typeof ok) => (v.items[0]!.rows = []),
    (v: typeof ok) => delete v.items[0]!.proof,
    (v: typeof ok) => (v.verdict = "fail"),
    (v: typeof ok) => (v.items[0]!.issues = ["Unexplained"]),
  ]) {
    const v = structuredClone(ok)
    edit(v)
    assert.throws(() => junit({ result: v, proofs: [] }))
  }
})

test("an Android journey has one red step, and lost screenshots remove its passes", () => {
  const verification = randomUUID()
  const steps = ["Open", "Save", "See", "Close"].map((title) => ({ action: "tap" as const, title }))
  const app = {
    name: "phone", title: "Phone", package: "org.example.notes", version: "1.2 <beta>",
    sha256: digest, size: 100, identity: digest, steps,
  }
  mkdirSync(phoneDir(verification), { recursive: true })
  const image = PNG.sync.write(new PNG({ width: 540, height: 1140 }))
  for (const file of ["01.png", "02.png"]) writeFileSync(join(phoneDir(verification), file), image)
  const observations = (["pass", "fail"] as const).map((status, index) => ({
    index, status, title: steps[index]!.title, image: "0" + (index + 1) + ".png",
    reason: status === "pass" ? "Tapped the control." : "The control was missing.",
  }))
  const { target, proof } = phoneResult(verification, app, { observations }, "proof/01/")
  const now = new Date().toISOString()
  const result = checkedResult({
    format: "qa.verification/v1", id: verification, title: "Phone", stamp: digest, started: now, ended: now,
    ...totals([target]), items: [JSON.parse(JSON.stringify(target))],
  })
  const parsed = parse(junit({ result, proofs: [proof] }).xml)
  assert.deepEqual(parsed.suites[0]!.cases.map((c) => c.name + " " + c.outcome), [
    "step-01 · Open pass", "step-02 · Save failure", "step-03 · See skipped", "step-04 · Close skipped",
  ])
  assert.equal(parsed.suites[0]!.cases[1]!.message, "Failed · The control was missing.")
  assert.equal(parsed.suites[0]!.properties["qa.android.version"], "1.2 <beta>")
  assert.deepEqual([parsed.failures, parsed.errors, parsed.skipped], [1, 0, 2])
  assert.equal(parse(junit(reopen(result)).xml).failures, 1)
  rmSync(join(phoneDir(verification), "01.png"))
  const lost = parse(junit(reopen(result)).xml)
  assert.deepEqual(lost.suites[0]!.cases.map((c) => c.outcome), ["error", "failure", "skipped", "skipped"])

  // Stopping before the second step leaves one error, not one per unseen step.
  writeFileSync(join(phoneDir(verification), "01.png"), image)
  const stopped = phoneResult(
    verification, app, { observations: observations.slice(0, 1), error: "Android journey cancelled." }, "proof/01/", true,
  )
  const cancelled = checkedResult({ ...result, ...totals([stopped.target]), items: [JSON.parse(JSON.stringify(stopped.target))] })
  const partial = parse(junit({ result: cancelled, proofs: [stopped.proof] }).xml)
  assert.equal(partial.suites[0]!.cases[1]!.type, "qa.cancelled")
  assert.equal(partial.skipped, 2)
})

test(
  "the CLI checks destinations before work and keeps exit codes for fresh, reopened, lost and changed results",
  { ...linux, timeout: 90000 },
  () => {
    const { commit } = register("ci")
    const dir = mkdtempSync(join(temp, "junit-"))
    const file = (name: string) => join(dir, name)
    const read = (name: string) => parse(readFileSync(file(name)))
    writeFileSync(file("taken.xml"), "keep")
    symlinkSync(file("absent.xml"), file("link.xml"))
    symlinkSync(dir, join(temp, "same-folder"))
    for (const args of [
      ["--junit", file("taken.xml")],
      ["--junit", file("link.xml")],
      ["--junit", join(dir, "absent", "x.xml")],
      ["--junit", ""],
      ["--junit", file("a"), "--out", join(temp, "same-folder", "a")],
      ["--junit", file("x.xml"), "--out", file("taken.xml")],
      ["--junit", file("x.xml"), "--plan"],
      ["--junit", file("x.xml"), "--background"],
    ])
      assert(cli(["ci", ...args], 2).error, args.join(" "))
    assert.equal(recent("ci").length, 0)
    assert.deepEqual(latestRecords(), [])
    assert.equal(readFileSync(file("taken.xml"), "utf8"), "keep")
    assert(!existsSync(file("absent.xml")) && !existsSync(file("x.xml")))

    const first = cli(["ci", "--junit", file("pass.xml"), "--out", file("pass.zip")])
    assert.equal(first.bundle.intact, true)
    const { saved, path, tests, failures, errors, skipped } = first.junit
    assert.deepEqual([saved, path, tests, failures, errors, skipped], [true, file("pass.xml"), 1, 0, 0, 0])
    assert.equal(statSync(file("pass.xml")).mode & 0o777, 0o600)
    const pass = read("pass.xml")
    assert.deepEqual(outcomes(pass), [["persist · A reviewer can save", "pass", null]])
    assert(pass.suites[0]!.cases[0]!.time > 0)
    assert.equal(pass.suites[0]!.properties["qa.commit"], first.items[0].commit)

    commit("no")
    const run = (status: number, ...args: string[]) => {
      const p = spawnSync(process.execPath, [join(root, "src/cli.ts"), "verify", ...args], { encoding: "utf8", timeout: 30000 })
      assert.equal(p.status, status, p.stderr + p.stdout)
      return p.stdout
    }
    const brief = run(1, "ci", "--brief", "--junit", file("fail.xml"))
    assert.match(brief, /^# QA · fail[\s\S]*JUnit XML saved · 1 case · 1 failed · 0 unverified · 0 not run\n$/)
    const failed = read("fail.xml").suites[0]!.cases[0]!
    assert.equal(failed.outcome, "failure")
    assert.match(failed.body, /Reproduced in a second clean copy\nFailed test · The reviewer <can> save/)
    assert(!readFileSync(file("fail.xml"), "utf8").includes("Private diagnostic canary"))

    rmSync(evidenceDir(first.items[0].work), { recursive: true })
    const lost = cli(["--result", first.id, "--wait", "--junit", file("lost.xml")], 2)
    assert.equal(lost.junit.errors, 1)
    assert.match(read("lost.xml").suites[0]!.cases[0]!.body, /Not verified · .*\nRecorded outcome · pass/)

    const gap = cli(["ci", "--requirement", "-", "--junit", file("gap.xml")], 1, root, "# Save\n- [persist] Saves\n- Tell the customer")
    assert.equal(gap.items[0].criteria.length, 2)
    assert.deepEqual(outcomes(read("gap.xml")).map((c) => c[2]), ["qa.fail", "qa.coverage-gap"])

    const db = new DatabaseSync(join(workDir, "verifications.sqlite"))
    try {
      db.prepare("UPDATE verification SET result=replace(result,'\"fail\"','\"pass\"') WHERE id=?").run(gap.id)
    } finally {
      db.close()
    }
    assert.match(cli(["--result", gap.id, "--junit", file("changed.xml")], 2).error, /changed since completion/)
    assert.match(read("changed.xml").suites[0]!.cases[0]!.message, /changed since completion/)
    assert.match(cli(["--result", randomUUID(), "--junit", file("unknown.xml")], 2).error, /not found/)
    assert(!existsSync(file("unknown.xml")))

    const progress = {
      id: randomUUID(), title: "Interrupted", stamp: "9".repeat(64), started: new Date().toISOString(),
      targets: ["one", "two"].map((id) => ({ kind: "project" as const, id, title: id, phase: "running" as const })),
    }
    startRecord(progress)
    const active = cli(["--result", progress.id, "--junit", file("active.xml")], 2)
    assert.match(active.junit.error, /--wait/)
    assert(!existsSync(file("active.xml")))
    const store = new DatabaseSync(join(workDir, "verifications.sqlite"))
    try {
      store.prepare("UPDATE verification SET owner=? WHERE id=?").run(process.pid + "/0/other-boot", progress.id)
    } finally {
      store.close()
    }
    assert.match(run(2, "--result", progress.id, "--wait", "--brief", "--junit", file("interrupted.xml")), /2 unverified/)
    assert.deepEqual(read("interrupted.xml").suites.map((s) => s.name), ["project/one", "project/two"])
  },
)

test(
  "the script in the CI guide reports a pass, a rejected scope and a job stopped by a signal",
  { ...linux, timeout: 90000 },
  async () => {
    const guide = readFileSync(join(root, "docs/ci.md"), "utf8")
    const script = /<!-- release-check -->\n```bash\n([\s\S]+?)\n```/.exec(guide)?.[1]
    assert(script)
    const file = join(temp, "release-check.sh")
    writeFileSync(file, script + "\n")
    async function run(name: string, args: string[], started?: (id: string, stop: () => void) => void) {
      const reports = join(temp, name)
      const child = spawn("bash", [file, ...args], {
        cwd: temp,
        env: { ...process.env, QA_ROOT: root, QA_REPORTS: reports },
      })
      let output = ""
      const collect = (chunk: Buffer) => {
        output += chunk
        const id = /^Verification (\S+)$/m.exec(output)?.[1]
        if (id && started) {
          started(id, () => child.kill("SIGTERM"))
          started = undefined
        }
      }
      child.stdout.on("data", collect)
      child.stderr.on("data", collect)
      const [status] = await once(child, "close")
      return { status, reports, output }
    }
    register("scripted")
    const pass = await run("ci-pass", ["scripted"])
    assert.equal(pass.status, 0, pass.output)
    assert.equal(parse(readFileSync(join(pass.reports, "junit.xml"))).errors, 0)
    assert.match(pass.output, /# QA · pass/)
    assert(existsSync(join(pass.reports, "report.zip")))
    assert.equal((await run("ci-pass", ["scripted"])).status, 2)
    const rejected = await run("ci-rejected", ["scripted", "--checks", "persist,persist"])
    assert.equal(rejected.status, 2)
    assert(!existsSync(join(rejected.reports, "junit.xml")))

    register("slow", "yes", 60000)
    const stopped = await run("ci-stopped", ["slow", "scripted"], async (id, stop) => {
      while (!(await open(id)).progress.targets[0]?.work) await delay(50)
      await delay(300)
      stop()
    })
    assert.equal(stopped.status, 130, stopped.output)
    const parsed = parse(readFileSync(join(stopped.reports, "junit.xml")))
    assert.deepEqual(outcomes(parsed), [["persist · A reviewer can save", "error", "qa.cancelled"]])
    assert.match(parsed.suites[0]!.cases[0]!.body, /No result before the run stopped/)
    assert.deepEqual(outcomes(parsed, 1), [["Overall result", "error", "qa.cancelled"]])
  },
)

test(
  "a deployment report names failed web and API checks without values, and downloads on a small screen",
  { timeout: 90000 },
  async (t) => {
    const site = createServer((req, res) => {
      if (req.url === "/state") {
        res.setHeader("Content-Type", "application/json")
        return res.end(JSON.stringify({ version: "ObservedCanary" }))
      }
      res.setHeader("Content-Type", "text/html")
      res.end('<!doctype html><title>Store</title><link rel="icon" href="data:,"><h1>PageCanary</h1>')
    })
    site.listen(0, "127.0.0.1")
    await once(site, "listening")
    t.after(() => {
      site.closeAllConnections()
      site.close()
    })
    const url = "http://127.0.0.1:" + (site.address() as { port: number }).port + "/"
    saveConfig(
      configSchema.parse({
        environments: {
          stage: {
            url,
            screenshots: true,
            sources: { state: { kind: "http", path: "/state", title: "State", format: "json", showValues: true } },
          },
        },
      }),
    )
    setup("group")
    const web = await plan({
      target: "stage", goal: "Check heading", widths: [390], usePi: false,
      assertions: [{ title: "Catalog heading", selector: "h1", text: "ExpectedCanary" }],
    })
    storeTest(["heading", frozen(web), web.revision], ["group"])
    const api = await plan({
      target: "stage", goal: "Check state", usePi: false,
      probes: [
        { id: "version", title: "Release version", read: { op: "equals", source: "state", path: "/version", value: "ExpectedCanary" } },
        { id: "status", title: "State responds", read: { op: "status", source: "state", value: 200 } },
      ],
    })
    storeTest(["state", frozen(api), api.revision], ["group"])
    const { result } = await execute({ input: { format, environment: "stage" } })
    assert.equal(result.verdict, "fail", JSON.stringify(result.items))
    assert(JSON.stringify(result).includes("Canary"))

    const ui = await serve(0)
    t.after(() => ui.close())
    const path = ui.url + "/api/verify/" + result.id + "/junit.xml"
    assert.equal((await fetch(path)).status, 403)
    const key = (await (await fetch(ui.url)).text()).match(/name="qa-key" content="([^"]+)"/)![1]!
    const response = await fetch(path, { headers: { "X-QA-Key": key } })
    assert.equal(response.status, 200)
    assert.equal(response.headers.get("content-type"), "application/xml; charset=utf-8")
    const xml = await response.text()
    assert.doesNotMatch(xml, /Canary|shot-|\.png/)
    assert(!xml.includes(url))
    const parsed = parse(xml)
    assert.equal(parsed.suites[0]!.name, "environment/stage")
    const cases = Object.fromEntries(parsed.suites[0]!.cases.map((c) => [c.name, c]))
    assert.equal(cases.heading!.outcome, "failure")
    assert.match(cases.heading!.body, /Catalog heading · 390 px/)
    assert.match(cases.state!.body, /Release version · state equals \/version · HTTP 200 · \d+ ms/)
    assert.doesNotMatch(cases.state!.body, /State responds/)
    for (const { body } of Object.values(cases))
      assert.equal(new Set(body.split("\n")).size, body.split("\n").length, body)
    assert(cases.state!.time > 0)

    const grouped = await execute({ input: { format, collections: ["group"] } })
    assert.equal(parse(junit((await open(grouped.result.id)).verified!).xml).failures, 2)

    const browser = await launch()
    t.after(() => browser.close())
    const page = await browser.newPage({ viewport: { width: 320, height: 820 } })
    page.setDefaultTimeout(10000)
    await page.goto(ui.url + "/#runs/report/" + result.id)
    const link = page.getByRole("link", { name: "JUnit XML for CI", exact: true })
    await link.waitFor()
    const event = page.waitForEvent("download")
    await link.focus()
    await page.keyboard.press("Enter")
    const file = await event
    assert.equal(file.suggestedFilename(), "qa-verify-" + result.id + "-junit.xml")
    assert.equal(readFileSync(await file.path(), "utf8"), xml)
    await page.getByText("Use from a terminal").click()
    await page.getByText("qa verify --result " + result.id + " --junit NEW.xml").waitFor()
    await page.evaluate(axe.source)
    await fits(page)
    await page.setViewportSize({ width: 320, height: 820 })
    await accessible(page)
    if (process.env.QA_TEST_SHOT) {
      await link.scrollIntoViewIfNeeded()
      await page.screenshot({ path: process.env.QA_TEST_SHOT })
    }
  },
)
