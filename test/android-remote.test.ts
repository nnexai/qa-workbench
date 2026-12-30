import { temp } from "./support.ts"
import { apk, simulatedPhone } from "./phone-suite-fixture.ts"
import assert from "node:assert/strict"
import { spawn, spawnSync } from "node:child_process"
import { once } from "node:events"
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs"
import { request } from "node:http"
import { connect, createServer } from "node:net"
import { join } from "node:path"
import { test } from "node:test"
import { doctor } from "../src/android/driver.ts"
import { init, root } from "../src/local.ts"
import { serve } from "../src/server.ts"
import { verifyPackage } from "../src/verify/bundle.ts"

// The fake ssh runs the received command in a separate home directory. The
// launcher, CLI, sandbox and report are real. The SDK and phone are scripts.
init()
simulatedPhone()
const [bin, home, local, scratch] = ["bin", "runner home", "laptop", "scratch"].map((name) => {
  const dir = join(temp, name)
  mkdirSync(dir)
  return dir
}) as [string, string, string, string]
const log = join(temp, "ssh.json")
writeFileSync(join(bin, "ssh"), `#!${process.execPath}
const { spawnSync } = require("node:child_process")
const args = process.argv.slice(2)
require("node:fs").writeFileSync(process.env.FAKE_LOG, JSON.stringify(args))
if (process.env.FAKE_DOWN) process.exit(255)
if (args.at(-3) !== "--") process.exit(99)
const input = args.includes("-n") ? "ignore" : "inherit"
const run = spawnSync(process.env.FAKE_SHELL || "sh", ["-c", args.at(-1)], {
  stdio: [input, "inherit", "inherit"], cwd: process.env.FAKE_HOME,
  env: { ...process.env, HOME: process.env.FAKE_HOME, TMPDIR: process.env.FAKE_TMP },
})
process.exit(run.status ?? 1)
`, { mode: 0o755 })
const runner = (body: string) => writeFileSync(join(home, "qa-runner"), "#!/bin/sh\n" + body + "\n", { mode: 0o755 })
const real = `exec '${process.execPath}' '${join(root, "src/cli.ts")}' "$@"`

async function remote(args: string[], { input = "", env = {} }: { input?: string; env?: NodeJS.ProcessEnv } = {}) {
  const child = spawn("sh", [join(root, "examples/android/remote.sh"), "runner", ...args], {
    cwd: local,
    env: { ...process.env, PATH: bin + ":" + process.env.PATH, FAKE_LOG: log, FAKE_HOME: home, FAKE_TMP: scratch, ...env },
  })
  let out = "", err = ""
  child.stdout.on("data", (s) => (out += s))
  child.stderr.on("data", (s) => (err += s))
  child.stdin.on("error", () => {})
  child.stdin.end(input)
  const [status] = await once(child, "close")
  return { status, out, err }
}

test("arguments, input and exit codes survive the connection", async () => {
  runner(`printf '<%s>' "$@"; cat; exit 3`)
  const words = ["--visible", "Don't \\ $HOME `id` \"x\" ; *", "", "ünï\ntwo"]
  const sent = await remote(["qa", ...words], { input: "stdin" })
  assert.deepEqual([sent.status, sent.out], [3, words.map((w) => `<${w}>`).join("") + "stdin"])
  // The login shell on the runner may not be a POSIX shell.
  if (spawnSync("fish", ["--version"]).status === 0)
    assert.deepEqual(await remote(["qa", ...words], { input: "stdin", env: { FAKE_SHELL: "fish" } }), sent)
  const down = await remote(["qa", "doctor"], { env: { FAKE_DOWN: "1" } })
  assert.equal(down.status, 2)
  assert.match(down.err, /SSH to the runner failed/)
  for (const args of [["fetch", "../x"], ["ui", "80"], ["ui", "4185:0.0.0.0"], ["apk", "missing.apk", "android"]])
    assert.equal((await remote(args)).status, 2, args.join(" "))
})

test("the web app is forwarded between loopback addresses on one port", async () => {
  runner(`echo "$QA_WORKBENCH_APK_IMPORT $*"`)
  const opened = await remote(["ui", "4321"])
  assert.equal(opened.out, "1 ui --port 4321\n", opened.err)
  const args: string[] = JSON.parse(readFileSync(log, "utf8"))
  assert.equal(args[args.indexOf("-L") + 1], "127.0.0.1:4321:127.0.0.1:4321")
  assert.ok(args.includes("ExitOnForwardFailure=yes") && args.includes("-tt"))
  assert.ok(!args.includes("-g") && !args.includes("-R"))
})

test("the server accepts a tunnel only under its own address and port", async (t) => {
  const ui = await serve(0)
  t.after(() => ui.close())
  const port = Number(new URL(ui.url).port)
  const tunnel = createServer((from) => {
    const to = connect(port, "127.0.0.1")
    from.pipe(to).pipe(from)
    from.on("error", () => to.destroy())
    to.on("error", () => from.destroy())
  }).listen(0, "127.0.0.1")
  await once(tunnel, "listening")
  t.after(() => tunnel.close())
  const other = (tunnel.address() as { port: number }).port
  const get = (Host: string, Origin?: string) => new Promise<number>((resolve, reject) => {
    request({ host: "127.0.0.1", port: other, agent: false, headers: { Host, ...(Origin && { Origin }) } }, (res) => {
      res.resume()
      resolve(res.statusCode!)
    }).on("error", reject).end()
  })
  assert.equal(await get("127.0.0.1:" + port, ui.url), 200)
  assert.equal(await get("127.0.0.1:" + other), 403)
  assert.equal(await get("localhost:" + port), 403)
  assert.equal(await get("127.0.0.1:" + port, "http://localhost:" + port), 403)
})

const ready = { timeout: 120_000, skip: !doctor().ok && "No private namespace or KVM device on this machine." }
test("a local APK runs on the runner and its report comes back", ready, async () => {
  runner(real)
  const json = async (...args: string[]) => {
    const { status, out, err } = await remote(args)
    assert.equal(status, 0, out + err)
    return JSON.parse(out)
  }
  assert.equal((await json("qa", "android", "doctor")).ok, true)
  for (const [name, broken, verdict, code] of [["good", "", "pass", 0], ["bad", "Don't stop", "fail", 1]] as const) {
    await json("apk", apk(name, broken), "android", "add", name, "--visible", "Don't stop")
    const { stamp } = await json("qa", "verify", "--android", name, "--plan")
    const { id } = await json("qa", "verify", "--android", name, "--expect", stamp, "--background")
    const file = name + " report.zip"
    const fetched = await remote(["fetch", id, file])
    assert.equal(fetched.status, code, fetched.err)
    const bytes = readFileSync(join(local, file))
    const report = verifyPackage(bytes)
    assert.equal(report.intact, true)
    assert.match(fetched.err, new RegExp(verdict, "i"))
    // A second fetch never replaces the first.
    assert.equal((await remote(["fetch", id, file])).status, 2)
    assert.deepEqual(readFileSync(join(local, file)), bytes)
  }
  const unknown = await remote(["fetch", "00000000-0000-4000-8000-000000000000", "none.zip"])
  assert.notEqual(unknown.status, 0)
  assert.equal(existsSync(join(local, "none.zip")), false)
  assert.deepEqual(readdirSync(local).sort(), ["bad report.zip", "good report.zip"])
  assert.deepEqual(readdirSync(scratch).filter((name) => name.startsWith("tmp.")), [])
})
