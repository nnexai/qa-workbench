import { temp } from "./support.ts"
import assert from "node:assert/strict"
import { spawn } from "node:child_process"
import { once } from "node:events"
import { existsSync, readFileSync } from "node:fs"
import { createServer } from "node:http"
import { join } from "node:path"
import { test, type TestContext } from "node:test"
import { setTimeout as delay } from "node:timers/promises"
import type { Browser } from "playwright-core"
import { launch } from "../src/browser.ts"
import { config, dataDir, init, root, write } from "../src/local.ts"
import { serve } from "../src/server.ts"
import { SignIn } from "../src/sign-in.ts"

init()

// Spawn from a different working directory. Keeping the parent event loop
// free lets CLI processes operate on real state owned by this UI server.
async function cli(args: string[], input?: unknown, code = 0, home = temp) {
  const processArgs = [...args, "--json"]
  const child = spawn(process.execPath, [join(root, "src/cli.ts"), ...processArgs], {
    env: { ...process.env, QA_WORKBENCH_HOME: home },
    cwd: temp,
    timeout: 30000,
  })
  let stdout = "",
    stderr = ""
  child.stdout.on("data", (bytes) => (stdout += bytes))
  child.stderr.on("data", (bytes) => (stderr += bytes))
  child.stdin.end(typeof input === "string" ? input : JSON.stringify(input))
  const [exit] = await once(child, "close")
  assert.equal(exit, code, JSON.stringify({ args, stderr, stdout: stdout.slice(0, 500) }))
  return JSON.parse(stdout)
}

async function server(t: TestContext, signIn?: SignIn) {
  const ui = await serve(0, signIn)
  t.after(() => ui.close())
  const page = await (await fetch(ui.url)).text()
  const key = page.match(/name="qa-key" content="([^"]+)"/)![1]!
  async function api(path: string, value?: unknown) {
    const reply = await fetch(ui.url + "/api/" + path, {
      method: value ? "POST" : "GET",
      headers: { Origin: ui.url, "X-QA-Key": key, "Content-Type": "application/json" },
      body: value ? JSON.stringify(value) : undefined,
    })
    const data = await reply.json()
    assert.equal(reply.status < 300, true, JSON.stringify(data).slice(0, 200))
    return data
  }
  return { api, port: new URL(ui.url).port, key }
}

test("agent help, schemas and invalid options do not create a workspace or start work", async () => {
  const home = join(temp, "untouched")
  const help = (...args: string[]) => cli(args, undefined, 0, home)
  const index = await help("--help")
  assert(index.commands.includes("state") && index.commands.includes("env"))
  assert.equal(new Set(index.commands).size, index.commands.length)
  assert(index.groups.Apps.includes("verify") && index.groups.Apps.includes("android"))
  assert(index.groups.Projects.includes("project") && index.groups.Projects.includes("work"))
  assert.match((await help("env", "add", "--help")).text, /--enable-models/)
  assert.match((await help("help", "run")).text, /--requirement/)
  assert.match((await help("--skill")).text, /qa export ID --json/)
  assert((await help("env", "add", "--schema")).required.includes("url"))
  assert.equal((await help("env", "update", "--schema")).properties.url, undefined)
  assert((await help("journey", "--schema")).properties.steps)
  assert((await help("skill", "--schema")).properties.instructions)
  assert((await help("models", "--schema")).properties.models)
  const err = await cli(["run", "control", "--accunt", "unused"], undefined, 2, home)
  assert.match(err.error, /--accunt/)
  assert(!existsSync(home))
})

test("the CLI manages a site and its setup without copying private field values into state", async (t) => {
  const offline = await cli(["state"])
  assert.equal(offline.server.online, false)
  const { api, key } = await server(t)
  const site = "editor"
  assert.equal(
    (await cli(["env", "add", site, "https://editor.invalid/start", "--widths", "390,1024"])).name,
    site,
  )
  const input = {
    readPaths: ["/lookup"],
    agentWritePaths: ["/preview"],
    resources: ["https://static.invalid"],
    locale: "en-GB",
    timezone: "Europe/London",
    allowModels: true,
    allowScripts: false,
  }
  await cli(["env", "update", site, "--file", "-"], input)
  const current = (await api("catalog")).environments.find((e: any) => e.name === site)
  assert.deepEqual(current.readPaths, input.readPaths)
  assert.equal(current.allowScripts, false)
  assert(current.allowModels)
  await cli(["env", "update", site, "--file", "-"], { url: "https://other.invalid" }, 2)
  await cli(["env", "update", site, "--file", "-"], { accounts: { other: "outside.json" } }, 2)
  assert.equal(config().environments[site]?.url, "https://editor.invalid/start")
  await api("permissions", { name: site, allowModels: false })
  assert.equal((await cli(["env", "show", site])).allowModels, false)
  const pair = { first: "FirstCanary", second: "SecondCanary" }
  await cli(["data", "add", site, "draft", "--file", "-", "--restricted", "--note", "For checks only"], pair)
  const updated = await cli(["data", "update", site, "draft", "--file", "-"], { first: "ThirdCanary" })
  assert.equal(updated.access, "restricted")
  assert.equal(updated.note, "For checks only")
  assert.deepEqual(config().environments[site]!.fixtures.draft, { first: "ThirdCanary", second: pair.second })
  const limited = await cli([
    "data",
    "update",
    site,
    "draft",
    "--drop",
    "first",
    "--clear-note",
    "--available",
  ])
  assert.deepEqual(limited.fields, ["second"])
  assert.equal(limited.note, undefined)
  assert.equal(limited.access, "available")
  const guidance = { description: "Where to start", instructions: "Open the saved drafts menu." }
  await cli(["skill", "add", site, "drafts", "--file", "-"], guidance)
  const read = await api("skill", { op: "get", target: site, name: "drafts" })
  await cli(["skill", "update", site, "drafts", "--file", "-", "--revision", read.revision], {
    ...guidance,
    title: "Draft menu",
  })
  assert.equal((await cli(["skill", "show", site, "drafts"])).value.title, "Draft menu")
  await cli(["skill", "remove", site, "drafts", "--confirm", read.revision], undefined, 2)
  const rev = (await cli(["skill", "remove", site, "drafts"])).revision
  assert((await cli(["skill", "remove", site, "drafts", "--confirm", rev])).removed)
  const journey = {
    title: "Visible heading",
    effect: "inspect",
    steps: [{ op: "expect", id: "heading", title: "A heading", selector: "h1", state: "visible" }],
  }
  await cli(["journey", "add", site, "opening", "--file", "-"], journey)
  await cli(["journey", "add", site, "unsafe", "--file", "-"], { ...journey, module: "untrusted.mjs" }, 2)
  assert.equal((await cli(["journey", "list", site]))[0].id, "opening")
  await cli(["models", "set", "--default", "example/runner"])
  await cli(["models", "set", "reviewer", "example/review", "--thinking", "medium"])
  assert.equal((await api("catalog")).models.reviewer.thinking, "medium")
  const full = await cli(["state", "--full"])
  assert.equal(full.runnerModel, "example/runner")
  assert(!JSON.stringify(full).includes(key))
  assert.doesNotMatch(JSON.stringify(full), /Canary|untrusted.mjs/)
  assert.equal(full.environments.find((e: any) => e.name === site).fixtureFields.draft[0], "second")
  assert.deepEqual((await cli(["models", "clear", "reviewer"])).models, {})
  assert.equal((await cli(["models", "clear", "default"])).runnerModel, undefined)
})

test("a UI preview can be inspected, saved, started once and inspected as evidence by a different CLI", async (t) => {
  const { api } = await server(t)
  const input = { target: "sample", goal: "Test the dialog", checks: ["dialog"], widths: [1024] }
  const { token, plan } = await api("plan", { input })
  const workspace = await cli(["state"])
  assert.equal(workspace.previews[0].token, token)
  assert.deepEqual((await cli(["preview", "show", token])).plan, plan)
  const a = await cli(["collection", "create", "Release", "--id", "release"])
  const b = await cli(["collection", "create", "Forms"])
  const both = a.id + "," + b.id
  await cli(["save", token, "dialog", "--collection", both])
  assert.deepEqual((await cli(["case", "show", "dialog"])).collections, [a.id, b.id])
  assert.equal((await api("catalog")).cases[0].name, "dialog")
  const { id } = await cli(["start", token, "--collection", both])
  const finished = await cli(["wait", id], undefined, 1)
  assert.equal(finished.verdict, "fail")
  assert.equal(finished.format, "qa.run-status/v1")
  assert.equal(finished.view, "#runs/" + id)
  assert(finished.summary)
  assert.equal(finished.coverage.missing.length, 0)
  assert.match((await cli(["start", token], undefined, 2)).error, /already used/)
  const state = await cli(["state", id, "--full"])
  assert.deepEqual(state.run, await api("runs/" + id))
  assert.equal(state.run.id, id)
  assert.equal((await cli(["case", "list", "--query", "dialog"])).cases[0].latest.id, id)
  await cli(["mark", id, "--title", "Sentinel title", "--pin", "--revision", "null"])
  assert.equal((await cli(["list", "--pinned", "--query", "sentinel", "--last", "1"]))[0].id, id)
  assert.equal((await cli(["list", "--status", "pass", "--target", "sample"])).length, 0)
  const search = await cli(["history", "--status", "attention", "--query", "failed   SeNtiNel sample"])
  assert.deepEqual(
    search.map((r: any) => r.id),
    [id],
  )
  const open = await cli(["history", "--by-requirement", "--status", "attention", "--collection", a.id])
  assert.equal(open[0].latest[0].id, id)
  assert(!(await cli(["history", "--unassigned"])).some((r: any) => r.id === id))
  assert(!(await cli(["case", "list", "--unassigned"])).cases.some((c: any) => c.name === "dialog"))
  assert.equal((await cli(["case", "list", "--query", "dialog sample"])).cases[0].name, "dialog")
  await cli(["history", "--unassigned", "--collection", a.id], undefined, 2)
  await cli(["history", "--status", "pending"], undefined, 2)
  const { screenshots } = await cli(["evidence", id])
  const ref = screenshots[0].observations.find((r: any) => r.regions?.length).ref
  assert.equal((await cli(["show", id, "--finding", ref])).rows.length, 1)
  assert((await cli(["events", id])).length > 0)
  const raw = await cli(["evidence", id, "--finding", ref, "--out", "original.png"])
  const marked = await cli(["evidence", id, "--finding", ref, "--annotate", "--out", "marked.png"])
  assert.equal(raw.sha256, marked.original.sha256)
  assert.notEqual(marked.sha256, raw.sha256)
  await cli(["evidence", id, "--finding", ref, "--out", "original.png"], undefined, 2)
  await cli(["evidence", id, "--shot", "../outside.png", "--out", "bad.png"], undefined, 2)
  assert(!existsSync(join(temp, "bad.png")))
  const html = await cli(["report", id, "--out", "local.html", "--include-images"])
  assert.match(readFileSync(html.path, "utf8"), /data:image\/png;base64/)
  const next = await cli(["preview", "--previous", id])
  assert.equal((await api("state")).previews[0].token, next.token)
  await cli(["preview", "discard", next.token])
  assert.equal((await api("state")).previews.length, 0)
  const batch = await cli(["collection", "run", a.id, "--tests", "dialog", "--recheck", "--background"])
  for (let i = 0; i < 80; i++) {
    const group = (await api("catalog")).collections.find((g: any) => g.id === a.id)
    if (group.batch?.ended) break
    await delay(250)
  }
  const completed = await cli(["collection", "show", a.id])
  assert.equal(completed.batch.id, batch.id)
  assert.equal(completed.batch.items[0].before.run, id)
  const after = completed.batch.items[0].run
  assert.equal((await cli(["collection", "status", b.id])).tests[0].latest.id, id)
  const comparison = await cli(["compare", id, after, "--visual"])
  const check = comparison.visual.pairs[0].checks[0].key
  const diff = await cli(["compare", id, after, "--visual", "--check", check, "--out", "diff.png"])
  assert(diff.bytes > 0)
  const current = await cli([
    "collection",
    "edit",
    b.id,
    "--title",
    "Dialogs",
    "--description",
    "Before edits",
  ])
  await cli(["collection", "delete", b.id, "--confirm", b.revision], undefined, 2)
  await cli(["collection", "members", b.id, "--revision", current.revision, "--file", "-"], {
    runs: [id],
    tests: [],
  })
  const assignment = await cli(["collection", "assign", "--run", id, "--collection", a.id])
  assert.deepEqual(assignment.ids, [a.id])
  const remove = await cli(["case", "remove", "dialog"])
  await cli(["case", "remove", "dialog", "--confirm", remove.revision])
  assert((await cli(["remove", after])).confirm === after)
  await cli(["remove", after, "--confirm", id], undefined, 2)
  await cli(["remove", after, "--confirm", after])
  assert.equal(
    (await api("catalog")).runs.some((x: any) => x.id === after),
    false,
  )
  assert.equal(
    (await api("catalog")).runs.some((x: any) => x.id === id),
    true,
  )
})

test("live planning, sign-in and cancellation use the same local server without displaying session values", async (t) => {
  const app = createServer((req, res) => {
    if (req.url === "/slow") return
    if (req.url === "/join") {
      res.writeHead(303, { Location: "/", "Set-Cookie": "demo=SessionCanary; HttpOnly; Path=/" })
      return res.end()
    }
    res.writeHead(200, { "Content-Type": "text/html" })
    const body = req.headers.cookie?.includes("SessionCanary")
      ? "<main><h1>My drafts</h1><button>Sign out</button></main>"
      : '<main><h1>Drafts</h1><a style="display:inline-block;padding:16px" href="/join">Join</a></main>'
    res.end('<!doctype html><html lang="en"><title>Drafts</title><body>' + body + "</body></html>")
  })
  app.listen(0, "127.0.0.1")
  await once(app, "listening")
  t.after(() => {
    app.closeAllConnections()
    app.close()
  })
  const addr = app.address()
  assert(addr && typeof addr !== "string")
  const url = "http://127.0.0.1:" + addr.port
  const receipt = await cli(["smoke", url, "--widths", "390", "--read-paths", "/lookup", "--summary"])
  assert.equal(receipt.format, "qa.run-status/v1")
  await cli(["env", "add", "from-url", "--from-run", receipt.id])
  const copy = await cli(["env", "show", "from-url"])
  assert.deepEqual(copy.widths, [390])
  assert.deepEqual(copy.readPaths, [])
  assert.equal(copy.allowModels, false)
  assert.equal(copy.screenshots, false)
  const windows: Browser[] = []
  const flow = new SignIn(async () => {
    const browser = await launch()
    windows.push(browser)
    return browser
  })
  const { api } = await server(t, flow)
  await cli(["env", "add", "signin", url, "--enable-models"])
  const opened = await cli(["account", "open", "signin", "--label", "Test member"])
  const state = await cli(["state"])
  assert.equal(state.signIn.id, opened.id)
  assert.equal(state.signIn.name, "test-member")
  assert.equal(state.signIn.url, undefined)
  const tab = windows[0]!.contexts()[0]!.pages()[0]!
  await tab.getByRole("link", { name: "Join" }).click()
  await tab.getByText("My drafts").waitFor()
  const saved = await cli(["account", "save", opened.id, "--text", "My drafts"])
  assert.equal(saved.name, state.signIn.name)
  const accounts = await cli(["account", "list", "signin"])
  assert.deepEqual(accounts, [{ name: saved.name, title: "Test member", method: "session" }])
  const refreshed = await api("sign-in/open", { target: "signin", title: saved.title, refresh: saved.name })
  await cli(["account", "cancel", refreshed.id])
  assert.equal(flow.status, undefined)
  assert.doesNotMatch(JSON.stringify(await cli(["state", "--full"])), /SessionCanary/)
  const preview = await cli(["account", "forget", "signin", saved.name])
  await cli(["account", "forget", "signin", saved.name, "--confirm", preview.revision])
  assert.deepEqual(await cli(["account", "list", "signin"]), [])
  await cli(["models", "set", "planner", "example/planner"])
  const { id } = await cli(["launch", url + "/slow", "Verify visible heading", "--data", "-"], {
    draft: "HiddenCanary",
  })
  const job = await cli(["planning", "show", id])
  assert.deepEqual(job.inputKeys, ["draft"])
  assert.doesNotMatch(JSON.stringify(job), /HiddenCanary/)
  assert.equal((await api("catalog")).planning.id, id)
  await cli(["planning", "cancel", id])
  assert.equal((await cli(["planning", "wait", id], undefined, 130)).stage, "cancelled")
  assert.equal((await cli(["state"])).planning, null)
})

test("server selection verifies the workspace and fails closed before forwarding data", async (t) => {
  const first = await server(t)
  const second = await server(t)
  const ambiguous = await cli(["state"], undefined, 2)
  assert.match(ambiguous.error, /--port/)
  const preview = await cli(["preview", "control", "--checks", "validation", "--port", first.port])
  assert.equal((await first.api("state")).previews[0].token, preview.token)
  assert.equal((await second.api("state")).previews.length, 0)
  const requests: string[] = []
  const different = createServer((req, res) => {
    requests.push(req.method + " " + req.url)
    res.end('<meta name="qa-key" content="deadbeef">')
  })
  different.listen(0, "127.0.0.1")
  await once(different, "listening")
  t.after(() => {
    different.closeAllConnections()
    different.close()
  })
  const address = different.address()
  assert(address && typeof address !== "string")
  write(join(dataDir, "services", process.pid + "-" + address.port + ".json"), { fingerprint: "wrong" })
  const denied = await cli(
    ["preview", "sample", "--requirement", "-", "--port", String(address.port)],
    "Private request",
    2,
  )
  assert.match(denied.error, /No matching Workbench/)
  assert.deepEqual(requests, ["GET /"])
})
