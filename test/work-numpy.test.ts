import "./support.ts"
import { directory, git, gitOnly, linux } from "./work-fixture.ts"
import assert from "node:assert/strict"
import { mkdirSync, symlinkSync, unlinkSync, writeFileSync } from "node:fs"
import { dirname, join } from "node:path"
import { test } from "node:test"
import { projectCommand } from "../src/work/cli.ts"
import { projectDoctor } from "../src/work/doctor.ts"
import { fingerprint, inspectProject, installProject, project } from "../src/work/projects.ts"
import { judge } from "../src/work/reports.ts"
import { checkBindings, execute } from "../src/work/sandbox.ts"

const x64 = process.platform === "linux" && process.arch === "x64"
const supported = { skip: gitOnly.skip || (!x64 && "Needs Linux x86-64") }
const isolated = { ...linux, skip: linux.skip || supported.skip }
const site = "lib/python3.12/site-packages"

function file(path: string, text = "fixture", mode = 0o600) {
  mkdirSync(dirname(path), { recursive: true })
  writeFileSync(path, text, { mode })
}

function checkout() {
  const root = directory()
  git(root, "init", "-q")
  for (const name of ["pointtake.py", "annotations.py", "tests/workflow.py"]) file(join(root, name))
  file(join(root, "check.sh"), "echo should-not-run")
  git(root, "add", ".")
  git(root, "commit", "-qm", "Synthetic Pointtake files")
  return root
}

// Model the directory layout, without reading an installed venv. The tiny
// interpreter stub checks actual mounts and deliberately fails preparation.
function venvFixture() {
  const base = directory()
  const venv = directory()
  const pkgs = join(venv, site)
  const bin = join(base, "bin/python3.12")
  file(bin, `#!/bin/sh
exec /usr/bin/python3 -ISB - <<'PY'
import os
site = '/py/lib/python3.12/site-packages'
assert sorted(os.listdir(site)) == ['numpy', 'numpy.libs']
for path in [site, site+'/numpy', site+'/numpy.libs', '/py/bin/python3', '/py/lib/python3.12']:
    assert os.statvfs(path).f_flag & os.ST_RDONLY
assert not os.path.exists('/py/bin/unrelated')
print('only the two read-only package directories')
raise SystemExit(4)
PY
`, 0o700)
  file(join(base, "bin/unrelated"))
  file(join(base, "lib/libpython3.12.so.1.0"))
  file(join(base, "lib/python3.12/encodings/__init__.py"))
  file(join(base, site, "unrelated.pth"))
  file(join(venv, "pyvenv.cfg"), "version_info = 3.12.9\n")
  mkdirSync(join(venv, "bin"))
  symlinkSync(bin, join(venv, "bin/python"))
  file(join(pkgs, "numpy-2.5.5.dist-info/METADATA"), "Name: numpy\nVersion: 2.5.5\n")
  file(join(pkgs, "numpy/_core/_multiarray_umath.cpython-312-x86_64-linux-gnu.so"))
  file(join(pkgs, "numpy/__init__.py"))
  file(join(pkgs, "numpy.libs/lib.so"))
  file(join(pkgs, "unrelated/__init__.py"))
  return { base, venv, pkgs }
}

test("--numpy needs an explicit supported venv and the built-in recipe", gitOnly, () => {
  const root = checkout()
  const { profile, numpy } = inspectProject(root).project
  assert.equal(numpy, undefined)
  assert.equal(profile.checks[0]!.setup, undefined)
  assert.throws(() => projectCommand(["inspect", root, "--numpy"]), /argument|value/i)
  assert.throws(() => inspectProject(root, { numpy: directory() }), /--numpy PATH.*3\.12.*2\.5\.5/)
  assert.throws(() => inspectProject(root, { numpy: directory(), profile }), /built-in Pointtake/)
  file(join(root, "package.json"), '{"name":"qa-workbench"}')
  git(root, "add", ".")
  git(root, "commit", "-qm", "Different built-in recipe")
  assert.throws(() => inspectProject(root, { numpy: directory() }), /built-in Pointtake/)
})

test("the optional check pins the runtime and requires the actual audio case", supported, () => {
  const root = checkout()
  const { venv, pkgs, base } = venvFixture()
  const args = [root, "--id", "audio", "--numpy", venv]
  projectCommand(["inspect", ...args])
  assert.throws(() => project("audio"), /not found/)
  projectCommand(["add", ...args])
  const p = project("audio")
  const plain = inspectProject(root, { id: p.id }).project
  assert.notEqual(fingerprint(p), fingerprint(plain))
  assert.equal(p.numpy?.python, "3.12.9")
  assert.equal(p.numpy?.version, "2.5.5")
  assert.deepEqual(p.profile.checks.slice(1), plain.profile.checks.slice(1))
  const fast = p.profile.checks[0]!
  const audio =
    "test_long_audio_keeps_clock_and_samples (test_parakeet.ParakeetTests.test_long_audio_keeps_clock_and_samples)"
  const other = Array.from({ length: 122 }, (_, i) => "test_" + i + " (tests.T) ... ok").join("\n")
  const report = (last: string, skipped = false, spec = fast) =>
    judge(spec, 0, "", other + "\n" + last + "\n-----\nRan 123 tests in 0.1s\nOK" + (skipped ? " (skipped=1)" : ""))
  assert.equal(report(audio + " ... ok").tests?.cases?.[0]?.outcome, "pass")
  assert.equal(report(audio + " ... skipped 'optional'", true).outcome, "review")
  assert.equal(report(audio + " ... skipped 'optional'", true, plain.profile.checks[0]!).outcome, "review")
  assert.equal(report("another (tests.T) ... ok").outcome, "inconclusive")

  file(join(pkgs, "unrelated/file"))
  file(join(base, site, "other.py"))
  checkBindings(p, fast, root)
  file(join(pkgs, "numpy/__init__.py"), "changed")
  assert.throws(() => checkBindings(p, fast, root), /NumPy changed.*--replace/)
  assert.notEqual(fingerprint(p), fingerprint(inspectProject(root, { id: p.id, numpy: venv }).project))
  file(join(pkgs, "numpy/__init__.py"))
  file(join(base, "lib/libpython3.12.so.1.0"), "new lib")
  assert.throws(() => checkBindings(p, fast, root), /NumPy changed.*--replace/)
  file(join(pkgs, "numpy-2.5.5.dist-info/METADATA"), "Name: numpy\nVersion: 2.4.0\n")
  assert.throws(() => inspectProject(root, { numpy: venv }), /2\.5\.5/)
  file(join(pkgs, "numpy-2.5.5.dist-info/METADATA"), "Name: numpy\nVersion: 2.5.5\n")
  file(join(venv, "pyvenv.cfg"), "version_info = 3.13.1\n")
  assert.throws(() => inspectProject(root, { numpy: venv }), /3\.12/)
})

test("only fast sees the isolated package, and a bad import or missing install blocks it", isolated, async () => {
  const root = checkout()
  const { venv, pkgs } = venvFixture()
  const id = "mounted"
  installProject(inspectProject(root, { id }).project)
  const plain = projectDoctor(id).projects[0]!
  assert.ok("note" in plain)
  assert.match(plain.note!, /--numpy PATH/)
  const p = inspectProject(root, { id, numpy: venv }).project
  installProject(p, true)
  for (const [name, content] of Object.entries(p.fixtures!)) file(join(dirname(root), "fixtures", name), content)
  const [fast, , footage] = p.profile.checks
  const signal = new AbortController().signal
  const result = await execute(p, fast!, root, directory(), signal, 5000)
  assert.match(result.setup, /only the two read-only package directories/)
  assert.ok(result.blocked)
  assert.equal(result.stdout, "")
  const other = { ...footage!, setup: [], command: ["sh", "-ec", "test ! -e /py"] }
  assert.equal((await execute(p, other, root, directory(), signal, 5000)).exit, 0)
  unlinkSync(join(pkgs, "numpy/_core/_multiarray_umath.cpython-312-x86_64-linux-gnu.so"))
  const doctor = projectDoctor(id).projects[0]!
  assert.ok("checks" in doctor)
  assert.equal(doctor.note, undefined)
  assert.match(doctor.checks[0]!.issue!, /--numpy PATH/)
  assert.equal(doctor.checks[2]!.available, true)
  await assert.rejects(execute(p, fast!, root, directory(), signal, 5000), /--numpy PATH/)
})
