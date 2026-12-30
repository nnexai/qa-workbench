import { temp } from "./support.ts"
import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, writeFileSync } from "node:fs"
import { dirname, join } from "node:path"
import { test } from "node:test"
import { journeySchema } from "../src/android/spec.ts"

const examples = new URL("../examples/android/", import.meta.url)

// Each fake tool logs its arguments and makes the file the next step needs. The
// fake signer returns that log as the APK, so it can also leave the sandbox.
const log = `{ printf '%s' "\${0##*/}"; printf ' [%s]' "$@"; echo; } >>log\n`
const tools = {
  aapt2: log + `if [ "$1" = compile ]; then : >res.zip; else : >base.apk; mkdir gen/r; : >gen/r/R.java; fi`,
  // Also log the two source lines that decide which addresses the app uses.
  javac: log + `: >"build/Main Activity.class"; env | sed 's/^/env /' >>log
for file; do case "$file" in *.java) sed -nE '/TWO_SITES = |new URL\\("/s/^ */source /p' "$file" >>log ;; esac; done`,
  jar: log + `test -f classes.dex && test -f base.apk`,
  keytool: log + `echo "pass $TEMP_PASS" >>log; echo key >debug.p12`,
  java: log + `case "$*" in
*.D8*) : >classes.dex ;;
*apksigner.jar*) test -s debug.p12; echo "pass $TEMP_PASS" >>log
  while [ "$1" != --out ]; do shift; done; cat log >"$2" ;;
esac`,
}

function setup() {
  const root = realpathSync(mkdtempSync(join(temp, "sample build ")))
  const at = (...path: string[]) => join(root, ...path)
  const put = (path: string, body = "") => {
    mkdirSync(dirname(at(path)), { recursive: true })
    writeFileSync(at(path), body)
    chmodSync(at(path), 0o755)
  }
  const script = (path: string, body: string) => put(path, "#!/bin/sh\nset -e\n" + body + "\n")
  cpSync(examples, at("my examples"), { recursive: true })
  script("my sdk/build-tools/35.0.0/aapt2", tools.aapt2)
  for (const name of ["build-tools/35.0.0/lib/d8.jar", "build-tools/35.0.0/lib/apksigner.jar", "platforms/android-36/android.jar"])
    put("my sdk/" + name)
  for (const name of ["javac", "jar", "keytool", "java"] as const) script("my jdk/bin/" + name, tools[name])
  mkdirSync(at("tmp dir"))
  const run = (system: string, file: string, args: string[], env: Record<string, string> = {}) => {
    script("bin/uname", "echo " + system)
    return spawnSync("bash", [at("my examples", file), ...args], {
      cwd: root, encoding: "utf8", env: {
        PATH: at("bin") + ":" + process.env.PATH, HOME: at("my home"), TMPDIR: at("tmp dir"),
        ANDROID_HOME: at("my sdk"), JAVA_HOME: at("my jdk"),
        JAVA_TOOL_OPTIONS: "-Dleak", PRIVATE_VALUE: "leak", ...env,
      },
    })
  }
  const steps = (apk: string) => readFileSync(at(apk), "utf8").trim().split("\n")
  return { root, at, script, run, steps }
}
type Setup = ReturnType<typeof setup>

const samples = [
  { file: "list/build.sh", flags: [], java: ["FormActivity", "MainActivity", "Screen"], source: [] },
  { file: "guest/build.sh", flags: [], java: ["MainActivity"], source: ['URL url = new URL("http://127.0.0.1:18765/qa-data");'] },
  ...[false, true].map((two) => ({
    file: "hybrid/build.sh", flags: two ? ["--two-sites"] : [],
    java: ["Bridge", "Look", "MainActivity", "Sandbox", "SignIn"],
    source: [`private static final boolean TWO_SITES = ${two};`],
  })),
]
type Sample = (typeof samples)[number]
const name = (sample: Sample) => [sample.file, ...sample.flags].join(" ")

function built(s: Setup, sample: Sample, system: string, apk: string, ...flags: string[]) {
  const result = s.run(system, sample.file, [apk, ...sample.flags, ...flags])
  assert.equal(result.status, 0, result.stderr)
  assert.equal(result.stdout.trim().split("\n").at(-1), "Built " + apk)
  assert.deepEqual(readdirSync(s.at("tmp dir")), [], "the signing key and work folders are removed")
  const lines = s.steps(apk)
  assert(!lines.some((l) => l.includes("leak")), "the caller's environment stays out")
  const passes = lines.filter((l) => l.startsWith("pass "))
  assert.equal(passes.length, 2)
  assert.equal(passes[0], passes[1])
  assert.match(passes[0]!, /^pass [0-9a-f]{32}$/)
  assert.deepEqual(lines.filter((l) => l.startsWith("source ")).map((l) => l.slice(7)), sample.source)
  const calls = lines.filter((l) => !/^(pass|env|source) /.test(l))
  const src = /\[--manifest\] \[(.*?)\/AndroidManifest\.xml\]/.exec(calls[1]!)![1]!
  const java = calls[2]!.split(/ (?=\[)/).filter((a) => a.startsWith(`[${src}/`))
  assert.deepEqual(java.sort(), sample.java.map((n) => `[${src}/${n}.java]`))
  return { pass: passes[0]!, lines, calls, src }
}

test("macOS builds every bundled sample from paths with spaces, with a new key each time", () => {
  const s = setup()
  const keys = samples.map((sample, i) => {
    const { calls, lines, pass, src } = built(s, sample, "Darwin", `my app ${i}.apk`, "--native")
    assert.deepEqual(calls.map((l) => l.split(" ")[0]), ["aapt2", "aapt2", "javac", "java", "jar", "keytool", "java"])
    assert.equal(src === s.at("my examples", dirname(sample.file)), !sample.flags.length, "only the variant uses a copy")
    assert(calls[2]!.includes("[gen/r/R.java]"))
    assert(calls[3]!.includes("[build/Main Activity.class]"))
    assert(calls[5]!.includes("[-keystore] [debug.p12]"))
    assert(calls[6]!.includes("[sign] [--ks] [debug.p12]"))
    assert(!lines.some((l) => l.includes(s.at("my home"))))
    return pass
  })
  keys.push(built(s, samples[0]!, "Darwin", "again.apk", "--native").pass)
  assert.equal(new Set(keys).size, keys.length)
})

const sandbox = process.platform === "linux" &&
  spawnSync("bwrap", ["--unshare-all", "--ro-bind", "/", "/", "true"]).status === 0
test("Linux runs the same steps inside its sandbox", { skip: !sandbox && "bubblewrap is unavailable" }, () => {
  const s = setup()
  // Only the folder names may differ. File order comes from find.
  const plain = ({ calls, src }: ReturnType<typeof built>) => calls.map((l) => l
    .replaceAll(src, "/src").replaceAll(s.at("my sdk/build-tools/35.0.0"), "/tools")
    .replaceAll(s.at("my sdk/platforms/android-36"), "/android").replace(/\[[^\]]*\/app\.apk\]/, "[app.apk]")
    .split(/ (?=\[)/).sort())
  samples.forEach((sample, i) => {
    const linux = built(s, sample, "Linux", `linux ${i}.apk`)
    const mac = built(s, sample, "Darwin", `mac ${i}.apk`, "--native")
    assert.deepEqual(plain(linux), plain(mac))
    assert(!linux.lines.some((l) => l.includes(s.root)), "host paths are not visible")
  })
})

test("Linux keeps every sandbox restriction and never falls back to a direct build", () => {
  const s = setup()
  s.script("bin/bwrap", `printf '%s\\n' "$@" >'${s.at("bwrap args")}'; exit 7`)
  for (const sample of samples) {
    const result = s.run("Linux", sample.file, ["out.apk", ...sample.flags])
    assert.equal(result.status, 7, name(sample))
    assert(!existsSync(s.at("out.apk")))
    assert.deepEqual(readdirSync(s.at("tmp dir")), [])
    const args = readFileSync(s.at("bwrap args"), "utf8").trim().split("\n")
    for (const flag of ["--unshare-all", "--clearenv", "--new-session", "--die-with-parent"]) assert(args.includes(flag), flag)
    const writable = args.flatMap((a, i) => a === "--bind" ? [args[i + 2]] : [])
    assert.deepEqual(writable, ["/out"])
    assert(!args.includes("--share-net"))
  }
})

test("a direct build needs macOS, --native and a bundled sample", () => {
  const s = setup()
  const list = s.at("my examples/list"), copy = s.at("copied list")
  cpSync(list, copy, { recursive: true })
  s.script("bin/bwrap", `: >'${s.at("ran")}'`)
  s.script("my jdk/bin/javac", `: >'${s.at("ran")}'`)
  for (const [system, file, args, message] of [
    ...samples.flatMap(({ file, flags }) => [
      ["Linux", file, ["x.apk", ...flags, "--native"], /only for macOS/],
      ["Darwin", file, ["x.apk", ...flags], /Add --native/],
      ["Darwin", file, ["--native"], /Usage/],
      ["Darwin", file, ["x.apk", ...flags, "--other"], /Usage/],
      ["Darwin", file, ["x.apk", ...flags, "--native", "more"], /Usage/],
      ["Darwin", file, ["x.apk", ...flags, "--native", "--native"], /Usage/],
    ] as const),
    ["Darwin", "guest/build.sh", ["x.apk", "--two-sites"], /Usage/],
    ["Darwin", "hybrid/build.sh", ["--two-sites"], /Usage/],
    ["Darwin", "hybrid/build.sh", ["x.apk", "--two-sites", "--two-sites"], /Usage/],
    ["Darwin", "build-sample.sh", [copy, "x.apk", "--native"], /only the bundled samples/],
    ["Darwin", "build-sample.sh", [s.at("my examples"), "x.apk", "--native"], /only the bundled samples/],
    ["Darwin", "build-sample.sh", [list, "x.apk", "--other"], /Usage/],
  ] as const) {
    const result = s.run(system, file, [...args])
    assert.equal(result.status, 2, [system, file, ...args].join(" ") + result.stderr)
    assert.match(result.stderr, message)
  }
  assert(!existsSync(s.at("ran")) && !existsSync(s.at("x.apk")))
  assert.deepEqual(readdirSync(s.at("tmp dir")), [])
})

test("--two-sites changes one constant, only in a private copy of the bundled hybrid app", () => {
  const s = setup()
  const original = s.at("my examples/hybrid")
  const source = (dir: string) => readFileSync(join(dir, "Sandbox.java"), "utf8")
  const before = source(original)
  assert.equal(before.split("boolean TWO_SITES = false;").length, 2)
  // Capture the source mounted into the private build before it is discarded.
  s.script("bin/bwrap", `while [ "$#" -gt 1 ]; do
  if [ "$2" = /src ]; then cp -R "$1" '${s.at("copy")}'; exit 7; fi
  shift
done; exit 1`)
  assert.equal(s.run("Linux", "hybrid/build.sh", ["two.apk", "--two-sites"]).status, 7)
  const copy = s.at("copy")
  assert.equal(source(original), before)
  assert.equal(source(copy), before.replace("boolean TWO_SITES = false;", "boolean TWO_SITES = true;"))
  const files = (dir: string) => readdirSync(dir, { recursive: true, encoding: "utf8" }).sort()
  const expected = files(original).filter((file) => /^(AndroidManifest\.xml|[^/]+\.java|res(\/.*)?)$/.test(file))
  assert.deepEqual(files(copy), expected)
  for (const file of expected.filter((name) => name !== "Sandbox.java" && /\.(java|xml)$/.test(name)))
    assert.deepEqual(readFileSync(join(copy, file)), readFileSync(join(original, file)))
  assert.equal(s.run("Darwin", "build-sample.sh", [copy, "copy.apk", "--native"]).status, 2)
  assert.equal(s.run("Darwin", "build-sample.sh", [copy, "copy.apk", "--two-sites", "--native"]).status, 2)
  assert.equal(s.run("Darwin", "build-sample.sh", [s.at("my examples/list"), "list.apk", "--two-sites", "--native"]).status, 2)
  assert.deepEqual(readdirSync(s.at("tmp dir")), [])
})

test("a build explains missing tools, keeps existing files and cleans up after a failure", () => {
  const s = setup()
  const build = (env = {}) => s.run("Darwin", "list/build.sh", ["app.apk", "--native"], env)
  const sdk = build({ ANDROID_HOME: "" })
  assert.equal(sdk.status, 1)
  assert(sdk.stderr.includes(s.at("my home/Library/Android/sdk/build-tools/35.0.0/aapt2")))
  assert.match(build({ JAVA_HOME: s.root }).stderr, /Set JAVA_HOME to JDK 21/)
  assert.match(build({ JAVA_HOME: "" }).stderr, /Set JAVA_HOME to JDK 21/)

  s.script("my jdk/bin/keytool", "echo key >debug.p12; exit 3")
  assert.equal(build().status, 3)
  assert(!existsSync(s.at("app.apk")))
  assert.deepEqual(readdirSync(s.at("tmp dir")), [])

  writeFileSync(s.at("app.apk"), "mine")
  assert.match(build().stderr, /new output file/)
  assert.equal(readFileSync(s.at("app.apk"), "utf8"), "mine")
})

test("the samples have no native code, and the list journey matches its app", () => {
  const read = (name: string) => readFileSync(new URL("list/" + name, examples), "utf8")
  const journey = journeySchema.parse(JSON.parse(read("journey.json")))
  assert(read("AndroidManifest.xml").includes(`package="${journey.package}"`))
  for (const step of journey.steps)
    if ("id" in step && step.id) assert(read("res/values/ids.xml").includes(`name="${step.id}"`), step.id)
  const files = readdirSync(examples, { recursive: true }) as string[]
  assert(!files.some((f) => /\.(so|jar|aar|c|cpp)$/.test(f)))
})
