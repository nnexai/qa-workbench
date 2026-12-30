import { temp } from "./support.ts"
import { directory, git, linux } from "./work-fixture.ts"
import assert from "node:assert/strict"
import { register, cli, setup } from "./verify-fixture.ts"
import { execFileSync } from "node:child_process"
import { once } from "node:events"
import { existsSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs"
import { createServer } from "node:http"
import { dirname, join } from "node:path"
import { test } from "node:test"
import { setTimeout as delay } from "node:timers/promises"
import { pathToFileURL } from "node:url"
import axe from "axe-core"
import { unzipSync, zipSync } from "fflate"
import { launch } from "../src/browser.ts"
import { collections, editCollection, getCollection, storeTest } from "../src/collections.ts"
import { caseDir, configDir, getRun, init, root, saveConfig, write } from "../src/local.ts"
import { configSchema } from "../src/model.ts"
import { plan, frozen } from "../src/plan.ts"
import { pack, type Files } from "../src/proof-zip.ts"
import { history } from "../src/run.ts"
import { makeBundle, verifyPackage } from "../src/verify/bundle.ts"
import { execute, open } from "../src/verify/jobs.ts"
import { currentProject, previewVerification, verificationSchema } from "../src/verify/plan.ts"
import { verify } from "../src/verify/run.ts"
import { evidenceDir } from "../src/work/artifacts.ts"
import { hash } from "../src/work/projects.ts"
import { recent, work } from "../src/work/store.ts"

init()
const format = "qa.verify/v1"
const run = (project: string) => ({ format, projects: [{ project }] })
const snapshotFile = join(configDir, "verification.json")
async function addSource(id: string, name: string, value: number) {
  saveConfig(
    configSchema.parse({
      environments: {
        local: {
          sources: {
            state: { title: "Local release state", kind: "file", format: "json", file: snapshotFile },
          },
        },
      },
    }),
  )
  write(snapshotFile, { version: 5 })
  const p = await plan({
    goal: "Check release state",
    target: "local",
    usePi: false,
    probes: [
      {
        id: "version",
        title: "Check version",
        read: { op: "equals", source: "state", path: "/version", value },
      },
    ],
  })
  return storeTest([name, frozen(p), p.revision], [id])
}
function changed(data: Buffer, edit: (files: Files) => void) {
  const files = unzipSync(data)
  edit(files)
  const m = JSON.parse(Buffer.from(files["manifest.json"]!).toString())
  m.files = Object.entries(files)
    .filter(([name]) => name !== "manifest.json")
    .map(([path, value]) => ({ path, size: value.byteLength, sha256: hash(Buffer.from(value)) }))
  files["manifest.json"] = Buffer.from(JSON.stringify(m))
  return pack(files)
}

test("a verification only accepts bounded, distinct registered targets and fresh confirmed work", async () => {
  for (const input of [
    {},
    { format },
    { format, projects: [{ project: "demo", key: "reuse" }] },
    { format, projects: [{ project: "demo", confirm: false }] },
    { format, projects: [{ project: "demo", command: ["false"] }] },
    { format, projects: [{ project: "demo" }, { project: "demo" }] },
    { format, collections: ["demo", "demo"] },
    { format, collections: ["demo"], allowModels: true },
    { format, collections: ["demo"], approve: true },
    { format, collections: Array.from({ length: 41 }, (_, i) => "group-" + i) },
    { format, environment: ["stage", "production"] },
    { ...run("demo"), environment: "stage" },
    { format, environment: "stage", collections: ["demo"] },
    { format, collections: ["demo"], tests: ["cart"] },
    { format, environment: "stage", tests: [] },
    { format, environment: "stage", tests: ["cart", "cart"] },
  ])
    assert.equal(verificationSchema.safeParse(input).success, false)
  const { properties } = cli(["--schema"])
  assert(properties.collections && properties.environment && properties.tests)
  const dir = directory()
  assert.throws(() => currentProject(dir), /No registered project/)
  const preview = await previewVerification(run("unknown"))
  assert.match((preview.subjects[0] as { blocked: string }).blocked, /register/i)
  assert.equal((await verify(run("unknown"))).result.ready, false)
  assert.match(cli(["--include", "evidence"], 2).error, /--out/)
  assert.match(cli(["--all", "unknown"], 2).error, /explicit/)
  assert.match(cli(["--file", "-", "demo"], 2).error, /targets/)
  assert.match(cli(["demo", "other", "--ref", "main"], 2).error, /Unexpected/)
  const flags = ["collection", "environment", "tests", "checks", "file", "requirement", "patch", "expect"]
  for (const name of flags) {
    const args = ["--" + name + "=first", "--" + name, "second"]
    assert.match(cli(args, 2).error, /once/)
  }
})

test(
  "a deployment checks matching journeys once, preserves collections and repeats only the chosen scope",
  { timeout: 60000 },
  async (t) => {
    const visits: string[] = []
    const site = createServer((req, res) => {
      visits.push(req.url!)
      res.setHeader("Content-Type", "text/html")
      res.end(
        '<!doctype html><title>Store</title><link rel="icon" href="data:,"><h1>Catalog</h1><h2>Cart</h2>',
      )
    })
    site.listen(0, "127.0.0.1")
    await once(site, "listening")
    t.after(() => {
      site.closeAllConnections()
      site.close()
    })
    const addr = site.address()
    assert(addr && typeof addr !== "string")
    const url = "http://127.0.0.1:" + addr.port
    saveConfig(
      configSchema.parse({
        environments: {
          stage: { url: url + "/stage", screenshots: true },
          "stage-west": { url: url + "/west" },
        },
      }),
    )
    setup("mixed")
    setup("store")
    async function save(target: string, name: string, selector: string, text: string, groups?: string[]) {
      const p = await plan({
        target,
        goal: "Check " + text,
        assertions: [{ title: text, selector, text }],
        widths: [390],
        usePi: false,
      })
      storeTest([name, frozen(p), p.revision], groups)
    }
    await save("stage", "catalog", "h1", "Catalog", ["mixed", "store"])
    await save("stage-west", "west-cart", "h2", "Cart", ["mixed"])
    await save("stage", "cart", "h2", "Cart")
    await save(url + "/stage", "pasted-url", "h1", "Catalog")
    const original = collections()
    const before = new Set(history().map((r) => r.id))
    const fresh = () => history().filter((r) => !before.has(r.id))
    const input = { format, environment: "stage", title: "Store release" }
    const args = ["--environment", "stage", "--title", input.title]
    for (const extra of [["demo"], ["--collection", "mixed"], ["--all"]])
      assert(cli([...args, ...extra, "--plan"], 2).error)
    for (const name of ["west-cart", "missing", "pasted-url"]) {
      const { result } = await verify({ ...input, tests: ["cart", name] })
      assert.equal(result.verdict, "inconclusive")
      assert.deepEqual(result.items[0]!.rows, [])
      assert.match(result.items[0]!.issues.join(" "), new RegExp(name))
    }
    const old = cli(["--file", "-", "--plan"], 0, root, JSON.stringify(input))
    await save("stage", "cart", "h2", "Cart totals")
    await assert.rejects(verify(input, { expect: old.stamp }), /changed/)
    await save("stage", "cart", "h2", "Cart")
    const preview = cli([...args, "--plan"])
    const selected = preview.subjects[0].plan.tests.map((r: { name: string }) => r.name)
    assert.deepEqual(selected.sort(), ["cart", "catalog"])
    assert.deepEqual(visits, [])
    assert.deepEqual(fresh(), [])

    const pending = cli([...args, "--expect", preview.stamp, "--background"])
    const { verified } = await open(pending.id, true)
    assert(verified?.result.ready, JSON.stringify(verified?.result))
    assert.equal(verified.result.title, input.title)
    const item = verified.result.items[0]!
    assert.equal(item.kind, "environment")
    assert.equal(item.id, "stage")
    assert.equal(item.proof?.verified, 2)
    assert.deepEqual(item.rows.map((r) => r.id).sort(), ["cart", "catalog"])
    assert.deepEqual(visits, ["/stage", "/stage"])
    assert.equal(fresh().length, 2)
    const out = join(temp, "deployment.zip")
    const result = cli(["--result", pending.id, "--include", "evidence", "--out", out])
    assert.equal(result.bundle.intact, true, JSON.stringify(result.bundle))
    assert.equal(cli(["--audit", out, "--expect", result.bundle.sha256]).ready, true)
    const files = Object.keys(unzipSync(readFileSync(out)))
    for (const row of item.rows) {
      assert(fresh().some((r) => r.id === row.run && r.saved === row.id && r.target === "stage"))
      assert(getRun(row.run!).browser)
      assert(files.some((f) => f.startsWith("proof/01/runs/" + row.run + "/") && f.endsWith(".png")))
    }
    const command = ["src/cli.ts", "verify", "--result", pending.id, "--brief"]
    const brief = execFileSync(process.execPath, command, { cwd: root, encoding: "utf8", timeout: 30000 })
    assert.match(brief, /environment stage.*2\/2 saved tests passed/)

    const subset = { ...input, tests: ["cart"] }
    const one = cli([...args, "--tests", "cart", "--plan"])
    const first = await execute({ input: subset, expect: one.stamp })
    await save("stage", "new-journey", "h2", "Cart")
    const again = await execute({ repeat: first.result.id })
    assert.equal(again.result.previous?.id, first.result.id)
    for (const { result } of [first, again]) {
      assert.equal(result.ready, true, JSON.stringify(result))
      assert.deepEqual(
        result.items[0]!.rows.map((r) => r.id),
        ["cart"],
      )
    }
    assert.notEqual(first.result.items[0]!.rows[0]!.run, again.result.items[0]!.rows[0]!.run)
    const changed = await execute({ repeat: pending.id })
    assert.equal(changed.result.verdict, "inconclusive")
    assert.deepEqual(changed.result.items[0]!.rows, [])
    assert.deepEqual(
      fresh()
        .map((r) => r.saved)
        .sort(),
      ["cart", "cart", "cart", "catalog"],
    )
    assert.deepEqual(collections(), original)
  },
)

test(
  "one command from a subfolder checks the pin and refuses stale previews and output collisions before work",
  linux,
  async () => {
    const id = "current"
    const { dir, base, commit } = register(id)
    const sub = join(dir, "sub")
    mkdirSync(sub)
    const out = join(temp, "current.zip")
    const plan = cli(["--plan"], 0, sub)
    assert.equal(plan.subjects[0].plan.source.commit, base)
    assert.equal(plan.subjects[0].id, id)
    assert.equal(recent(id).length, 0)
    const now = commit("no")
    assert.match(cli([".", "--expect", plan.stamp], 2, sub).error, /changed/)
    assert.match(cli(["--out", join(dir, "input")], 2, sub).error, /new file/)
    assert.equal(recent(id).length, 0)
    const actual = cli(["--out", out, "--against", base], 1, sub)
    assert.equal(actual.verdict, "fail")
    assert.equal(actual.items[0].commit, now)
    assert.equal(actual.items[0].rows[0].confirmation, "reproduced")
    assert.equal(actual.items[0].rows[0].comparison, "regression")
    assert.equal(actual.bundle.intact, true, JSON.stringify(actual.bundle))
    assert.equal(statSync(out).mode & 0o777, 0o600)
    const audit = cli(["--audit", out, "--expect", actual.bundle.sha256])
    assert.equal(audit.ready, false)
    assert.equal(audit.verdict, "fail")
    assert.equal(audit.intact, true)
    assert.equal(cli(["--audit", out, "--expect", "0".repeat(64)], 2).intact, false)
    writeFileSync(join(dir, "input"), "yes\n")
    const patched = cli(
      [".", "--tracked", "--requirement", "-", "--out", join(temp, "trial.zip")],
      0,
      sub,
      "# Save\n- [persist] Work survives a restart",
    )
    assert.equal(patched.ready, true)
    assert.equal(patched.items[0].rows[0].comparison, "improved")
    assert.equal(patched.items[0].criteria[0].outcome, "pass")
    assert.match(patched.items[0].patch, /^[a-f0-9]{64}$/)
    assert.equal(patched.bundle.intact, true)
    assert.equal(git(dir, "rev-parse", "HEAD"), now)
    assert.equal(readFileSync(join(dir, "input"), "utf8"), "yes\n")
  },
)

test("verification cannot pass by dropping an inline acceptance criterion", linux, () => {
  register("inline", "no")
  const input = "# Cart\nAcceptance criteria: [persist] The cart survives a restart.\n- [file] A cart exists."
  const args = ["inline", "--requirement", "-"]
  const failed = cli(args, 1, root, input)
  assert.equal(failed.ready, false)
  assert.deepEqual(
    failed.items[0].criteria.map((c: { outcome: string }) => c.outcome),
    ["fail", "pass"],
  )
  const gap = cli(args, 2, root, input.replace("[persist] ", ""))
  assert.equal(gap.ready, false)
  assert.deepEqual(
    gap.items[0].criteria.map((c: { outcome: string }) => c.outcome),
    ["inconclusive", "pass"],
  )
})

test("blocked items and uncovered requirements stay visible while the rest runs", linux, async () => {
  register("intake")
  register("independent")
  const selection = {
    format,
    projects: [
      { project: "gone" },
      { project: "intake", brief: "# Ready\n- [persist] Saves\n- Announce to a real customer" },
      { project: "independent" },
    ],
    collections: ["missing"],
  }
  const preview = cli(["--file", "-", "--plan"], 2, root, JSON.stringify(selection))
  assert.equal(preview.subjects[1].plan.gaps.length, 1)
  const result = cli(
    ["--file", "-", "--expect", preview.stamp, "--out", join(temp, "partial.zip")],
    2,
    root,
    JSON.stringify(selection),
  )
  assert.equal(result.ready, false)
  assert.equal(result.summary.inconclusive, 3)
  assert.equal(result.summary.passed, 1)
  assert.equal(result.items[1].criteria[0].outcome, "pass")
  assert.equal(result.items[1].criteria[1].outcome, "inconclusive")
  assert.equal(result.items[2].verdict, "pass")
  assert.equal(result.items[3].kind, "collection")
  assert.equal(result.bundle.intact, true, JSON.stringify(result.bundle))
})

test("saved tests with one goal receive fresh, distinct runs and no prior pass fills a missing test", async () => {
  const id = "release"
  setup(id)
  await addSource(id, "published", 5)
  await addSource(id, "version", 6)
  const selection = { format, collections: [id] }
  const preview = await previewVerification(selection)
  assert.deepEqual(getCollection(id).runs, [])
  const first = await verify(selection, { expect: preview.stamp })
  const rows = first.result.items[0]!.rows
  assert.deepEqual(
    rows.map((r) => r.status),
    ["pass", "fail"],
  )
  assert.equal(first.result.verdict, "fail")
  assert.notEqual(rows[0]!.run, rows[1]!.run)
  const bundle = makeBundle(first)
  const audit = verifyPackage(bundle)
  assert.equal(audit.intact, true, JSON.stringify(audit))
  assert(!bundle.includes("Private team note"))
  assert(!bundle.includes(temp))
  assert(!bundle.includes("setup.log"))
  const second = await verify(selection)
  assert.notEqual(second.result.items[0]!.rows[0]!.run, rows[0]!.run)
  assert.equal(getCollection(id).runs.length, 4)
  const obsolete = await previewVerification(selection)
  rmSync(join(caseDir, "published.json"))
  await assert.rejects(verify(selection, { expect: obsolete.stamp }), /changed/)
  assert.equal(getCollection(id).runs.length, 4)
  write(snapshotFile, { version: 6 })
  const current = await verify(selection)
  assert.equal(current.result.ready, false)
  assert.equal(current.result.items[0]!.rows[0]!.status, "unavailable")
  assert.equal(current.result.items[0]!.rows[1]!.status, "pass")
  assert.equal(current.result.verdict, "inconclusive")
  assert.equal(verifyPackage(makeBundle(current)).intact, true)
})

test(
  "verify the clickable project and browser reports offline, including screenshots and protected result identities",
  { ...linux, timeout: 60000 },
  async (t) => {
    const id = "real"
    register(id)
    setup(id)
    const p = await plan({
      target: "control",
      goal: "Check title",
      checks: ["render"],
      widths: [320],
      screenshots: true,
    })
    storeTest(["visible", frozen(p), p.revision], [id])
    const request = {
      ...run(id),
      collections: [id],
      title: 'Check <script>alert("QA")</script> and /home/example/private',
    }
    const result = await verify(request)
    assert.equal(result.result.ready, true, JSON.stringify(result.result))
    const summary = makeBundle(result)
    assert.equal(verifyPackage(summary).intact, true)
    assert(!summary.includes("Private diagnostic canary"))
    assert(!summary.includes("/home/example/private"))
    assert(
      !Object.keys(unzipSync(summary)).some((name) => name.endsWith(".png") || name.includes("/evidence/")),
    )
    const bundle = makeBundle(result, "evidence")
    assert.deepEqual(makeBundle(result, "evidence"), bundle)
    const audit = verifyPackage(bundle)
    assert.equal(audit.intact, true, JSON.stringify(audit))
    assert.equal(audit.ready, true)
    const files = unzipSync(bundle)
    const shot = Object.keys(files).find((name) => name.endsWith(".png"))
    assert(shot?.startsWith("proof/02/runs/"))
    assert(Object.keys(files).some((name) => name.startsWith("proof/01/evidence/") && name.endsWith(".json")))
    const out = directory()
    for (const [name, data] of Object.entries(files)) {
      const file = join(out, name)
      mkdirSync(dirname(file), { recursive: true })
      writeFileSync(file, data)
    }
    const browser = await launch()
    t.after(() => browser.close())
    const page = await browser.newPage()
    const traffic: string[] = []
    page.on("request", (r) => {
      if (!r.url().startsWith("file:")) traffic.push(r.url())
    })
    await page.goto(pathToFileURL(join(out, "index.html")).href)
    assert.equal(await page.locator("script").count(), 0)
    assert.match(await page.locator("h1").innerText(), /Check <script>/)
    for (const width of [320, 390, 768, 1320]) {
      await page.setViewportSize({ width, height: 844 })
      assert(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth))
    }
    await page.evaluate(axe.source)
    const errors = await page.evaluate(async () => {
      const { violations } = await (window as any).axe.run(document, {
        runOnly: { type: "tag", values: ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"] },
      })
      return violations.map((v: any) => [v.id, v.nodes[0]?.target])
    })
    assert.deepEqual(errors, [])
    const links = await page.locator("a[href]").evaluateAll((as) => as.map((a) => a.getAttribute("href")!))
    for (const url of links) if (!url.startsWith("#")) assert(existsSync(join(out, url)), url)
    assert(links.includes("proof/01/index.html"))
    assert(links.includes("proof/02/brief.md"))
    await page.locator('a[href="proof/01/index.html"]').click()
    assert.match(await page.title(), /Review/)
    assert.deepEqual(traffic, [])
    for (const tamper of [
      (f: Files) => {
        delete f[shot!]
      },
      (f: Files) => {
        f[shot!] = Buffer.from("other screenshot")
      },
      (f: Files) => {
        f["extra.html"] = Buffer.from("other")
      },
      (f: Files) => {
        f["proof/01/receipt.json"] = Buffer.from("{}")
      },
      (f: Files) => {
        f["proof/03/brief.md"] = Buffer.from("unlisted")
      },
      (f: Files) => {
        const x = JSON.parse(Buffer.from(f["verification.json"]!).toString())
        x.items[0].commit = "f".repeat(40)
        f["verification.json"] = Buffer.from(JSON.stringify(x))
      },
      (f: Files) => {
        const x = JSON.parse(Buffer.from(f["verification.json"]!).toString())
        x.items[1].rows[0].run = x.items[0].work
        f["verification.json"] = Buffer.from(JSON.stringify(x))
      },
      (f: Files) => {
        const x = JSON.parse(Buffer.from(f["verification.json"]!).toString())
        x.ready = false
        f["verification.json"] = Buffer.from(JSON.stringify(x))
      },
    ])
      assert.equal(verifyPackage(changed(bundle, tamper)).intact, false, tamper.toString())
    assert.equal(verifyPackage(Buffer.from(zipSync(files))).intact, false)
    const changedHeader = Buffer.from(bundle)
    changedHeader[13] = changedHeader[13]! ^ 1
    assert.equal(verifyPackage(changedHeader).intact, false)
  },
)

test(
  "final verification rereads earlier proof and the branch after slower work has started",
  linux,
  async () => {
    const { commit } = register("early")
    register("later", "yes", 900)
    const input = { format, projects: [{ project: "early" }, { project: "later" }] }
    const promise = verify(input)
    await until(() => recent("later")[0]?.verdict === "running")
    const early = recent("early")[0]!
    assert.equal(early.verdict, "pass")
    rmSync(evidenceDir(early.id), { recursive: true })
    commit("no")
    const done = await promise
    assert.equal(done.result.ready, false)
    assert.equal(done.result.items[1]?.verdict, "pass")
    const first = done.result.items[0]!
    assert.equal(first.verdict, "inconclusive")
    assert.equal(first.proof, undefined)
    assert.match(first.issues.join(" "), /proof.*changed/)
    assert.match(first.issues.join(" "), /revision.*changed/)
    assert.equal(verifyPackage(makeBundle(done)).intact, true)
  },
)

async function until(condition: () => boolean) {
  const end = Date.now() + 10000
  while (!condition()) {
    if (Date.now() > end) assert.fail("Timed out waiting for a project worker")
    await delay(50)
  }
}
test("a single stop retires the running item and prevents later work from starting", linux, async () => {
  register("slow", "yes", 6000)
  register("last")
  const controller = new AbortController()
  const running = verify(
    { format, projects: [{ project: "slow" }, { project: "last" }] },
    { signal: controller.signal },
  )
  await until(() => recent("slow")[0]?.verdict === "running")
  controller.abort()
  const done = await running
  assert.equal(done.result.verdict, "cancelled")
  assert.equal(done.result.items[0]!.verdict, "cancelled")
  assert.equal(work(done.result.items[0]!.work!).verdict, "cancelled")
  assert.equal(done.result.items[1]!.verdict, "cancelled")
  assert.equal(recent("last").length, 0)
  assert.equal(verifyPackage(makeBundle(done)).intact, true)
})

test(
  "an edited manifest cannot hide a failing requirement alongside a passing saved collection",
  linux,
  async () => {
    const id = "all-claims"
    register(id, "no")
    setup(id)
    await addSource(id, "release-ready", 5)
    const brief = "# Release\n- [qa:persist] Must save\n- [qa:file] File present"
    const second = { text: "File present", checks: ["file"] }
    for (const criteria of [[second], [{ text: "Must save", checks: ["file"] }, second]]) {
      const checked = await verify({
        format,
        projects: [{ project: id, brief, criteria, checks: ["file"] }],
        collections: [id],
      })
      assert.equal(checked.result.ready, false)
      assert.equal(checked.result.items[1]?.verdict, "pass")
      assert.match(checked.result.items[0]!.issues[0]!, /every criterion/)
    }
    assert.equal(recent(id).length, 0)
  },
)
test("a committed pass on a dirty checkout calls out exactly what was left out", linux, async () => {
  const id = "dirty"
  const { dir, base } = register(id)
  writeFileSync(join(dir, "input"), "no\n")
  const checked = await verify(run(id))
  const item = checked.result.items[0]!
  assert.equal(item.commit, base)
  assert.equal(item.trackedChanges, true)
  assert.equal(item.verdict, "pass")
  const data = makeBundle(checked)
  for (const name of ["index.html", "brief.md"]) {
    const document = Buffer.from(unzipSync(data)[name]!).toString()
    assert.match(document, /tracked edits were excluded/)
    assert.match(document, /qa verify dirty /)
  }
  assert.equal(verifyPackage(data).intact, true)
  const changed = await verify(run(id), { change: "tracked" })
  assert.equal(changed.result.items[0]!.patchOrigin, "tracked")
  assert.equal(changed.result.verdict, "fail")
  assert.equal(verifyPackage(makeBundle(changed)).intact, true)
})

test("an unregistered nested Git repository cannot certify its registered parent", linux, () => {
  const { dir } = register("parent")
  const inner = join(dir, "inner")
  mkdirSync(inner)
  git(inner, "init", "-q")
  writeFileSync(join(inner, "error"), "failed")
  git(inner, "add", ".")
  git(inner, "commit", "-qm", "Nested")
  assert.equal(currentProject(dir), "parent")
  assert.throws(() => currentProject(inner), /No registered project/)
  assert.match(cli([], 2, inner).error, /No registered project/)
  assert.equal(recent("parent").length, 0)
})
test(
  "changed test identity cannot certify a repeat of an independent request or teach a misleading mapping",
  linux,
  async () => {
    const id = "new-test"
    const { dir, commit } = register(id, "no")
    const brief = "Save data when leaving the preview"
    const input = {
      format,
      projects: [{ project: id, brief, criteria: [{ text: brief, checks: ["persist"] }] }],
    }
    const first = await verify(input)
    assert.equal(first.result.verdict, "fail")
    const file = join(dir, "probe.mjs")
    writeFileSync(file, readFileSync(file, "utf8").replace("reviewer <can> save", "Independent replacement"))
    commit("yes")
    const current = await verify(input)
    const target = current.result.items[0]!
    assert.equal(current.result.verdict, "review")
    assert.equal(target.criteria?.[0]?.outcome, "review")
    assert.equal(work(target.work!).verdict, "review")
    assert.equal(target.rows[0]!.status, "pass", "raw observation")
    const audit = verifyPackage(makeBundle(current))
    assert.equal(audit.intact, true, JSON.stringify(audit))
    const preview = await previewVerification({ format, projects: [{ project: id, brief }] })
    const s = preview.subjects[0]!
    assert("plan" in s && s.kind === "project")
    assert.deepEqual(s.plan.gaps, [brief], "the default draft must not reuse a disputed mapping")
  },
)

test("detached browser evidence leaves the measured failure visible, without reusing another run", async () => {
  const id = "changing"
  setup(id)
  await addSource(id, "wrong", 6)
  setup("after")
  const p = await plan({
    target: "control",
    goal: "Check title",
    checks: ["render"],
    widths: [320],
    screenshots: true,
  })
  storeTest(["visible-again", frozen(p), p.revision], ["after"])
  const pending = verify({ format, collections: [id, "after"] })
  await until(() => !!getCollection("after").batch)
  const run = getCollection(id).runs[0]!
  editCollection({ op: "remove", id, item: { run } })
  const verified = await pending
  const [first, second] = verified.result.items
  assert.equal(first!.verdict, "fail")
  assert.equal(first!.proof, undefined)
  assert.match(first!.issues.join(" "), /no longer matches/)
  assert.equal(first!.rows[0]!.recorded, "fail")
  assert.equal(first!.rows[0]!.run, run)
  assert.equal(second!.verdict, "pass")
  const data = makeBundle(verified)
  assert.equal(verifyPackage(data).intact, true)
  assert(!Object.keys(unzipSync(data)).some((name) => name.startsWith("proof/01/")))
})
