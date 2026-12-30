import { temp } from "./support.ts"
import { apk, simulatedPhone } from "./phone-suite-fixture.ts"
import assert from "node:assert/strict"
import { spawn, spawnSync } from "node:child_process"
import { once } from "node:events"
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, truncateSync, writeFileSync } from "node:fs"
import { createServer as createSite, request } from "node:http"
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
const { readFileSync } = require("node:fs")
const args = process.argv.slice(2)
require("node:fs").writeFileSync(process.env.FAKE_LOG, JSON.stringify(args))
if (process.env.FAKE_DOWN) process.exit(255)
if (args.at(-3) !== "--") process.exit(99)
const input = args.includes("-n") ? "ignore" : "inherit"
// Damage the stream on its way, or pass it through untouched.
const damage = process.env.FAKE_DAMAGE
const change = { cut: (b) => b.subarray(0, -1), half: (b) => b.subarray(0, b.length / 2), empty: () => "",
  extra: (b) => Buffer.concat([b, b]), first: (b) => (b[0] ^= 1, b), last: (b) => (b[b.length - 1] ^= 1, b) }[damage]
const run = spawnSync(process.env.FAKE_SHELL || "sh", ["-c", args.at(-1)], {
  ...(change && { input: change(readFileSync(0)) }),
  stdio: [change ? "pipe" : input, "inherit", "inherit"], cwd: process.env.FAKE_HOME,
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

const left = () => readdirSync(scratch).filter((name) => name.startsWith("tmp."))
// Files that text tools, word splitting or option parsing could damage.
const parcel = (() => {
  const dir = join(local, "Sam's \"new\" builds")
  mkdirSync(dir)
  const file = (name: string, body: string | Buffer) => {
    writeFileSync(join(dir, name), body)
    return join(dir, name)
  }
  const bytes = Buffer.from(Array.from({ length: 300_000 }, (_, i) => (i * 31 + (i >> 8)) % 256))
  return {
    dir, file, bytes,
    apk: file("the app's $HOME `id`.apk", Buffer.concat([bytes, Buffer.from("\n\0\n")])),
    journey: file("a \"journey\" *.json", '{"title":"private-journey-text"}'),
    policy: file("policy ünï;.json", '\n{"routes":"private-policy-text"}\n\n'),
  }
})()

test("register sends three local files in one connection under fixed private names", async () => {
  runner(`printf '%s\\n' "$@"
d=$(dirname "$5"); ls "$d"; stat -c %a "$d" "$d"/* 2>/dev/null || stat -f %Lp "$d" "$d"/*; cat; cp -r "$d" "$HOME/seen"; exit 3`)
  const { apk, journey, policy } = parcel
  const shells = ["sh", ...(spawnSync("fish", ["--version"]).status === 0 ? ["fish"] : [])]
  for (const FAKE_SHELL of shells) for (const staged of [true, false]) {
    rmSync(join(home, "seen"), { recursive: true, force: true })
    const { status, out, err } = await remote(
      ["register", "desk", apk, journey, ...(staged ? ["test-site", policy] : [])], { input: "unrelated", env: { FAKE_SHELL } })
    const lines = out.split("\n")
    const dir = lines[4]!.replace(/\/app\.apk$/, "")
    const names = ["app.apk", "journey.json", ...(staged ? ["policy.json"] : [])]
    assert.deepEqual([status, err], [3, ""])
    assert.deepEqual(lines, ["android", "add", "desk", "--apk", dir + "/app.apk", "--journey", dir + "/journey.json",
      ...(staged ? ["--environment", "test-site", "--staging", dir + "/policy.json"] : []),
      ...names, "700", ...names.map(() => "600"), ""])
    for (const [i, name] of names.entries())
      assert.deepEqual(readFileSync(join(home, "seen", name)), readFileSync([apk, journey, policy][i]!), name)
    assert.equal(existsSync(dir), false)
    // Neither names nor contents of the local files appear in the command.
    const args: string[] = JSON.parse(readFileSync(log, "utf8"))
    const script = Buffer.from(args.at(-1)!.split(" ").at(-1)!, "base64").toString()
    assert.match(script, /android add/)
    assert.doesNotMatch(args.join(" ") + script, /private-|Sam's|ünï|id`/)
    assert.ok(args.includes("-T"))
  }
  // A leading hyphen in a relative path is not an option.
  writeFileSync(join(local, "-n.json"), "{}")
  const dashed = await remote(["register", "desk", apk, "-n.json"])
  rmSync(join(local, "-n.json"))
  assert.deepEqual([dashed.status, dashed.err], [3, ""])
  assert.deepEqual(left(), [])
})

test("a damaged transfer registers nothing and leaves nothing behind", async () => {
  runner(`echo ran`)
  const { apk, journey, policy } = parcel
  for (const FAKE_DAMAGE of ["cut", "half", "empty", "extra", "first", "last"]) for (const more of [[], ["test", policy]]) {
    const { status, out, err } = await remote(["register", "desk", apk, journey, ...more], { env: { FAKE_DAMAGE } })
    assert.deepEqual([status, out], [2, ""], FAKE_DAMAGE)
    assert.match(err, /did not arrive intact\. Nothing was registered/)
  }
  const down = await remote(["register", "desk", apk, journey], { env: { FAKE_DOWN: "1" } })
  assert.deepEqual([down.status, down.out], [2, ""])
  assert.match(down.err, /SSH to the runner failed.*qa android list/)
  assert.deepEqual(left(), [])
})

test("register refuses unsuitable input before it connects", async () => {
  runner(`echo ran`)
  const { apk, journey, policy, dir, file } = parcel
  const empty = file("empty.json", "")
  const large = file("large.json", Buffer.alloc(1024 ** 2 + 1, " "))
  const huge = file("huge.apk", "")
  truncateSync(huge, 160 * 1024 ** 2 + 1)
  rmSync(log, { force: true })
  for (const args of [
    [], ["desk"], ["desk", apk], ["desk", apk, journey, "test"], ["desk", apk, journey, "test", policy, "--replace"],
    ["--replace", apk, journey], ["", apk, journey], ["desk;id", apk, journey],
    ["desk", apk, journey, "", policy], ["desk", apk, journey, "--allow-commit", policy], ["desk", apk, journey, "https://x.example", policy],
    ["desk", dir, journey], ["desk", join(dir, "none.apk"), journey], ["desk", empty, journey], ["desk", huge, journey],
    ["desk", apk, empty], ["desk", apk, large], ["desk", apk, "-"], ["desk", apk, journey, "test", empty], ["desk", apk, journey, "test", dir],
  ]) {
    const { status, out, err } = await remote(["register", ...args])
    assert.deepEqual([status, out], [2, ""], args.join(" "))
    assert.ok(err)
  }
  assert.equal(existsSync(log), false)
  rmSync(huge)
})

const goal = ["--may-tap", "Browse spaces,Don't \\ $HOME `id` \"x\" ; *", "--visible", "ünï  = 1"]
test("explore sends a build and policy, then passes the reviewed options unchanged", async () => {
  runner(`printf '%s\\n' "$@"
d=$(dirname "$4"); ls "$d"; stat -c %a "$d" "$d"/* 2>/dev/null || stat -f %Lp "$d" "$d"/*; cat; rm -rf "$HOME/seen"; cp -r "$d" "$HOME/seen"; exit 3`)
  const { apk, policy } = parcel
  const shells = ["sh", ...(spawnSync("fish", ["--version"]).status === 0 ? ["fish"] : [])]
  for (const FAKE_SHELL of shells) for (const more of [
    [...goal, "--plan", "--json"],
    ["--expect", "abc", "--allow-commit", ...goal, "--hint", "", "--title", "Two words", "--max-steps", "4", "--save-as", "route"],
    ["--visible-id=done", "--may-tap=-5 °C,--staging", "--plan"],
  ]) {
    const { status, out, err } = await remote(["explore", apk, "test-site", policy, ...more], { input: "unrelated", env: { FAKE_SHELL } })
    const lines = out.split("\n")
    const dir = lines[3]!.replace(/\/app\.apk$/, "")
    assert.deepEqual([status, err], [3, ""])
    assert.deepEqual(lines, ["android", "explore", "--apk", dir + "/app.apk", "--environment", "test-site",
      "--staging", dir + "/policy.json", "--agent", ...more, "app.apk", "policy.json", "700", "600", "600", ""])
    assert.deepEqual(readFileSync(join(home, "seen/app.apk")), readFileSync(apk))
    assert.deepEqual(readFileSync(join(home, "seen/policy.json")), readFileSync(policy))
    assert.equal(existsSync(dir), false)
    const args: string[] = JSON.parse(readFileSync(log, "utf8"))
    const script = Buffer.from(args.at(-1)!.split(" ").at(-1)!, "base64").toString()
    assert.doesNotMatch(script, /private-|Sam's|the app/)
  }
  assert.deepEqual(left(), [])
})

test("a damaged transfer explores nothing and leaves nothing behind", async () => {
  runner(`echo ran`)
  const args = ["explore", parcel.apk, "test", parcel.policy, ...goal, "--plan"]
  for (const FAKE_DAMAGE of ["cut", "half", "empty", "extra", "first", "last"]) {
    const { status, out, err } = await remote(args, { env: { FAKE_DAMAGE } })
    assert.deepEqual([status, out], [2, ""], FAKE_DAMAGE)
    assert.match(err, /did not arrive intact\. Nothing was explored/)
  }
  const down = await remote(args, { env: { FAKE_DOWN: "1" } })
  assert.deepEqual([down.status, down.out], [2, ""])
  assert.match(down.err, /SSH to the runner failed/)
  assert.deepEqual(left(), [])
})

test("explore refuses other options and incomplete reviews before it connects", async () => {
  runner(`echo ran`)
  const { apk, policy, dir, file } = parcel
  const files = [apk, "test", policy]
  const plan = [...goal, "--plan"]
  const tap = ["--may-tap", "Open"]
  rmSync(log, { force: true })
  for (const args of [
    [], files, [apk, "--plan", policy, ...plan], [apk, "", policy, ...plan], [apk, "test;id", policy, ...plan],
    [dir, "test", policy, ...plan], [join(dir, "none.apk"), "test", policy, ...plan], [apk, "test", dir, ...plan], [apk, "test", "-", ...plan],
    [apk, "test", file("no policy.json", ""), ...plan],
    ...[["--apk", "/x"], ["--apk=/x"], ["--staging", "/x"], ["--staging=/x"], ["--environment", "other"], ["--model", "a/b"], ["--model=a/b"],
      ["--agent"], ["--replace"], ["--"], ["other"], [""], ["-x"], ["--visible", "Another"], ["--visible-id", "another"],
      ["--expect", "abc"], ["--plan"], ["--save-as"], ["--save-as", "--allow-commit"], ["--hint", "-x"],
    ].map((extra) => [...files, ...plan, ...extra]),
    [...files, ...goal], [...files, ...goal, "--allow-commit"], [...files, ...tap, "--plan"], [...files, "--visible", "Done", "--plan"],
  ]) {
    const { status, out, err } = await remote(["explore", ...args])
    assert.deepEqual([status, out], [2, ""], args.join(" "))
    assert.ok(err)
  }
  assert.equal(existsSync(log), false)
})

const ready = { timeout: 120_000, skip: !(await doctor()).ok && "No private namespace or KVM device on this machine." }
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
  assert.deepEqual(readdirSync(local).filter((name) => name.endsWith(".zip")).sort(), ["bad report.zip", "good report.zip"])
  assert.deepEqual(left(), [])
})

test("a hybrid app is registered once with its journey and staging policy", ready, async () => {
  runner(real)
  const sample = (name: string) => join(root, "examples/android/hybrid", name)
  const build = apk("1", "", "org.qa.hybrid")
  const send = (name: string, ...more: string[]) => remote(["register", name, build, sample("journey.json"), ...more])
  const refused = async (reason: RegExp, name: string, ...more: string[]) => {
    const { status, out, err } = await send(name, ...more)
    assert.equal(status, 2, out + err)
    assert.match(out + err, reason)
  }
  const list = async () => JSON.parse((await remote(["qa", "android", "list"])).out).journeys
    .filter((app: { package: string }) => app.package === "org.qa.hybrid")
  await refused(/configured website/, "desk", "quiet-hours", sample("policy.json"))
  await refused(/staging policy/, "desk")
  const added = await remote(["qa", "env", "add", "quiet-hours", "http://127.0.0.1:4817", "--screenshots"])
  assert.equal(added.status, 0, added.out + added.err)
  // The environment decides about writes. Registration cannot widen it.
  await refused(/outside the environment's/, "desk", "quiet-hours", sample("policy.json"))
  assert.deepEqual(await list(), [])
  const allowed = await remote(["qa", "env", "update", "quiet-hours", "--commit-paths", "/authorize,/token,/reserve,/release"])
  assert.equal(allowed.status, 0, allowed.out + allowed.err)
  const { status, out, err } = await send("desk", "quiet-hours", sample("policy.json"))
  assert.equal(status, 0, out + err)
  const app = JSON.parse(out)
  assert.deepEqual([app.staging.environment, app.staging.origins, app.steps.length], ["quiet-hours", ["http://127.0.0.1:4817"], 11])
  const before = await list()
  assert.equal(before.length, 1)
  await refused(/exists/, "desk", "quiet-hours", sample("policy.json"))
  assert.deepEqual(await list(), before)
  // Submissions still need their own approval when the run starts.
  const plan = await remote(["qa", "verify", "--android", "desk", "--plan"])
  assert.equal(plan.status, 0, plan.err)
  const run = await remote(["qa", "verify", "--android", "desk", "--expect", JSON.parse(plan.out).stamp])
  assert.equal(run.status, 2)
  assert.match(run.out + run.err, /allow-commit/)
  assert.deepEqual(left(), [])
})

test("a local build and policy become a saved route that needs its own review", ready, async (t) => {
  runner(real)
  // This phone offers one web control. Its tap sends the reservation.
  simulatedPhone("POST /reserve")
  const script = join(temp, "sdk/emulator/phone.py")
  writeFileSync(script, readFileSync(script, "utf8").replace("for index, step in enumerate", `
if plan.get("explore"):
    out(choices=[dict(action="webTap", origin=0, path="/reserve", id="reserve", label="Reserve this desk")])
    assert input() == "0"
    read()
    out(acted=0)
    out(found=True)
    out(done=True)
    raise SystemExit(0)
for index, step in enumerate`))
  const calls: string[] = []
  let reserved = false
  const site = createSite((req, res) => {
    calls.push(req.method + " " + req.url)
    if (req.method === "POST") reserved = req.url === "/reserve"
    res.setHeader("Content-Type", "application/json")
    res.end(JSON.stringify({ reserved }))
  }).listen(0, "127.0.0.1")
  await once(site, "listening")
  t.after(() => { site.closeAllConnections(); site.close() })
  const added = await remote(["qa", "env", "add", "desk-site", "http://127.0.0.1:" + (site.address() as { port: number }).port,
    "--commit-paths", "/reserve,/release"])
  assert.equal(added.status, 0, added.out + added.err)
  const policy = parcel.file("route policy.json", JSON.stringify({
    format: "qa.android.staging/v1", routes: [{ method: "POST", path: "/reserve" }],
    verify: { path: "/state", pointer: "/reserved", equals: true },
    cleanup: { path: "/release", verify: { path: "/state", pointer: "/reserved", equals: false } },
  }))
  const explore = (build: string, ...more: string[]) => remote(["explore", build, "desk-site", policy,
    "--may-tap", "Browse spaces,Reserve this desk", "--visible", "Reservation confirmed", "--save-as", "my-route", ...more])
  const build = apk("route", "", "org.qa.route")
  const planned = await explore(build, "--plan", "--json")
  assert.equal(planned.status, 0, planned.out + planned.err)
  const { stamp, mayTap, saveAs } = JSON.parse(planned.out)
  assert.deepEqual([mayTap, saveAs], [["Browse spaces", "Reserve this desk"], "my-route"])
  // A second transfer keeps the stamp only for the same files and options.
  for (const [reason, ...sent] of [
    [/allow-commit/, build, "--expect", stamp],
    [/plan changed/, build, "--expect", stamp, "--allow-commit", "--max-steps", "4"],
    [/plan changed/, apk("route-2", "", "org.qa.route"), "--expect", stamp, "--allow-commit"],
  ] as [RegExp, string, ...string[]][]) {
    const { status, out, err } = await explore(...sent)
    assert.equal(status, 2, out + err)
    assert.match(out + err, reason)
  }
  assert.deepEqual(calls, [])
  const found = await explore(build, "--expect", stamp, "--allow-commit")
  assert.equal(found.status, 0, found.out + found.err)
  const route = JSON.parse(found.out)
  assert.deepEqual([route.status, route.name, route.verdict, route.staging.cleanup], ["saved", "my-route", undefined, "verified"])
  assert.deepEqual(route.journey.steps.map((step: { label: string }) => step.label), ["Reserve this desk", "Reservation confirmed"])
  assert.deepEqual(calls, ["POST /reserve", "GET /state", "POST /release", "GET /state"])
  // The saved route uses the runner's own copies and starts without approval.
  assert.deepEqual(left(), [])
  const review = await remote(["qa", "verify", "--android", "my-route", "--plan"])
  assert.equal(review.status, 0, review.out + review.err)
  const next = JSON.parse(review.out).stamp
  assert.notEqual(next, stamp)
  const replay = (...more: string[]) => remote(["qa", "verify", "--android", "my-route", "--expect", ...more])
  assert.equal((await replay(stamp, "--allow-commit")).status, 2)
  assert.match((await replay(next)).err, /allow-commit/)
  assert.equal(calls.length, 4)
})
