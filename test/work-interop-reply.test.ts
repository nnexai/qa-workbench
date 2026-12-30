import { temp } from "./support.ts"
import { directory, git, linux } from "./work-fixture.ts"
import assert from "node:assert/strict"
import { execFileSync, spawn, spawnSync } from "node:child_process"
import { randomUUID } from "node:crypto"
import { once } from "node:events"
import { existsSync, readFileSync, statSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { createInterface } from "node:readline"
import { test } from "node:test"
import { extract, note, template } from "../examples/projects/factory/interop/bridge.ts"
import { read, root, write } from "../src/local.ts"
import { exportBundle } from "../src/work/export.ts"
import { hash } from "../src/work/projects.ts"
import { recent, work } from "../src/work/store.ts"

const example = join(root, "examples/projects/factory/interop")
const bridge = join(example, "bridge.ts")
const reply = join(example, "reply.ts")
const sample = JSON.parse(readFileSync(join(example, "item.json"), "utf8"))
const offline = join(temp, "no-workbench-here")

function cli(code: number, entry: string, ...args: string[]) {
  const proc = spawnSync(process.execPath, [entry, ...args], {
    encoding: "utf8",
    timeout: 20000,
    env: args[0] === "audit" || args[0] === "prepare" ? { ...process.env, QA_WORKBENCH_HOME: offline } : process.env,
  })
  assert.equal(proc.status, code, proc.stderr + proc.stdout.slice(0, 500))
  return JSON.parse(proc.stdout)
}

function install(project: string, id: string, replace = false) {
  const fixtures = directory()
  const profile = join(temp, id + "-profile.json")
  writeFileSync(join(fixtures, "marker.mjs"), `
    import test from "node:test"
    import assert from "node:assert/strict"
    import { readFileSync } from "node:fs"
    const lines = readFileSync("file.txt", "utf8").replace(/\\n$/, "").split("\\n")
    test("One line", () => assert.equal(lines.length, 1))
    test("Ready marker", () => assert.equal(lines[0], "ready"))
  `)
  write(profile, {
    format: "qa.project/v1",
    name: "Release checks",
    checks: [
      {
        id: "marker",
        title: "Check the release marker",
        report: "tap",
        minimum: replace ? 3 : 2,
        command: ["node", "--test", "--test-reporter=tap", "/bench/fixtures/marker.mjs"],
        cases: [
          { id: "shape", title: "One line", test: "One line" },
          { id: "ready", title: "Release marker reads ready", test: "Ready marker" },
        ],
      },
    ],
  })
  const options = ["--id", id, "--file", profile, "--fixtures", fixtures, "--json"]
  if (replace) options.push("--replace")
  cli(0, join(root, "src/cli.ts"), "project", "add", project, ...options)
}

function inputs(item: unknown) {
  const dir = directory()
  const source = join(dir, "item.json")
  const mapping = join(dir, "mapping.json")
  write(source, item)
  const map = template(item)
  map.tests[0]!.checks.push("marker/shape")
  map.tests[1]!.checks.push("marker/ready")
  write(mapping, map)
  return [source, mapping] as const
}

test("extract selects one current agreement and rejects superseded, qualified and replayed items", () => {
  const current = sample.specification.current
  const { followups, ...edit } = current
  const detail = {
    ...sample,
    replay: false,
    trial: false,
    messages: [{ id: edit.message, author: "human", text: "Private conversation" }],
    specification: { current, edits: [edit], proof: [{ observation: "Private evaluation" }] },
    attempts: [{ detail: "Private history" }],
  }
  assert.deepEqual(extract(detail), sample)
  for (const patch of [
    { replay: true },
    { trial: true },
    { messages: [...detail.messages, { id: edit.message + 1, author: "human" }] },
    { specification: { current, edits: [{ ...edit, decisions: "Updated" }] } },
    { specification: { current: { ...current, target: "host" }, edits: [edit] } },
  ]) assert.throws(() => extract({ ...detail, ...patch }))
})

test("prepare needs no workspace and creates only a new, private map", () => {
  const source = join(example, "item.json")
  const out = join(temp, "blank-map.json")
  const result = cli(0, bridge, "prepare", source, out)
  assert.deepEqual(result.open.map((c: { number: number }) => c.number), [1, 2, 3])
  assert.deepEqual(read(out), template(sample))
  assert.equal(statSync(out).mode & 0o077, 0)
  const next = join(temp, "must-not-exist.json")
  for (const args of [
    [out, "--again", join(example, "mapping.json")],
    [next, "--from", source],
    [next, "--again", out],
    [next, "--again", out, "--from", source, out],
  ]) {
    const result = spawnSync(process.execPath, [bridge, "prepare", source, ...args], {
      env: { ...process.env, QA_WORKBENCH_HOME: offline },
      timeout: 5000,
    })
    assert.equal(result.status, 2)
    assert(!existsSync(next))
    assert.deepEqual(read(out), template(sample))
  }
  assert(!existsSync(offline))
})

test("a reviewed reply pins the project, preserves idempotence and can be verified without a workspace", linux, () => {
  const project = directory()
  git(project, "init", "-q")
  writeFileSync(join(project, "file.txt"), "pending\n")
  git(project, "add", ".")
  git(project, "commit", "-qm", "Previous release")
  const base = git(project, "rev-parse", "HEAD")
  writeFileSync(join(project, "file.txt"), "ready\n")
  git(project, "add", ".")
  git(project, "commit", "-qm", "Release")
  install(project, "release")
  const files = inputs({
    ...sample,
    kind: "change",
    project: "release",
    base,
    candidate: git(project, "rev-parse", "HEAD"),
    specification: {
      current: {
        ...sample.specification.current,
        criteria: [
          { proof: "Test", text: "One line." },
          { proof: "Test", text: "Marker reads ready." },
        ],
      },
    },
  })
  const dir = join(temp, "reply")
  const plan = cli(0, reply, "plan", ...files)
  assert.match(cli(2, reply, "run", ...files, dir, "--expect", "0".repeat(64)).error, /changed/)
  assert.equal(recent("release").length, 0)
  assert(!existsSync(dir))
  const result = cli(0, reply, "run", ...files, dir, "--expect", plan.stamp)
  assert.equal(result.verdict, "pass")
  assert.equal(result.kind, "change")
  assert.equal(result.base, base)
  assert.notEqual(result.commit, result.base)
  assert.ok(readFileSync(join(dir, result.attachment.name), "utf8").includes("Change base " + base))
  assert.equal(result.profile, plan.profile)
  assert.equal(result.commit, plan.source.commit)
  assert.equal(statSync(dir).mode & 0o077, 0)
  assert.equal(result.attachment.sha256, hash(readFileSync(join(dir, result.attachment.name))))
  assert.deepEqual(cli(0, reply, "audit", ...files, dir, "--expect", result.summary.sha256), result)
  assert(!existsSync(offline))
  // A later review hold leaves the raw candidate untouched. The note must
  // carry the disputed case and its reason even with a passing transcript.
  const held = work(result.work)
  const reason = "This commit both passed and failed the same check."
  held.verdict = "review"
  held.concerns = [{ id: randomUUID(), check: "marker", kind: "mixed", reason }]
  const text = note(read(files[0]), read(files[1]), exportBundle(held))
  assert.ok(text.includes(reason))
  assert.match(text, /marker\/ready · review/)
  assert.doesNotMatch(text, /marker\/ready · pass/)
  assert.match(cli(2, reply, "run", ...files, dir).error, /new reply directory/)
  assert.deepEqual(cli(0, reply, "run", ...files, dir + "-again"), result)
  install(project, "release", true)
  const blocked = cli(2, reply, "run", ...files, dir + "-new")
  assert.match(blocked.error, /different preview/)
  assert.match(blocked.hint, /--again/)
  assert(!existsSync(dir + "-new"))
  assert.equal(recent("release").length, 1)
  // A changed profile needs a fresh delivery key even when the agreement
  // and all its links are identical. Preparation alone submits nothing.
  const second = join(temp, "second-map.json")
  const report = cli(0, bridge, "prepare", files[0], second, "--again", files[1])
  assert.equal(report.request, 2)
  assert.equal(statSync(second).mode & 0o077, 0)
  const newer = cli(0, reply, "plan", files[0], second)
  assert.notEqual(newer.stamp, plan.stamp)
  assert.match(cli(2, reply, "run", files[0], second, dir + "-new", "--expect", plan.stamp).error, /changed/)
  assert.equal(recent("release").length, 1)
  const rerun = cli(2, reply, "run", files[0], second, dir + "-new", "--expect", newer.stamp)
  assert.equal(rerun.intact, true)
  assert.equal(rerun.verdict, "inconclusive")
  assert.deepEqual(rerun.attention.incomplete, [1, 2])
  assert.deepEqual(rerun.attention.checks, ["marker"])
  assert.notEqual(rerun.work, result.work)
  assert.deepEqual(cli(2, reply, "run", files[0], second, dir + "-resend"), rerun)
  assert.equal(recent("release").length, 2)
  assert.match(cli(2, reply, "audit", files[0], second, dir).error, /exact unpatched/)
  assert.deepEqual(cli(0, reply, "audit", ...files, dir), result)
  assert.match(cli(2, reply, "audit", ...files, dir, "--expect", "1".repeat(64)).error, /digest/)
  writeFileSync(join(dir, result.attachment.name), "A different review")
  assert.match(cli(2, reply, "audit", ...files, dir).error, /note does not match/)
  writeFileSync(join(dir + "-again", result.summary.name), "Incomplete ZIP")
  assert.match(cli(2, reply, "audit", ...files, dir + "-again").error, /intact/)
})

// Opt in to the real, pinned Factory contract. The private ledger can see
// the synthetic project through /exchange. It cannot see the QA workspace.
const repo = process.env.QA_FACTORY_CONTRACT
test("the Factory Desk receives a real reply and fences the next agreement", {
  skip: linux.skip || (!repo && "Set QA_FACTORY_CONTRACT to a trusted Factory Git repository"),
  timeout: 60000,
}, async (t) => {
  const source = directory()
  const exchange = directory()
  const archive = join(temp, "factory.tar")
  git(repo!, "archive", "--output=" + archive, sample.base, "factory")
  execFileSync("/usr/bin/tar", ["-xf", archive, "-C", source], { env: { PATH: "/usr/bin:/bin" } })
  const child = spawn("/usr/bin/bwrap", [
    "--unshare-all", "--die-with-parent", "--new-session", "--clearenv",
    ...["/usr", "/bin", "/lib", "/lib64"].filter(existsSync).flatMap((p) => ["--ro-bind", p, p]),
    "--proc", "/proc", "--dev", "/dev", "--tmpfs", "/tmp", "--dir", "/tmp/home",
    "--setenv", "HOME", "/tmp/home", "--setenv", "PATH", "/usr/bin:/bin",
    "--setenv", "GIT_ALLOW_PROTOCOL", "file", "--setenv", "GIT_CONFIG_GLOBAL", "/dev/null",
    "--setenv", "GIT_CONFIG_NOSYSTEM", "1", "--setenv", "PYTHONPATH", "/source",
    "--ro-bind", source, "/source", "--chdir", "/source",
    "--bind", exchange, "/exchange", "--ro-bind", join(example, "ledger_contract.py"), "/fixture.py",
    "/usr/bin/python3", "-B", "/fixture.py",
  ], { timeout: 50000, env: { PATH: "/usr/bin:/bin" } })
  t.after(() => { child.kill() })
  const finished = once(child, "close")
  let errors = ""
  child.stderr.on("data", (chunk) => { errors += chunk })
  const steps = createInterface({ input: child.stdout })[Symbol.asyncIterator]()
  const detail = join(temp, "detail.json")
  const next = async () => {
    const line = await steps.next()
    if (line.done) {
      await finished
      assert.fail(errors || "Fixture stopped before handing off an item.")
    }
    writeFileSync(detail, line.value)
    return cli(0, bridge, "extract", detail)
  }
  const item = await next()
  install(join(exchange, "project"), item.project)
  const files = inputs(item)
  const dir = join(temp, "ledger-reply")
  assert.deepEqual(cli(0, bridge, "map", detail), template(item))
  const result = cli(1, reply, "run", detail, files[1], dir)
  assert.deepEqual(result.tests, { passed: 1, failed: 1, skipped: 0 })
  assert.deepEqual(result.attention, {
    assign: [], independent: [3], failed: [2], review: [], incomplete: [], checks: ["marker"],
  })
  assert.deepEqual(result.criteria.map((c: { outcome: string }) => c.outcome), ["pass", "fail", "inconclusive"])
  assert.deepEqual(result.criteria[2], {
    number: 3,
    proof: "Screenshot",
    observer: "browser",
    checks: [],
    outcome: "inconclusive",
  })
  assert.deepEqual(cli(1, reply, "audit", ...files, dir, "--expect", result.summary.sha256), result)
  const text = readFileSync(join(dir, result.attachment.name), "utf8")
  assert.match(text, /reproduced/)
  assert.match(text, /Screenshot .*unassigned/)
  child.stdin.end(JSON.stringify({ ...result.attachment, text }) + "\n")
  const updated = await next()
  assert.equal((await finished)[0], 0, errors)
  assert.equal(updated.base, item.base)
  assert.notEqual(updated.specification.current.message, result.agreement)
  const revised = inputs(updated)
  assert.match(cli(2, reply, "audit", revised[0], files[1], dir).error, /exact snapshot/)
  assert.match(cli(2, reply, "audit", ...revised, dir).error, /exact unpatched/)
  const newMap = join(temp, "new-agreement.json")
  const change = cli(0, bridge, "prepare", detail, newMap, "--from", ...files)
  assert.deepEqual(change.changed, ["message"])
  assert.deepEqual(change.carried.map((r: { number: number }) => r.number), [1, 2])
  assert.deepEqual(change.open.map((r: { number: number }) => r.number), [3])
  assert.deepEqual(read(newMap), read(revised[1]))
  const current = cli(1, reply, "run", detail, newMap, dir + "-current")
  assert.notEqual(current.work, result.work)
  assert.equal(current.agreement, updated.specification.current.message)
  assert.deepEqual(current.attention, result.attention)
  // A failing suite still needs attention if the failure is outside
  // the named cases assigned to this agreement.
  const partial = template(updated)
  partial.tests[0]!.checks.push("marker/shape")
  write(revised[1], partial)
  const limited = cli(1, reply, "run", ...revised, dir + "-partial")
  assert.deepEqual(limited.attention, {
    assign: [2], independent: [3], failed: [], review: [], incomplete: [], checks: ["marker"],
  })
})
