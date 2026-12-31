import { temp } from "./support.ts"
import { apk, simulatedPhoneSuite } from "./phone-suite-fixture.ts"
import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { chmodSync, existsSync, linkSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { beforeEach, test } from "node:test"
import { doctor } from "../src/android/driver.ts"
import { editorStart } from "../src/android/editor.ts"
import { openingCheck } from "../src/android/opening.ts"
import { configured } from "../src/android/registry.ts"
import { configDir, dataDir, init, root, saveConfig, write } from "../src/local.ts"
import { configSchema, InputError } from "../src/model.ts"
import { hash } from "../src/work/projects.ts"

// Scripts stand in for the SDK, the JDK and the phone. The commands, the
// host adapter, the registry and the report are real. No emulator starts.
init()
simulatedPhoneSuite()
writeFileSync(join(process.env.ANDROID_HOME!, "build-tools/35.0.0/apksigner"),
  '#!/bin/sh\nif test "$1" = verify; then ! grep -q unsigned "$2"; else : > signed.apk; fi\n', { mode: 0o755 })
const ready = { skip: !(await doctor()).ok && "No private namespace or KVM device on this machine." }
const notRoot = { skip: ready.skip || (process.getuid?.() === 0 && "Permissions do not apply to root.") }

const registry = join(configDir, "android")
const builds = join(dataDir, "android", "builds")
const notes = "org.qa.notes"
const files = (dir: string) => (existsSync(dir) ? readdirSync(dir).sort() : [])
const state = () => JSON.stringify([registry, builds].map((dir) =>
  files(dir).map((file) => [file, hash(readFileSync(join(dir, file), "utf8"))])))

function qa(args: string[], input?: string) {
  const p = spawnSync(process.execPath, ["src/cli.ts", ...args], { cwd: root, encoding: "utf8", input, timeout: 60_000 })
  let value: any
  try { value = JSON.parse(p.stdout) } catch { /* Help and plain errors. */ }
  return { status: p.status, value, text: p.stdout + p.stderr }
}
const add = (...args: string[]) => qa(["android", "add", ...args, "--json"])
function added(...args: string[]) {
  const { status, value, text } = add(...args)
  assert.equal(status, 0, text)
  return value
}
function refused(reason: RegExp, ...args: string[]) {
  const before = state()
  const { status, value } = add(...args)
  assert.equal(status, 2, args.join(" "))
  assert.match(value.error, reason)
  assert.deepEqual(Object.keys(value), ["error"])
  assert.equal(state(), before, "Changed by " + args.join(" "))
}

beforeEach(() => {
  for (const dir of [registry, builds]) {
    if (existsSync(dir)) chmodSync(dir, 0o700)
    rmSync(dir, { recursive: true, force: true })
  }
})

test("one command registers the stated check for the package in that APK and runs nothing", ready, () => {
  const file = apk("1.0")
  const app = added("timer", "--apk", file, "--visible", "  Start timer ")
  assert.deepEqual([app.name, app.package, app.version, app.sha256], ["timer", notes, "1.0", hash(readFileSync(file, "utf8"))])
  assert.equal(app.title, "Opening screen shows “Start timer”")
  assert.deepEqual(app.steps, [{ action: "visible", title: "See “Start timer”" }])
  assert.match(app.note, /Nothing has run yet.*opening screen only.*New journey for this app/)
  assert.deepEqual(app.verify, { preview: "qa verify --android timer --plan", run: "qa verify --android timer --expect STAMP" })
  assert.equal(app.view, "#runs/android/timer")
  assert.equal(app.verdict, undefined)
  assert.deepEqual(configured("timer").journey, {
    title: app.title, package: notes, steps: [{ action: "visible", label: "Start timer" }],
  })
  assert.deepEqual(files(builds), ["timer-" + app.sha256 + ".apk"])
  assert.deepEqual(qa(["verify", "--list", "--json"]).value, [])

  // The journey editor can take over from here without any JSON.
  assert.deepEqual(editorStart("timer").steps.map(({ action, label, blank }) => [action, label, blank]), [["visible", "Start timer", []]])

  const byId = added("start", "--apk", file, "--visible-id", "start_button", "--title", "Ready to start")
  assert.deepEqual([byId.title, byId.steps], ["Ready to start", [{ action: "visible", title: "See ID start_button" }]])
  assert.deepEqual(configured("start").journey.steps, [{ action: "visible", id: "start_button" }])

  // Output stays one JSON value without --json.
  assert.equal(qa(["android", "add", "plain", "--apk", file, "--visible", "Open"]).value.name, "plain")
})

test("the user's label decides the result, not a successful launch", ready, () => {
  const file = apk("1.0", "Start timer")
  for (const [name, label, status, verdict] of [["right", "Welcome", 0, "pass"], ["wrong", "Start timer", 1, "fail"]] as const) {
    added(name, "--apk", file, "--visible", label)
    const plan = qa(["verify", "--android", name, "--plan", "--json"])
    assert.equal(plan.status, 0, plan.text)
    const run = qa(["verify", "--android", name, "--expect", plan.value.stamp, "--json"])
    assert.equal(run.status, status, run.text)
    assert.equal(run.value.items[0].verdict, verdict)
  }
})

test("label, ID and title limits are checked before anything is stored", ready, () => {
  const file = apk("1.0")
  const long = "x".repeat(160)
  assert.equal(added("long", "--apk", file, "--visible", long).title, "Opening screen shows the expected label")
  assert.equal(configured("long").journey.steps.length, 1)
  added("quote", "--apk", file, "--visible", "“Où ça ?” 日本 $(id) 'x'")
  added("dash", "--apk", file, "--visible=-5 °C")
  added("id", "--apk", file, "--visible-id", "a".repeat(128), "--title", long)

  const rejects = (input: Parameters<typeof openingCheck>[0], reason: RegExp) =>
    assert.throws(() => openingCheck(input), (e) => e instanceof InputError && reason.test(e.message), JSON.stringify(input))
  for (const label of ["", "   ", "x".repeat(161), "Two\nlines", "Tab\there"])
    rejects({ label }, /^Check --visible\. Enter one full line/)
  for (const id of ["", " start", "start-button", "9start", notes + ":id/start", "a".repeat(129)])
    rejects({ id }, /^Check --visible-id\. Enter the resource name alone/)
  for (const title of ["", " ", "x".repeat(161), "Two\nlines"]) rejects({ label: "Open", title }, /^Check --title/)
  refused(/^Check --visible\. /, "bad", "--apk", file, "--visible", "")
  refused(/^Check --visible-id\. /, "bad", "--apk", file, "--visible-id", notes + ":id/start")
  refused(/^Check --title\. /, "bad", "--apk", file, "--visible", "Open", "--title", "")
  refused(/short lowercase name/, "My App", "--apk", file, "--visible", "Open")
})

test("unclear combinations are refused with a way forward", ready, () => {
  const file = apk("1.0")
  const journey = join(temp, "opening.json")
  write(journey, { title: "Open", package: notes, steps: [{ action: "visible", label: "Open" }] })
  const from = ["bad", "--apk", file]
  refused(/--visible "TEXT".*--journey/, ...from)
  refused(/--apk FILE\.apk/, "bad", "--visible", "Open")
  refused(/either --visible or --visible-id/, ...from, "--visible", "Open", "--visible-id", "open")
  refused(/either --visible or --visible-id/, ...from, "--visible", "", "--visible-id", "open")
  for (const flag of ["--visible", "--visible-id"])
    refused(/one opening check.*or a journey file/, ...from, flag, "Open", "--journey", journey)
  refused(/--title with --visible/, ...from, "--title", "Open")
  refused(/journey file has its own title/, ...from, "--journey", journey, "--title", "Open")
  refused(/--visible once/, ...from, "--visible", "Open", "--visible", "Closed")
  refused(/Invalid --visible/, ...from, "--visible", "--json")
  refused(/Unexpected --plan/, ...from, "--visible", "Open", "--plan")
  refused(/--environment and --source together/, ...from, "--visible", "Open", "--environment", "staging")
  refused(/existing Android journey to replace/, ...from, "--visible", "Open", "--replace")
  added("timer", "--apk", file, "--journey", journey)
  refused(/exists\. Use --replace/, "timer", "--apk", file, "--visible", "Open")
  for (const op of ["show", "update", "remove"])
    assert.match(qa(["android", op, "timer", "--visible", "Open", "--json"]).value.error, /Unexpected --visible/)
})

test("an unusable APK leaves no registration or private copy", ready, () => {
  const bad = (name: string, text: string) => {
    const file = join(temp, name + ".apk")
    writeFileSync(file, text)
    return file
  }
  const manifest = readFileSync(apk("1.0"), "utf8")
  const check = ["--visible", "Open"]
  refused(/manifest|valid application ID/, "bad", "--apk", bad("text", "not an APK"), ...check)
  refused(/regular APK file/, "bad", "--apk", bad("empty", ""), ...check)
  refused(/regular APK file/, "bad", "--apk", join(temp, "missing.apk"), ...check)
  refused(/signature/, "bad", "--apk", bad("unsigned", manifest + "unsigned\n"), ...check)
  refused(/launcher activity/, "bad", "--apk", bad("service", manifest.replace("launchable-activity", "service")), ...check)
  refused(/valid application ID/, "bad", "--apk", bad("inspector", manifest.replaceAll(notes, "qa.workbench.inspect")), ...check)
  const linked = bad("linked", manifest)
  linkSync(linked, linked + ".2")
  refused(/regular APK file/, "bad", "--apk", linked, ...check)
  assert.deepEqual([files(registry), files(builds)], [[], []])
})

test("replace corrects a one-step check but keeps longer journeys and other apps", ready, () => {
  const first = apk("1.0")
  const second = apk("2.0")
  const other = apk("1.0", "", "org.qa.other")
  added("timer", "--apk", first, "--visible", "Start Timer")
  const fixed = added("timer", "--apk", first, "--replace", "--visible", "Start timer")
  assert.deepEqual([fixed.title, fixed.version], ["Opening screen shows “Start timer”", "1.0"])
  assert.equal(files(builds).length, 1)
  const newer = added("timer", "--apk", second, "--replace")
  assert.deepEqual([newer.version, newer.identity], ["2.0", fixed.identity])
  assert.equal(files(builds).length, 1)

  refused(/This APK is org\.qa\.other\. “timer” tests org\.qa\.notes/, "timer", "--apk", other, "--replace", "--visible", "Open")
  refused(/application ID must match/, "timer", "--apk", other, "--replace")

  const journey = join(temp, "steps.json")
  const steps = [{ action: "tap", label: "Start timer" }, { action: "visible", label: "Running" }]
  write(journey, { title: "Start", package: notes, steps })
  refused(/application ID must match/, "fresh", "--apk", other, "--journey", journey)
  const full = added("timer", "--apk", second, "--replace", "--journey", journey)
  assert.doesNotMatch(full.note, /opening screen/)
  refused(/has 2 steps.*discard/, "timer", "--apk", first, "--replace", "--visible", "Open")
  assert.deepEqual(configured("timer").journey.steps, steps)
  assert.equal(added("timer", "--apk", first, "--replace").steps.length, 2)
})

test("an approved JSON source stays with a corrected check until --offline", ready, () => {
  const file = apk("1.0")
  saveConfig(configSchema.parse({ environments: { staging: {
    url: "http://127.0.0.1:9", sources: { message: { kind: "http", title: "Message", path: "/message.json", format: "json" } },
  } } }))
  const guest = added("inbox", "--apk", file, "--visible", "Hello", "--environment", "staging", "--source", "message")
  assert.equal(guest.guest.source, "message")
  assert.match(guest.note, /--journey FILE\.json and --replace/)
  assert.deepEqual(added("inbox", "--apk", file, "--replace", "--visible", "Welcome").guest, guest.guest)
  assert.equal(added("inbox", "--apk", file, "--replace", "--visible", "Welcome", "--offline").guest, undefined)
})

test("a failed save removes a new private copy and keeps one still in use", notRoot, (t) => {
  added("timer", "--apk", apk("1.0"), "--visible", "Start Timer")
  t.after(() => chmodSync(registry, 0o700))
  chmodSync(registry, 0o500)
  refused(/Could not complete/, "fresh", "--apk", apk("1.0"), "--visible", "Open")
  refused(/Could not complete/, "timer", "--apk", apk("1.0"), "--replace", "--visible", "Start timer")
  refused(/Could not complete/, "timer", "--apk", apk("2.0"), "--replace", "--visible", "Start timer")
  assert.equal(files(builds).length, 1)
})

test("help leads with the short form and stays available as JSON", () => {
  const text = qa(["android", "add", "--help"])
  assert.equal(text.status, 0)
  assert.match(text.text, /--visible TEXT \| --visible-id ID \[--title TEXT\]/)
  assert.match(text.text, /qa android add timer --apk timer\.apk --visible "Start timer"/)
  const json = qa(["android", "--help", "--json"]).value
  assert.equal(json.format, "qa.cli-help/v1")
  assert(json.usage.some((line: string) => line.includes("--visible-id")))
})
