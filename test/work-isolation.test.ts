import { temp } from "./support.ts"
import { directory, git, gitOnly, linux } from "./work-fixture.ts"
import assert from "node:assert/strict"
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  statSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
} from "node:fs"
import { dirname, join } from "node:path"
import { test } from "node:test"
import { attemptFor, auditEvidence, evidence, evidenceDir } from "../src/work/artifacts.ts"
import { cleanDirectory } from "../src/work/cleanup.ts"
import { materialize, repository, source } from "../src/work/git.ts"
import {
  fingerprint,
  inspectProject,
  installProject,
  planWork,
  project,
  projectInfo,
} from "../src/work/projects.ts"
import { drain } from "../src/work/runner.ts"
import { checkBindings, execute } from "../src/work/sandbox.ts"
import { enqueue, scratch, work } from "../src/work/store.ts"
import { profileSchema, type CheckSpec } from "../src/work/types.ts"

function put(file: string, value: string | Buffer) {
  mkdirSync(dirname(file), { recursive: true })
  writeFileSync(file, value)
}
function checkout(prepare?: (dir: string) => void) {
  const root = directory()
  git(root, "init", "-q")
  put(join(root, "record.txt"), "committed")
  prepare?.(root)
  git(root, "add", "--all")
  git(root, "commit", "-qm", "Synthetic input")
  return { root, commit: git(root, "rev-parse", "HEAD") }
}
const check = (id: string, script = "pass", options: Partial<CheckSpec> = {}): CheckSpec => ({
  id,
  title: id,
  command: ["python3", "-c", script],
  report: "exit",
  timeout: 5,
  ...options,
})
const profile = (...checks: CheckSpec[]) => ({ format: "qa.project/v1", name: "Synthetic project", checks })

test(
  "read-only proof folders are collected, then removed without changing linked folders",
  linux,
  async () => {
    const { root } = checkout()
    const spec = check(
      "build",
      [
        "from pathlib import Path",
        "output=Path('/proofs/files')",
        "output.mkdir()",
        "(output / 'result.txt').write_text('recorded')",
        "output.chmod(0o555)",
      ].join("\n"),
      { artifacts: ["files/result.txt"] },
    )
    const p = inspectProject(root, { id: "readonly", profile: profile(spec) }).project
    installProject(p)
    const { id } = enqueue(planWork({ project: p.id }))
    await drain(new AbortController().signal)
    const w = work(id)
    assert.equal(w.verdict, "pass", w.error)
    assert.equal(existsSync(scratch(id)), false)
    assert.ok(w.results[0]?.attempts[0]?.artifacts.some((a) => a.name === "files/result.txt"))
    const scratchDir = directory()
    const target = directory()
    put(join(target, "stay"), "here")
    symlinkSync(target, join(scratchDir, "external"))
    chmodSync(target, 0o555)
    chmodSync(scratchDir, 0o555)
    try {
      cleanDirectory(scratchDir)
      assert.equal(statSync(target).mode & 0o777, 0o555)
      assert.equal(readFileSync(join(target, "stay"), "utf8"), "here")
    } finally {
      chmodSync(target, 0o700)
    }
  },
)

test(
  "a failing reference or confirmation with missing required proof cannot establish a fix or reproduction",
  linux,
  async () => {
    const { root, commit } = checkout()
    const spec = check(
      "write",
      [
        "from pathlib import Path",
        "import unittest",
        "class Proof(unittest.TestCase):",
        "  def test_write(self):",
        "    self.assertEqual(Path('record.txt').read_text(), 'updated')",
        "    Path('/proofs/ok.txt').write_text('ok')",
        "unittest.main(verbosity=2)",
      ].join("\n"),
      { report: "unittest", artifacts: ["ok.txt"] },
    )
    const p = inspectProject(root, { id: "missing", profile: profile(spec) }).project
    installProject(p)
    const order = { project: p.id, criteria: [{ text: "The evidence is present", checks: ["write"] }] }
    const original = enqueue(planWork(order))
    put(join(root, "record.txt"), "updated")
    git(root, "commit", "-qam", "Update")
    const fixed = enqueue(planWork({ ...order, against: commit }))
    await drain(new AbortController().signal)
    assert.equal(work(original.id).verdict, "fail")
    assert.equal(work(original.id).results[0]?.confirmation, "unverified")
    const result = work(fixed.id)
    assert.equal(result.verdict, "inconclusive")
    assert.equal(result.results[0]?.comparison, "uncertain")
    assert.equal(result.results[0]?.outcome, "inconclusive")
    assert.equal(result.results[0]?.attempts[0]?.outcome, "pass")
    assert.equal(result.results[0]?.attempts[1]?.outcome, "fail")
    assert.match(result.results[0]?.attempts[1]?.issues?.[0] ?? "", /Missing evidence/)
  },
)

test(
  "materialization reads the pinned Git objects and leaves dirty and untracked files alone",
  gitOnly,
  () => {
    const { root, commit } = checkout((dir) => {
      put(join(dir, "package.json"), JSON.stringify({ scripts: { test: "node --test" } }))
      put(join(dir, ".gitattributes"), "record.txt export-ignore\nversion.txt export-subst\n")
      put(join(dir, "version.txt"), "$Format:%H$")
      put(join(dir, "bytes"), Buffer.from([0, 10, 255, 0]))
      mkdirSync(join(dir, "child"))
      symlinkSync("../record.txt", join(dir, "child", "record"))
      writeFileSync(join(dir, "run.sh"), "#!/bin/sh\n", { mode: 0o700 })
    })
    put(join(root, "record.txt"), "staged")
    git(root, "add", "record.txt")
    put(join(root, "record.txt"), "unstaged")
    put(join(root, "package.json"), "invalid working copy")
    put(join(root, "personal.txt"), "synthetic untracked data")
    const before = git(root, "status", "--porcelain")
    const info = inspectProject(root)
    assert.equal(info.snapshot.trackedChanges, true)
    assert.equal(info.project.profile.checks[0]?.report, "tap")
    assert.throws(() => repository(join(root, "child")), /root directory/)
    assert.throws(() => source(root, "no-such-ref"), /local commit/)
    const tree = join(directory(), "snapshot")
    materialize(root, commit, tree)
    assert.equal(readFileSync(join(tree, "child", "record"), "utf8"), "committed")
    assert.equal(readFileSync(join(tree, "version.txt"), "utf8"), "$Format:%H$")
    assert.deepEqual(readFileSync(join(tree, "bytes")), Buffer.from([0, 10, 255, 0]))
    assert.ok(statSync(join(tree, "run.sh")).mode & 0o100)
    assert.equal(existsSync(join(tree, "personal.txt")), false)
    assert.equal(existsSync(join(tree, ".git")), false)
    assert.equal(git(root, "status", "--porcelain"), before)
    assert.equal(git(root, "show", ":record.txt"), "staged")
    assert.equal(readFileSync(join(root, "record.txt"), "utf8"), "unstaged")
  },
)

test("committed links may not point above the tree or to an absolute path", gitOnly, () => {
  const outside = join(temp, "outside.txt")
  put(outside, "unrelated fixture")
  for (const target of [outside, "../outside.txt"]) {
    const { root, commit } = checkout((dir) => symlinkSync(target, join(dir, "alias")))
    const dest = join(directory(), "copy")
    assert.throws(() => materialize(root, commit, dest), /links outside/)
    assert.equal(existsSync(join(dest, "alias")), false)
  }
  assert.equal(readFileSync(outside, "utf8"), "unrelated fixture")
})

test("orders select installed checks only and changed fixtures invalidate queued work", gitOnly, async () => {
  const { root } = checkout()
  const fixtures = directory()
  const input = {
    id: "restricted",
    fixtures,
    profile: { ...profile(check("one"), check("two"), check("three")), defaults: ["one"] },
  }
  put(join(fixtures, "case.py"), "print('frozen')")
  put(join(fixtures, "private.json"), "{}")
  const p = inspectProject(root, input).project
  installProject(p)
  assert.deepEqual(
    projectInfo(p).fixtures?.map((f) => f.name),
    ["case.py"],
  )
  const order = { project: p.id }
  const plan = planWork({ ...order, criteria: [{ text: "two", checks: ["two"] }, { text: "manual" }] })
  assert.deepEqual(
    plan.checks.map((c) => c.id),
    ["one", "two"],
  )
  assert.deepEqual(plan.gaps, ["manual"])
  assert.deepEqual(plan.omitted, ["three"])
  assert.throws(() => planWork({ ...order, checks: ["unknown"] }), /registered checks/)
  for (const override of [{ command: ["echo"] }, { modules: ["."] }, { env: { HOME: temp } }, { root }])
    assert.throws(() => planWork({ ...order, ...override }))
  for (const path of ["/tmp/input", "../other", "dir/../other"]) {
    assert.equal(profileSchema.safeParse(profile(check("bad", "pass", { cwd: path }))).success, false)
    assert.equal(profileSchema.safeParse(profile(check("bad", "pass", { modules: [path] }))).success, false)
    assert.equal(
      profileSchema.safeParse(profile(check("bad", "pass", { artifacts: [path + ".txt"] }))).success,
      false,
    )
  }
  const queued = enqueue(plan)
  put(join(fixtures, "case.py"), "print('edited')")
  assert.equal(project(p.id).fixtures?.["case.py"], "print('frozen')")
  const replacement = inspectProject(root, input).project
  assert.notEqual(fingerprint(replacement), plan.profile)
  installProject(replacement, true)
  await drain(new AbortController().signal)
  const resolved = work(queued.id)
  assert.equal(resolved.verdict, "inconclusive")
  assert.match(resolved.error!, /setup changed/)
  assert.deepEqual(resolved.results, [])
  symlinkSync(join(root, "record.txt"), join(fixtures, "alias.py"))
  assert.throws(() => inspectProject(root, input), /regular fixture/)
})

test("the queue pins the submitted revision and copies only enrolled fixture scripts", linux, async () => {
  const { root, commit } = checkout()
  const fixtures = directory()
  const file = join(fixtures, "case.py")
  put(
    file,
    `
from pathlib import Path
assert not Path(__file__).with_name("personal.json").exists()
assert Path("record.txt").read_text() == "committed"
Path("/proofs/original.txt").write_text(Path("record.txt").read_text())
`,
  )
  put(join(fixtures, "personal.json"), "{}")
  const spec = check("snapshot", "pass", {
    command: ["python3", "/bench/fixtures/case.py"],
    artifacts: ["original.txt"],
  })
  const p = inspectProject(root, { id: "pinned", fixtures, profile: profile(spec) }).project
  installProject(p)
  const { id } = enqueue(planWork({ project: p.id, budget: 10 }))
  put(file, "raise AssertionError('This edit was never installed')")
  put(join(root, "record.txt"), "new head")
  git(root, "commit", "-qam", "Later revision")
  assert.notEqual(source(root, "HEAD").commit, commit)
  await drain(new AbortController().signal)
  const result = work(id)
  assert.equal(result.plan.source.commit, commit)
  assert.equal(result.verdict, "pass", result.error ?? result.results[0]?.reason)
  const attempt = attemptFor(result, "snapshot", "candidate")
  const index = attempt.artifacts.findIndex((a) => a.name === "original.txt")
  assert.equal(evidence(id, attempt, index).toString(), "committed")
  assert.equal(readFileSync(join(root, "record.txt"), "utf8"), "new head")
})

const lock = (version: string, integrity = "sample") =>
  JSON.stringify({
    packages: { "node_modules/example": { version, integrity } },
  })
function withModules() {
  const { root, commit } = checkout((dir) => put(join(dir, "package-lock.json"), lock("1")))
  const modules = join(root, "node_modules")
  const metadata = join(modules, ".package-lock.json")
  put(metadata, lock("1"))
  put(join(modules, "example", "package.json"), JSON.stringify({ name: "example", version: "1" }))
  const tree = join(directory(), "tree")
  materialize(root, commit, tree)
  return { root, tree, modules, metadata }
}

test("runtime preflight rejects a non-executable tool and changed installed packages", linux, () => {
  const { root, tree, modules, metadata } = withModules()
  const spec = check("installed", "pass", { modules: ["."] })
  const p = inspectProject(root, { profile: profile(spec) }).project
  const fake = join(directory(), "node")
  put(fake, "not a runtime")
  chmodSync(fake, 0o600)
  assert.throws(() => checkBindings({ ...p, node: fake }, spec, tree), /configured Node/)
  assert.throws(() => checkBindings({ ...p, bun: fake }, { ...spec, bun: true }, tree), /configured Bun/)
  const probe = () => checkBindings(p, spec, tree)
  probe()
  const file = join(modules, "example/package.json")
  for (const data of [
    { name: "example", version: "2" },
    { name: "replacement", version: "1" },
  ]) {
    put(file, JSON.stringify(data))
    assert.throws(probe, /matching the committed npm lockfile/)
  }
  put(file, JSON.stringify({ name: "example", version: "1" }))
  const pkg = (resolved: string, link = false) =>
    JSON.stringify({ packages: { "node_modules/example": { version: "1", resolved, link } } })
  for (const link of [false, true]) {
    put(join(tree, "package-lock.json"), pkg("packages/left", link))
    put(metadata, pkg("packages/right", link))
    assert.throws(probe, /matching the committed npm lockfile/)
  }
  put(
    join(tree, "package-lock.json"),
    JSON.stringify({ packages: { "": { dependencies: { example: "1" } } } }),
  )
  put(join(tree, "package.json"), JSON.stringify({ dependencies: { example: "2" } }))
  put(metadata, '{"packages":{}}')
  assert.throws(probe, /matching the committed npm lockfile/)
})

test("a growing output is stopped during execution before the command timeout", linux, async () => {
  const { root, commit } = checkout()
  const tree = join(directory(), "tree")
  materialize(root, commit, tree)
  const spec = check(
    "overrun",
    [
      "import time",
      "with open('/proofs/big.txt','wb') as f: f.truncate(65 * 1024 * 1024)",
      "time.sleep(10)",
    ].join("\n"),
  )
  const p = inspectProject(root, { profile: profile(spec) }).project
  const result = await execute(p, spec, tree, directory(), new AbortController().signal, 5000)
  assert.match(result.blocked ?? "", /64 MiB/)
})

test(
  "fresh checks get private loopback, a clean home and disposable source and dependency writes",
  linux,
  async (t) => {
    const { root, tree, modules } = withModules()
    const personal = join(directory(), "private.txt")
    put(personal, "synthetic household record")
    const previous = process.env.QA_HOST_SENTINEL
    process.env.QA_HOST_SENTINEL = "outside"
    t.after(() => {
      if (previous === undefined) delete process.env.QA_HOST_SENTINEL
      else process.env.QA_HOST_SENTINEL = previous
    })
    const script = `
import os, socket
from pathlib import Path
assert os.environ["QA_FIXTURE"] == "inside"
assert "QA_HOST_SENTINEL" not in os.environ and "QA_WORKBENCH_HOME" not in os.environ
assert Path.home() == Path("/tmp/home") and Path.cwd() == Path("/work")
assert not Path(${JSON.stringify(personal)}).exists() and not Path(".git").exists()
assert {name for _, name in socket.if_nameindex()} == {"lo"}
with socket.socket() as server:
    server.settimeout(2)
    server.bind(("127.0.0.1", 0))
    server.listen(1)
    with socket.create_connection(server.getsockname(), timeout=2) as client:
        with server.accept()[0] as peer:
            peer.sendall(b"ok")
            assert client.recv(2) == b"ok"
assert Path("record.txt").read_text() == "committed"
assert Path("node_modules/example/package.json").is_file()
for f in [Path.home() / "scratch", Path("scratch"), Path("node_modules/example/scratch")]:
    assert not f.exists()
    f.write_text("exists only for one attempt")
Path("record.txt").write_text("temporary")
Path("node_modules/example/package.json").unlink()
Path(os.environ["QA_ARTIFACTS"], "result.txt").write_text("ok")
`
    const spec = check("private", script, { modules: ["."], env: { QA_FIXTURE: "inside", HOME: root } })
    const p = inspectProject(root, { profile: profile(spec) }).project
    for (let n = 0; n < 2; n++) {
      const proof = directory()
      const result = await execute(p, spec, tree, proof, new AbortController().signal, 5000)
      assert.equal(result.blocked, undefined, result.setup)
      assert.equal(result.exit, 0, result.stderr)
      assert.equal(readFileSync(join(proof, "result.txt"), "utf8"), "ok")
    }
    assert.equal(readFileSync(join(tree, "record.txt"), "utf8"), "committed")
    assert.equal(readFileSync(join(root, "record.txt"), "utf8"), "committed")
    assert.ok(existsSync(join(modules, "example", "package.json")))
    assert.equal(existsSync(join(modules, "example", "scratch")), false)
    assert.equal(readFileSync(personal, "utf8"), "synthetic household record")
  },
)

test("missing, changed or linked npm metadata cannot replace the pinned dependencies", linux, async () => {
  const { root, tree, modules, metadata } = withModules()
  const spec = check("dependency", "pass", { modules: ["."] })
  const p = inspectProject(root, { profile: profile(spec) }).project
  const refused = () =>
    assert.rejects(
      execute(p, spec, tree, directory(), new AbortController().signal, 5000),
      /matching the committed npm lockfile/,
    )
  unlinkSync(metadata)
  await refused()
  for (const content of ["{}", '{"packages":{}}', lock("2"), lock("1", "different")]) {
    put(metadata, content)
    await refused()
  }
  unlinkSync(metadata)
  symlinkSync(join(tree, "package-lock.json"), metadata)
  await refused()
  unlinkSync(metadata)
  put(metadata, lock("1"))
  const moved = join(directory(), "packages")
  renameSync(modules, moved)
  symlinkSync(moved, modules)
  await refused()
})

test(
  "Flutter cache mounts exclude unrelated repositories, private metadata and credentials",
  linux,
  async () => {
    const { root, commit } = checkout()
    const tree = join(directory(), "tree")
    materialize(root, commit, tree)
    // Only marker files. This test never invokes Flutter or reads a real package cache.
    const flutter = directory(),
      pub = directory()
    for (const marker of [
      "bin/flutter",
      "bin/cache/dart-sdk/bin/dart",
      "packages/flutter_tools/pubspec.yaml",
    ])
      put(join(flutter, marker), "fixture")
    for (const marker of [
      "hosted/example/package",
      "hosted-hashes/example/digest",
      "credentials.json",
      "active_roots/other",
      "git/unrelated/file",
      "git/cache/unrelated/file",
    ])
      put(join(pub, marker), "synthetic")
    const spec = check(
      "cache",
      `
from pathlib import Path
cache = Path("/pub")
assert (cache / "hosted/example/package").read_text() == "synthetic"
assert (cache / "hosted-hashes/example/digest").exists()
for excluded in ["credentials.json", "active_roots", "git/unrelated", "git/cache/unrelated"]:
    assert not (cache / excluded).exists()
(cache / "hosted/example/package").write_text("temporary")
`,
      { flutter: true },
    )
    const p = inspectProject(root, { profile: profile(spec), flutter, pub }).project
    const result = await execute(p, spec, tree, directory(), new AbortController().signal, 5000)
    assert.equal(result.blocked, undefined, result.setup)
    assert.equal(result.exit, 0, result.stderr)
    assert.equal(readFileSync(join(pub, "hosted/example/package"), "utf8"), "synthetic")
  },
)

test(
  "invalid proof overrides a zero exit and stored evidence rejects same-size tampering",
  linux,
  async () => {
    const { root } = checkout()
    const proof = (id: string, name: string, script: string) =>
      check(id, 'from pathlib import Path\nf = Path("/proofs", ' + JSON.stringify(name) + ")\n" + script, {
        artifacts: [name],
      })
    const checks = [
      proof("good", "result.json", `f.write_text('{"value":1}')`),
      proof("missing", "result.txt", "pass"),
      proof("empty", "result.csv", "f.touch()"),
      proof("malformed", "bad.json", "f.write_text('{')"),
      proof(
        "truncated",
        "image.png",
        "f.write_bytes(bytes.fromhex('89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c489'))",
      ),
      proof("linked", "copy.txt", "f.symlink_to('/work/record.txt')"),
    ]
    const p = inspectProject(root, { id: "proof", profile: profile(...checks) }).project
    installProject(p)
    const { id } = enqueue(planWork({ project: p.id, budget: 20 }))
    await drain(new AbortController().signal)
    const result = work(id)
    assert.equal(result.verdict, "inconclusive", result.error)
    assert.equal(existsSync(scratch(id)), false)
    assert.equal(result.results.length, checks.length)
    for (const spec of checks) {
      const attempt = attemptFor(result, spec.id, "candidate")
      assert.equal(attempt.exit, 0, attempt.reason)
      assert.equal(attempt.outcome, spec.id === "good" ? "pass" : "inconclusive")
      if (spec.id !== "good") {
        assert.ok(attempt.issues?.length)
        assert.ok(!attempt.artifacts.some((file) => file.name === spec.artifacts![0]))
      }
    }
    const good = attemptFor(result, "good", "candidate")
    const index = good.artifacts.findIndex((a) => a.name === "result.json")
    assert.equal(evidence(id, good, index).toString(), '{"value":1}')
    assert.throws(() => evidence(id, good, -1), /receipt/)
    assert.ok(auditEvidence(result).intact)
    const stored = join(evidenceDir(id), "good", "candidate", String(index))
    put(stored, '{"value":2}')
    assert.throws(() => evidence(id, good, index), /changed/)
    assert.deepEqual(auditEvidence(result).damaged, ["good/candidate/result.json"])
    unlinkSync(stored)
    const copy = join(directory(), "other.json")
    put(copy, '{"value":1}')
    symlinkSync(copy, stored)
    assert.throws(() => evidence(id, good, index), /changed/)
  },
)
