import { temp } from "./support.ts"
import assert from "node:assert/strict"
import { execFileSync, spawn } from "node:child_process"
import { once } from "node:events"
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs"
import { dirname, join } from "node:path"
import { test } from "node:test"
import { setTimeout as delay } from "node:timers/promises"
import { PNG } from "pngjs"
import { macos } from "../src/android/emulator/macos.ts"
import { executePhone } from "../src/android/emulator/protocol.ts"
import { journeySchema } from "../src/android/spec.ts"
import { root } from "../src/local.ts"
import { identity } from "../src/process-owner.ts"

const journey = journeySchema.parse({
  title: "Phone ready", package: "example.app", steps: [{ action: "visible", label: "Ready" }],
})
const unix = process.platform === "linux" || process.platform === "darwin"

// No Android installation, system ADB or hypervisor needed. Exercise the
// native command, real supervisor, Android checks and evidence reader together.
function fixture(scenario: string, directory = mkdtempSync(join(temp, "phone-"))) {
  const sdk = join(directory, "sdk")
  const java = join(directory, "jdk")
  const output = join(directory, "out")
  mkdirSync(output)
  const apk = join(directory, "app.apk")
  const python = execFileSync("python3", ["-ISB", "-c", "import sys; print(sys.executable)"], { encoding: "utf8" }).trim()
  const standIn = readFileSync(join(root, "test/emulator-sdk.py"))
  const tool = (path: string, contents: string | Buffer) => {
    mkdirSync(dirname(path), { recursive: true })
    writeFileSync(path, contents, { mode: 0o700 })
  }
  for (const name of ["javac", "jar", "keytool"]) tool(join(java, "bin", name), "#!/bin/sh\nexit 0\n")
  // With whitespace in the SDK path the supervisor invokes the same manager
  // through its Java entry point. This can happen in the system temp path.
  tool(join(java, "bin/java"), '#!/bin/sh\ntest "$4" = com.android.sdklib.tool.AvdManagerCli || exit 1\nshift 4\nexec "$ANDROID_HOME/cmdline-tools/latest/bin/avdmanager" "$@"\n')
  symlinkSync(python, join(java, "bin/python3"))
  for (const name of ["aapt2", "d8", "apksigner"]) tool(join(sdk, "build-tools/35.0.0", name), "#!/bin/sh\nexit 0\n")
  for (const name of ["cmdline-tools/latest/bin/avdmanager", "platform-tools/adb", "emulator/emulator"])
    tool(join(sdk, name), standIn)
  const guest = scenario === "guest"
  const gateway = guest ? undefined : { directory: join(directory, "staging"), ports: 2, screenshots: true }
  writeFileSync(join(directory, "case"), scenario)
  writeFileSync(apk, "synthetic input")
  writeFileSync(join(directory, "plan.json"), JSON.stringify({
    ...journey, guest, activity: "example.app.Main",
    ...(gateway && { staging: { first: 18766, count: 2, screenshots: true } }),
  }))
  writeFileSync(join(directory, "frame.png"), PNG.sync.write(new PNG({ width: 540, height: 1140 })))
  const command = macos.launch({ sdk, java, python }, { directory, stage: gateway?.directory })
  const events = () => readFileSync(join(directory, "events"), "utf8").trim().split("\n")
  return { command, events, options: { apk, output, journey, gateway } }
}

function running(pid: number) {
  try {
    process.kill(pid, 0)
    return Boolean(identity(pid))
  } catch {
    return false
  }
}

async function drained(events: string[]) {
  const pids = events.flatMap((e) => /^(adb|emulator) \d+$/.test(e) ? [Number(e.split(" ")[1])] : [])
  assert.equal(pids.length, 2)
  for (let i = 0; i < 50 && pids.some(running); i++) await delay(50)
  assert.deepEqual(pids.filter(running), [])
}

test("native Android checks the AVD and network before install and routes staging by private socket",
  { skip: !unix, timeout: 30_000 }, async (t) => {
    const { command, events, options } = fixture("pass")
    const progress: string[] = []
    const result = await executePhone(command, macos.profile, { ...options, signal: t.signal, progress: (msg) => progress.push(msg) })
    assert.equal(result.error, undefined)
    assert.deepEqual(progress.slice(0, 2), ["Installing the APK on the virtual phone", "Waiting for Android to finish setup"])
    assert.match(progress[2]!, /^Step 1 of 1/)
    assert.deepEqual(result.observations.map((o) => [o.status, o.image]), [["pass", "01.png"]])
    const log = events()
    assert.deepEqual(log.filter((e) => /^(network|install|barrier|reverse)\b/.test(e)), [
      "network", "install signed.apk", "install app.apk", "barrier",
      ...[0, 1].map((i) => "reverse tcp:" + (18766 + i) + " localfilesystem:" + join(options.gateway!.directory, String(i))),
    ])
    await drained(log)
  })

test("an Android not responding dialog is inconclusive, never dismissed or attributed to the app",
  { skip: !unix, timeout: 30_000 }, async (t) => {
    const { command, events, options } = fixture("unresponsive")
    const result = await executePhone(command, macos.profile, { ...options, signal: t.signal })
    assert.match(result.error!, /unresponsive app or system process/)
    assert.equal(result.observations[0]?.status, "inconclusive")
    assert.doesNotMatch(JSON.stringify(result), /private diagnostic/)
    const log = events()
    assert(!log.some((e) => e.includes("input tap")))
    await drained(log)
  })

test("native guest JSON reaches only the approved source through a private socket while offline",
  { skip: !unix, timeout: 20_000 }, async (t) => {
    const directory = mkdtempSync(join(realpathSync("/tmp"), "qa-phone-"))
    t.after(() => rmSync(directory, { recursive: true, force: true }))
    const { command, events, options } = fixture("guest", directory)
    const payload = Buffer.from('{"message":"synthetic"}')
    let reads = 0
    const result = await executePhone(command, macos.profile, {
      ...options, signal: t.signal, readGuestJson: async () => { reads++; return payload },
    })
    assert.equal(result.error, undefined)
    assert.equal(reads, 1)
    assert.deepEqual(result.guest, { requests: 1, delivered: 1, bytes: payload.length })
    assert.equal(result.observations[0]?.status, "pass")
    assert.deepEqual(events().filter((e) => /^(network|reverse)/.test(e)),
      ["network", "reverse tcp:18765 localfilesystem:" + join(directory, "tmp/guest.sock")])
    await drained(events())
  })

for (const [scenario, reason] of [
  ["wrong-avd", /expected test emulator/], ["network", /offline device/], ["abi", /arm64-v8a/], ["abort", /cancelled/],
  ["unsettled", /finish setting up/], ["settling", /cancelled/],
] as const)
  test("native launcher stops safely on " + scenario, { skip: !unix, timeout: 30_000 }, async (t) => {
    const { command, events, options } = fixture(scenario)
    const controller = new AbortController()
    const result = await executePhone(command, macos.profile, {
      ...options, signal: AbortSignal.any([controller.signal, t.signal]),
      progress: (msg) => {
        if (scenario === "abort" && msg.startsWith("Step ")) controller.abort()
        if (scenario === "settling" && msg.startsWith("Waiting for Android")) controller.abort()
      },
    })
    assert.match(result.error!, reason)
    assert.doesNotMatch(result.error!, /private diagnostic/)
    assert.deepEqual(result.observations, [])
    const log = events()
    if (scenario === "network" || scenario === "wrong-avd") assert(!log.some((e) => e.startsWith("install")))
    if (scenario === "wrong-avd") assert.equal(log.length, 2)
    if (scenario === "unsettled") assert.equal(log.at(-1), "barrier")
    if (scenario === "settling") assert(!log.some((e) => e.startsWith("reverse ")))
    await drained(log)
  })

test("a stuck emulator shutdown cannot hold a completed measurement", { skip: !unix, timeout: 20_000 }, async (t) => {
  const { command, events, options } = fixture("stuck")
  const result = await executePhone(command, macos.profile, { ...options, signal: t.signal })
  assert.equal(result.error, undefined)
  assert.equal(result.observations[0]?.status, "pass")
  assert(events().includes("ignored TERM"))
  await drained(events())
})

test("a native supervisor starting after its owner died removes only a recognized private directory",
  { skip: !unix, timeout: 10_000 }, async (t) => {
    for (const prefix of ["qa-phone-", "keep-"]) {
      const directory = mkdtempSync(join(realpathSync("/tmp"), prefix))
      t.after(() => rmSync(directory, { recursive: true, force: true }))
      const { command: { file, args, env } } = fixture("orphan", directory)
      const child = spawn(file, args, {
        cwd: directory, env: { ...env, QA_PHONE_OWNER: "9999999" }, detached: true, stdio: "ignore",
      })
      assert.deepEqual(await once(child, "close"), [null, "SIGKILL"])
      assert.equal(existsSync(directory), prefix === "keep-")
    }
  })

test("the native supervisor shuts down and discards its phone if Workbench dies", { skip: !unix, timeout: 15_000 }, async (t) => {
  const directory = mkdtempSync(join(realpathSync("/tmp"), "qa-phone-"))
  t.after(() => rmSync(directory, { recursive: true, force: true }))
  const { command, events } = fixture("orphan", directory)
  const program = `
    const { spawn } = require("node:child_process")
    const { file, args, env, cwd } = JSON.parse(process.argv[1])
    env.QA_PHONE_OWNER = String(process.pid)
    const child = spawn(file, args, { env, cwd, detached: true, stdio: "ignore" })
    console.log(child.pid)
  `
  const owner = spawn(process.execPath, ["-e", program, JSON.stringify(command)], { cwd: directory })
  t.after(() => owner.kill("SIGKILL"))
  const pid = Number(String((await once(owner.stdout, "data"))[0]))
  assert(Number.isInteger(pid) && pid > 1)
  t.after(() => {
    if (running(pid)) try { process.kill(-pid, "SIGKILL") } catch { /* Already gone. */ }
  })
  for (let i = 0; i < 100; i++) {
    if (existsSync(join(directory, "events")) && events().some((e) => e.startsWith("emulator "))) break
    await delay(50)
  }
  const log = events()
  owner.kill("SIGKILL")
  await once(owner, "exit")
  await drained(log)
  for (let i = 0; i < 50 && running(pid); i++) await delay(50)
  assert.equal(running(pid), false)
  assert.equal(existsSync(directory), false)
})

test("a native supervisor crash also stops a helper with inherited pipes", { skip: !unix, timeout: 15_000 }, async () => {
  const { command, options } = fixture("crash")
  const pidFile = join(command.cwd, "child")
  const program = `
    const { spawn } = require("node:child_process")
    const { writeFileSync } = require("node:fs")
    const child = spawn(process.execPath, ["-e", "setTimeout(()=>{},30000)"], { stdio: "inherit" })
    writeFileSync("child", String(child.pid))
    process.exit(1)
  `
  const result = await executePhone({ ...command, file: process.execPath, args: ["-e", program] }, macos.profile, options)
  assert.match(result.error!, /Hypervisor.framework/)
  const pid = Number(readFileSync(pidFile, "utf8"))
  for (let i = 0; i < 50 && running(pid); i++) await delay(50)
  assert.equal(running(pid), false)
})
