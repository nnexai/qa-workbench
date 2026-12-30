import { temp } from "./support.ts"
import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import {
  chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync,
} from "node:fs"
import { join } from "node:path"
import { test, type TestContext } from "node:test"
import { bindGuest } from "../src/android/backend.ts"
import { editorStart, reviewJourney, saveJourney } from "../src/android/editor.ts"
import { androidList, checkBuild, configured, preparedPhone, registerAndroid, removeAndroid } from "../src/android/registry.ts"
import { planUpdate, updateAndroid } from "../src/android/update.ts"
import { configDir, dataDir, init, read, root, saveConfig, write } from "../src/local.ts"
import { configSchema, InputError } from "../src/model.ts"
import { hash } from "../src/work/projects.ts"

init()
const registry = join(configDir, "android")
const builds = join(dataDir, "android", "builds")
const updates = join(dataDir, "android", "updates")
const record = join(configDir, "android-update.json")
const config = (name: string) => join(registry, name + ".json")
const notes = "org.example.notes"
const secret = "Quillfern 83"

// Fixture bytes are the text a manifest reader would print. In-process tests
// parse them directly. The CLI test uses the same bytes with a stand-in SDK.
const apkText = (version: string, id = notes) =>
  `package: name='${id}' versionCode='7' versionName='${version}'\nlaunchable-activity: name='${id}.Main'\nsigned\n`
function facts(bytes: string) {
  const [, id, version] = /^package: name='(.+)' versionCode='7' versionName='(.+)'/.exec(bytes)!
  return { package: id!, version: version!, activity: id + ".Main", sha256: hash(bytes), size: bytes.length }
}
let inspections = 0
const inspect = async (file: string) => {
  inspections++
  return facts(readFileSync(file, "utf8"))
}

function register(name: string, bytes: string, extra: object = {}) {
  const info = facts(bytes)
  mkdirSync(builds, { recursive: true, mode: 0o700 })
  writeFileSync(join(builds, name + "-" + info.sha256 + ".apk"), bytes, { mode: 0o600 })
  write(config(name), {
    name, info,
    journey: {
      title: "Check " + name, package: info.package,
      steps: [{ action: "type", text: secret }, { action: "visible", label: "Saved " + name }],
    },
    ...extra,
  })
}

function site(path = "/version") {
  saveConfig(configSchema.parse({
    environments: {
      staging: {
        url: "http://127.0.0.1:9",
        sources: { version: { kind: "http", title: "Version", path, format: "json" } },
      },
    },
  }))
  return bindGuest({ environment: "staging", source: "version" })
}

const old = apkText("1.0")
const next = apkText("2.0")
function setup(t: TestContext) {
  const dir = mkdtempSync(join(temp, "apk-"))
  const apk = join(dir, "new.apk")
  writeFileSync(apk, next)
  inspections = 0
  t.after(() => {
    for (const path of [registry, builds, updates, record, registry + ".lock"]) {
      if (existsSync(path) && statSync(path).isDirectory()) chmodSync(path, 0o700)
      rmSync(path, { recursive: true, force: true })
    }
  })
  return apk
}
const snapshot = () => JSON.stringify([
  existsSync(record),
  ...[registry, builds].map((dir) => readdirSync(dir).sort().map((f) => [f, readFileSync(join(dir, f), "utf8")])),
  existsSync(updates) ? readdirSync(updates) : [],
])
const versions = () => Object.fromEntries(androidList().journeys.map((j) => [j.name, j.version]))
const stamp = async (name: string, apk: string) => {
  const plan = await planUpdate(name, apk, inspect)
  assert("stamp" in plan)
  return plan.stamp!
}
const rejects = (work: Promise<unknown>, reason: RegExp) =>
  assert.rejects(work, (e: unknown) => {
    assert(e instanceof InputError, String(e))
    assert.match(e.message, reason)
    assert.doesNotMatch(e.message, /quillfern|\/qa-test-/i)
    return true
  })

test("one inspection moves every journey on the exact build and preserves journeys and guest pins", async (t) => {
  const apk = setup(t)
  const guest = site()
  register("add", old)
  register("edit", old, { guest })
  register("share", old)
  register("beta", apkText("1.0") + "beta\n")
  register("done", next)
  register("timer", apkText("1.0", "org.example.timer"))
  writeFileSync(config("broken"), "{")
  const before = snapshot()
  const earlier = new Map(androidList().journeys.map((j) => [j.name, j]))

  const plan = await planUpdate("edit", apk, inspect)
  assert.equal(inspections, 1)
  assert.deepEqual(plan.journeys.map((j) => j.name), ["add", "edit", "share"])
  assert.deepEqual(plan.journeys[1]!.guest, guest)
  assert.deepEqual(plan.excluded.map((e) => [e.name, e.reason]), [
    ["beta", "Different build"], ["done", "Already on the new build"], ["timer", "Different app"],
  ])
  assert.deepEqual(plan.unavailable, ["broken"])
  assert.deepEqual([plan.from.version, plan.to.version, plan.to.sha256], ["1.0", "2.0", hash(next)])
  assert.doesNotMatch(JSON.stringify(plan), /quillfern/i)
  assert.equal(snapshot(), before)

  assert("stamp" in plan)
  const result = await updateAndroid("edit", apk, plan.stamp!, inspect)
  assert.equal(inspections, 2)
  assert.equal(result.updated, true)
  assert(!("cleanup" in result))
  for (const name of ["add", "edit", "share"]) {
    const app = configured(name)
    checkBuild(app)
    const now = androidList().journeys.find((j) => j.name === name)!
    // The identity covers all private instructions and the approved source.
    assert.equal(now.identity, earlier.get(name)!.identity)
    assert.throws(() => preparedPhone(earlier.get(name)!), /changed/)
    const phone = preparedPhone(now)
    assert.equal(readFileSync(phone.apk, "utf8"), next)
    assert.equal(statSync(phone.apk).mode & 0o777, 0o600)
    assert(!existsSync(join(builds, name + "-" + hash(old) + ".apk")))
  }
  assert.deepEqual(configured("edit").guest, guest)
  assert.deepEqual(versions(), { add: "2.0", beta: "1.0", done: "2.0", edit: "2.0", share: "2.0", timer: "1.0" })
  assert.equal(readFileSync(config("broken"), "utf8"), "{")
  assert.equal(readdirSync(builds).length, 6)
  assert.deepEqual(readdirSync(updates), [])
  assert(!existsSync(record))
  // Repeating a finished update cannot report another success.
  await rejects(updateAndroid("edit", apk, plan.stamp!, inspect), /already uses this APK.*beta/)
})

test("a changed APK, journey or cohort makes the reviewed stamp stale before inspection", async (t) => {
  const apk = setup(t)
  register("add", old)
  register("edit", old)
  register("beta", old + "beta\n")
  const expect = await stamp("add", apk)
  const stale = async (change: () => void, undo: () => void) => {
    change()
    const before = snapshot()
    inspections = 0
    await rejects(updateAndroid("add", apk, expect, inspect), /changed since the preview/)
    assert.equal(inspections, 0)
    assert.equal(snapshot(), before)
    undo()
  }
  await stale(() => writeFileSync(apk, apkText("2.0") + "x"), () => writeFileSync(apk, next))
  await stale(() => register("late", old), () => rmSync(config("late")))
  await stale(() => register("late", next), () => rmSync(config("late")))
  await stale(() => register("edit", old + "split\n"), () => register("edit", old))
  await stale(() => rmSync(config("edit")), () => register("edit", old))
  await stale(() => writeFileSync(config("edit"), "{"), () => register("edit", old))
  const app = read(config("edit"))
  await stale(
    () => write(config("edit"), { ...app, journey: { ...app.journey, steps: app.journey.steps.slice(1) } }),
    () => register("edit", old),
  )
  // Another app cannot invalidate this review.
  register("timer", apkText("1.0", "org.example.timer"))
  assert.equal((await updateAndroid("edit", apk, expect, inspect)).updated, true)
  assert.deepEqual(versions(), { add: "2.0", beta: "1.0", edit: "2.0", timer: "1.0" })
})

test("a registration added or replaced during the import is caught before anything changes", async (t) => {
  const apk = setup(t)
  register("add", old)
  register("edit", old)
  const expect = await stamp("add", apk)
  for (const change of [() => register("late", old), () => register("edit", old + "other\n")]) {
    let before = ""
    await rejects(updateAndroid("add", apk, expect, async (file) => {
      change()
      before = JSON.stringify([registry, builds].map((d) => readdirSync(d).sort()))
      return inspect(file)
    }), /changed since the preview/)
    assert.equal(JSON.stringify([registry, builds].map((d) => readdirSync(d).sort())), before)
    assert.equal(configured("add").info.version, "1.0")
    rmSync(config("late"), { force: true })
    register("edit", old)
  }
  // A preview describes the journeys present after its slow inspection.
  const plan = await planUpdate("add", apk, async (file) => {
    register("late", old)
    return inspect(file)
  })
  assert.deepEqual(plan.journeys.map((j) => j.name), ["add", "edit", "late"])
})

test("the wrong app, a substituted copy and an invalid file change nothing", async (t) => {
  const apk = setup(t)
  register("add", old)
  register("edit", old)
  const expect = await stamp("add", apk)
  const before = snapshot()
  await rejects(updateAndroid("add", apk, "abc", inspect), /complete stamp/)
  await rejects(updateAndroid("missing", apk, expect, inspect), /Register an Android journey/)
  await rejects(updateAndroid("add", join(temp, "absent.apk"), expect, inspect), /APK file/)
  await rejects(updateAndroid("add", apk, expect, async () => facts(next + "swapped")), /changed while being inspected/)
  await rejects(updateAndroid("add", apk, expect, async () => { throw new InputError("Unsigned build") }), /Unsigned/)
  writeFileSync(apk, apkText("2.0", "org.example.timer"))
  await rejects(planUpdate("add", apk, inspect), /org\.example\.timer.*org\.example\.notes/)
  writeFileSync(apk, old)
  await rejects(planUpdate("add", apk, inspect), /already uses this APK\.$/)
  assert.equal(snapshot(), before)
  // The same version name is a hint that this may be an unintended build.
  writeFileSync(apk, old + "rebuilt\n")
  assert.match((await planUpdate("add", apk, inspect)).note!, /same version/)
})

test("one changed guest endpoint blocks the whole update and names the journey", async (t) => {
  const apk = setup(t)
  const guest = site()
  register("add", old)
  register("live", old, { guest })
  const expect = await stamp("add", apk)
  site("/other")
  const before = snapshot()
  const plan = await planUpdate("add", apk, inspect)
  assert(!("stamp" in plan))
  assert.deepEqual(plan.blocked!.map((b) => b.name), ["live"])
  await rejects(updateAndroid("add", apk, expect, inspect), /No journey was changed\. live: .*endpoint changed/)
  assert.equal(snapshot(), before)
  // The endpoint can also change after the first check.
  site()
  await rejects(updateAndroid("add", apk, expect, async (file) => {
    site("/other")
    return inspect(file)
  }), /live: /)
  assert.equal(snapshot(), before)
  site()
  assert.equal((await updateAndroid("add", apk, expect, inspect)).updated, true)
  assert.deepEqual(configured("live").guest, guest)
})

test("a storage failure before the switch leaves every journey on its earlier build", { skip: process.getuid?.() === 0 }, async (t) => {
  const apk = setup(t)
  for (const name of ["add", "edit"]) register(name, old)
  const expect = await stamp("add", apk)
  const before = snapshot()
  chmodSync(builds, 0o500)
  await rejects(updateAndroid("add", apk, expect, inspect), /No journey was changed/)
  chmodSync(builds, 0o700)
  assert.equal(snapshot(), before)
  // The first private copy is already in place when the second one fails.
  const occupied = join(builds, "edit-" + hash(next) + ".apk")
  mkdirSync(occupied)
  await rejects(updateAndroid("add", apk, expect, inspect), /No journey was changed/)
  rmSync(occupied, { recursive: true })
  assert.equal(snapshot(), before)
  assert.equal((await updateAndroid("add", apk, expect, inspect)).updated, true)
})

test("copies left just before a switch are cleared for that journey only", async (t) => {
  setup(t)
  for (const name of ["add", "add-more"]) {
    register(name, old)
    writeFileSync(join(builds, name + "-" + hash(next) + ".apk"), next)
  }
  assert.deepEqual(versions(), { add: "1.0", "add-more": "1.0" })
  const { revision } = removeAndroid("add") as { revision: string }
  removeAndroid("add", revision)
  assert.deepEqual(readdirSync(builds).sort(), [hash(old), hash(next)].sort().map((h) => "add-more-" + h + ".apk"))
})

// Block the individual writes after the switch, as if the process had stopped.
async function interrupted(t: TestContext) {
  const apk = setup(t)
  for (const name of ["add", "edit", "share"]) register(name, old)
  const expect = await stamp("add", apk)
  chmodSync(registry, 0o500)
  const result = await updateAndroid("add", apk, expect, inspect)
  chmodSync(registry, 0o700)
  assert.match((result as { cleanup?: string }).cleanup!, /Every journey uses the new build/)
  assert(existsSync(record))
  assert.equal(read(config("share")).info.version, "1.0")
  return apk
}

test("an interrupted switch reads as complete and the next edit finishes it", { skip: process.getuid?.() === 0 }, async (t) => {
  await interrupted(t)
  // Stop after the first file. No reader may see a mixture of builds.
  const add = configured("add")
  write(config("add"), add)
  assert.deepEqual(versions(), { add: "2.0", edit: "2.0", share: "2.0" })
  for (const plan of androidList().journeys)
    assert.equal(readFileSync(preparedPhone(plan).apk, "utf8"), next)
  rmSync(config("share")) // Removed by hand. This cannot block the rest.
  const { revision } = removeAndroid("add") as { revision: string }
  removeAndroid("add", revision)
  assert(!existsSync(record))
  assert.equal(read(config("edit")).info.version, "2.0")
  assert.deepEqual(readdirSync(builds).filter((f) => !f.startsWith("share-")), ["edit-" + hash(next) + ".apk"])
})

test("returning to the earlier APK after an interruption is not undone by the old record", { skip: process.getuid?.() === 0 }, async (t) => {
  const apk = await interrupted(t)
  writeFileSync(apk, old)
  await updateAndroid("edit", apk, await stamp("edit", apk), inspect)
  assert.deepEqual(versions(), { add: "1.0", edit: "1.0", share: "1.0" })
  assert(!existsSync(record))
  assert.equal(readdirSync(builds).length, 3)
})

test("a damaged record is reported instead of guessing which build is current", { skip: process.getuid?.() === 0 }, async (t) => {
  const apk = await interrupted(t)
  const saved = readFileSync(record)
  writeFileSync(record, "{")
  assert.throws(() => configured("add"), /update record cannot be read/)
  assert.deepEqual(androidList().unavailable, ["add", "edit", "share"])
  await rejects(planUpdate("add", apk, inspect), /update record cannot be read/)
  // The documented recovery keeps every registration usable on its own build.
  rmSync(record)
  for (const { name } of androidList().journeys) checkBuild(configured(name))
  writeFileSync(record, saved)
  assert.equal(configured("add").info.version, "2.0")
})

test("a stopped import leaves the journeys alone and its private copy is cleared later", async (t) => {
  const apk = setup(t)
  register("add", old)
  const before = readFileSync(config("add"), "utf8")
  const script = `
    const { planUpdate } = await import(${JSON.stringify(join(root, "src/android/update.ts"))})
    await planUpdate("add", ${JSON.stringify(apk)}, async () => process.kill(process.pid, "SIGKILL"))`
  const child = spawnSync(process.execPath, ["--input-type=module", "-e", script], { env: process.env, timeout: 20_000 })
  assert.equal(child.signal, "SIGKILL", child.stderr.toString())
  assert.equal(readdirSync(updates).length, 1)
  assert.equal(readFileSync(config("add"), "utf8"), before)
  await planUpdate("add", apk, async (file) => {
    assert.equal(readdirSync(updates).length, 1)
    // A second import must not clear the copy of one still running.
    await planUpdate("add", apk, inspect)
    return inspect(file)
  })
  assert.deepEqual(readdirSync(updates), [])
})

test("registry edits wait briefly for each other, report a busy registry and recover a dead lock", async (t) => {
  const apk = setup(t)
  register("add", old)
  const expect = await stamp("add", apk)
  const lock = registry + ".lock"
  write(lock, { pid: process.pid })
  await rejects(updateAndroid("add", apk, expect, inspect), /Another process/)
  assert.equal(configured("add").info.version, "1.0")
  const dead = spawnSync(process.execPath, ["-e", ""]).pid
  write(lock, { pid: dead })
  assert.equal((await updateAndroid("add", apk, expect, inspect)).updated, true)
  assert(!existsSync(lock))
})

test("an editor copy based on the earlier build cannot appear after the update", async (t) => {
  const apk = setup(t)
  register("add", old)
  const value = {
    source: editorStart("add").source, name: "copy", title: "Copy",
    steps: [{ action: "visible" as const, label: "Saved" }],
  }
  const { expect } = reviewJourney(value)
  await updateAndroid("add", apk, await stamp("add", apk), inspect)
  await rejects(saveJourney({ ...value, expect }), /changed/)
  assert(!existsSync(config("copy")))
})

const isolated = process.platform === "linux" && existsSync("/usr/bin/bwrap") &&
  spawnSync("/usr/bin/bwrap", ["--unshare-all", "--ro-bind", "/", "/", "/usr/bin/true"]).status === 0
// Shell scripts stand in for the two manifest tools. No Android SDK runs.
function tools() {
  const sdk = mkdtempSync(join(temp, "sdk-"))
  const java = mkdtempSync(join(temp, "jdk-"))
  const tool = (file: string, body: string) => {
    mkdirSync(join(file, ".."), { recursive: true })
    writeFileSync(file, "#!/bin/sh\n" + body + "\n", { mode: 0o755 })
  }
  tool(join(sdk, "build-tools/35.0.0/aapt2"), 'cat "$3"')
  tool(join(sdk, "build-tools/35.0.0/apksigner"), 'grep -q "^signed$" "$2"')
  writeFileSync(join(java, "release"), 'JAVA_VERSION="21.0.1"\n')
  for (const name of ["java", "javac", "jar", "keytool"]) tool(join(java, "bin", name), "exit 1")
  return { ANDROID_HOME: sdk, JAVA_HOME: java }
}

test("the CLI previews, updates and keeps the single-journey flow", { skip: !isolated }, async (t) => {
  const apk = setup(t)
  const env = { ...process.env, ...tools() }
  const cli = (...args: string[]) => {
    const p = spawnSync(process.execPath, ["src/cli.ts", "android", ...args, "--json"], { cwd: root, env, encoding: "utf8", timeout: 30_000 })
    return { status: p.status, value: JSON.parse(p.stdout) }
  }
  const first = join(temp, "first.apk")
  writeFileSync(first, old)
  const journey = join(temp, "journey.json")
  write(journey, { title: "Save", package: notes, steps: [{ action: "visible", label: "Saved" }] })
  for (const name of ["add", "edit", "solo"])
    assert.equal(cli("add", name, "--apk", first, "--journey", journey).status, 0)

  for (const args of [[], ["--plan", "--expect", "0".repeat(64)], ["--plan", "--replace"], ["--plan", "--offline"]]) {
    const { status, value } = cli("update", "add", "--apk", apk, ...args)
    assert.equal(status, 2)
    assert.match(value.error, /--plan|Unexpected/)
  }
  assert.match(cli("update", "add", "--plan").value.error, /--apk/)
  const plan = cli("update", "add", "--apk", apk, "--plan")
  assert.equal(plan.status, 0)
  assert.equal(plan.value.journeys.length, 3)

  // The earlier single-journey command still changes just one build.
  const solo = cli("add", "solo", "--apk", apk, "--replace")
  assert.equal(solo.status, 0)
  assert.deepEqual(versions(), { add: "1.0", edit: "1.0", solo: "2.0" })
  assert.equal(cli("update", "add", "--apk", apk, "--expect", plan.value.stamp).status, 2)
  const again = cli("update", "add", "--apk", apk, "--plan").value
  assert.deepEqual(again.excluded.map((e: { reason: string }) => e.reason), ["Already on the new build"])
  const done = cli("update", "add", "--apk", apk, "--expect", again.stamp)
  assert.equal(done.status, 0)
  assert.equal(done.value.updated, true)
  assert.deepEqual(versions(), { add: "2.0", edit: "2.0", solo: "2.0" })

  writeFileSync(apk, apkText("3.0").replace("signed", "unsigned"))
  assert.match(cli("update", "add", "--apk", apk, "--plan").value.error, /signature/)
  // A blocked plan exits 2 so a script cannot take it for a ready one.
  writeFileSync(apk, apkText("3.0"))
  write(config("edit"), { ...read(config("edit")), guest: site() })
  site("/other")
  const blocked = cli("update", "add", "--apk", apk, "--plan")
  assert.equal(blocked.status, 2)
  assert.equal(blocked.value.stamp, undefined)
  assert.equal(blocked.value.blocked[0].name, "edit")
})

test("replacing one journey after an interruption first completes the shared update", { skip: !isolated || process.getuid?.() === 0 }, async (t) => {
  const apk = await interrupted(t)
  const earlier = { ANDROID_HOME: process.env.ANDROID_HOME, JAVA_HOME: process.env.JAVA_HOME }
  Object.assign(process.env, tools())
  t.after(() => {
    for (const [name, value] of Object.entries(earlier))
      if (value === undefined) delete process.env[name]
      else process.env[name] = value
  })
  writeFileSync(apk, "not an APK")
  await assert.rejects(registerAndroid("edit", apk, undefined, true), InputError)
  assert.deepEqual(versions(), { add: "2.0", edit: "2.0", share: "2.0" })
  writeFileSync(apk, apkText("3.0"))
  await registerAndroid("edit", apk, undefined, true)
  assert(!existsSync(record))
  assert.deepEqual(versions(), { add: "2.0", edit: "3.0", share: "2.0" })
  assert.equal(read(config("share")).info.version, "2.0")
  assert.equal(readdirSync(builds).length, 3)
})
