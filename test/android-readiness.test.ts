import { temp } from "./support.ts"
import { suite } from "./suite-fixture.ts"
import { addJourney, apk, simulatedPhoneSuite } from "./phone-suite-fixture.ts"
import assert from "node:assert/strict"
import { ChildProcess } from "node:child_process"
import { readFileSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { beforeEach, test } from "node:test"
import { setTimeout as delay } from "node:timers/promises"
import { doctor } from "../src/android/driver.ts"
import { inspectBackend } from "../src/android/emulator/tools.ts"
import { previewVerification } from "../src/verify/plan.ts"
import { verify } from "../src/verify/run.ts"

const names = ["timer", "backup", "share", "export"]
const input = suite(...names.map((android) => ({ android })))
const adb = join(temp, "sdk/platform-tools/adb")
const help = 'echo " --one-device SERIAL|USB"'
const answers = (body: string) => writeFileSync(adb, "#!/bin/sh\n" + body + "\n", { mode: 0o755 })

// Every asynchronous child starts here, so this counts what really ran.
let ran: string[] = []
const child = ChildProcess.prototype as unknown as { spawn(options: { args: string[] }): unknown }
const { spawn } = child
child.spawn = function (options) {
  const { args } = options
  ran.push(args.slice(args.indexOf("--") + 1).slice(0, 3).join(" "))
  return spawn.call(this, options)
}
const count = (text: string) => ran.filter((line) => line.includes(text)).length
// Only Linux has a sandbox, so only Linux also asks whether that starts.
const questions = [...(process.platform === "linux" ? ["/usr/bin/true"] : []),
  "emulator -accel-check", "adb help", "python3 -ISB", "emulator -help-net-socket"]

simulatedPhoneSuite()
const healthy = readFileSync(adb)
const ready = { skip: !(await doctor()).ok && "No private namespace or KVM device on this machine.", timeout: 90_000 }
beforeEach(async () => {
  if (ready.skip) return
  writeFileSync(adb, healthy)
  const build = apk("1.0")
  for (const name of names) await addJourney(name, build)
  ran = []
})

test("registration and a preview without a runnable phone ask no SDK tool", ready, async () => {
  inspectBackend()
  assert.deepEqual(ran, [])
  await addJourney("timer", apk("1.0"))
  assert.equal(ran.length, 2)
  assert.equal(count(process.platform === "linux" ? "/tools/" : "/build-tools/35.0.0/"), ran.length, "only the two package inspectors")
  ran = []
  assert("blocked" in (await previewVerification({ format: "qa.verify/v1", android: "missing" })).subjects[0]!)
  assert.deepEqual(ran, [])
})

test("one preview of four phones checks once without blocking, and the next one checks again", ready, async () => {
  answers("sleep 1\n" + help)
  let ticks = 0
  const timer = setInterval(() => ticks++, 20)
  const preview = await previewVerification(input)
  clearInterval(timer)
  assert.equal(preview.subjects.filter((s) => "plan" in s).length, 4, JSON.stringify(preview.subjects))
  assert(ticks > 15, "the event loop kept running")
  assert.equal(ran.length, questions.length)
  for (const question of questions) assert.equal(count(question), 1, question)

  // The tool broke since. All four phones say so after a single new check.
  answers("echo outdated")
  const { subjects } = await previewVerification(input)
  assert.deepEqual(subjects.map((s) => "blocked" in s && s.blocked),
    names.map(() => "Update Android SDK Platform-Tools for a dedicated ADB server."))
  assert.equal(count("adb help"), 2)
})

test("each start checks again after its preview, and a tool that broke in between starts no phone", ready, async () => {
  const pair = suite({ android: "timer" }, { android: "backup" })
  const { result } = await verify(pair, {
    // The first phone finished. Break ADB before the second one starts.
    progress: ({ targets }) => { if (targets[0]!.phase === "measured") answers("echo outdated") },
  })
  assert.deepEqual(result.items.map((i) => i.verdict), ["pass", "inconclusive"], JSON.stringify(result.items))
  assert.match(JSON.stringify(result.items[1]), /Update Android SDK Platform-Tools/)
  assert.equal(count("adb help"), 3)
  assert.equal(count(process.platform === "linux" ? "/bench/inspect/emulator.py" : "/device/emulator.py"), 1)
})

test("a build replaced while the tools answer is the one that is reviewed", ready, async () => {
  answers("sleep 1\n" + help)
  const pending = previewVerification({ format: "qa.verify/v1", android: "timer" })
  while (!count("adb help")) await delay(10)
  const next = await addJourney("timer", apk("2.0"))
  const [subject] = (await pending).subjects
  assert(subject && "plan" in subject && subject.kind === "android")
  assert.equal(subject.plan.sha256, next.sha256)
})
