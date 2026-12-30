import "./support.ts"
import assert from "node:assert/strict"
import { execFile } from "node:child_process"
import { once } from "node:events"
import { existsSync, readFileSync, statSync } from "node:fs"
import { createServer } from "node:http"
import { join } from "node:path"
import { test, type TestContext } from "node:test"
import { caseInventory, configPath, getRun, hasCase, init, loadCase, root, runPath, saveConfig } from "../src/local.ts"
import { configSchema } from "../src/model.ts"
import { history } from "../src/run.ts"

init()
const reset = (environments = {}) => saveConfig(configSchema.parse({ environments }))
const settings = () => readFileSync(configPath, "utf8")
const names = () => caseInventory().available.map((t) => t.name).sort()
// The site runs in this process, so the command must not block it.
function qa(args: string[], exit = 0) {
  return new Promise<{ out: string; err: string }>((resolve, reject) => {
    execFile(process.execPath, [join(root, "src/cli.ts"), ...args], { timeout: 60000, maxBuffer: 2 ** 25 }, (error, out, err) => {
      const code = error ? error.code : 0
      if (code !== exit) return reject(new Error(args.join(" ") + " exited " + code + "\n" + err + out.slice(0, 1500)))
      resolve({ out, err })
    })
  })
}
const json = async (args: string[], exit = 0) => JSON.parse((await qa([...args, "--json"], exit)).out)
const html = (title: string, body = "") =>
  '<!doctype html><html lang="en"><title>' + title + '</title><meta name="viewport" content="width=device-width">' +
  "<main><h1>" + title + '</h1><p>Open today</p><button style="min-height:44px">Browse</button>' + body + "</main></html>"
async function shop(t: TestContext) {
  const calls: string[] = []
  const state = { broken: false }
  const server = createServer((req, res) => {
    if (req.url === "/favicon.ico") return res.writeHead(204).end()
    calls.push(req.method + " " + req.url)
    if (req.url === "/members") return res.writeHead(302, { Location: "/" }).end()
    res.setHeader("Content-Type", "text/html; charset=utf-8")
    if (req.url === "/") return res.end(html("Shop", '<p id="home-ready">Ready</p>'))
    if (req.url === "/delivery" && !state.broken) return res.end(html("Delivery"))
    if (req.url === "/search-page") return res.end(html("Search", '<script>fetch("/search",{method:"POST"}).catch(()=>{})</script>'))
    res.writeHead(404).end(html("Missing"))
  }).listen(0, "127.0.0.1")
  await once(server, "listening")
  t.after(() => {
    server.closeAllConnections()
    server.close()
  })
  return { calls, state, url: "http://127.0.0.1:" + (server.address() as { port: number }).port }
}

test("a page saved from the smoke command is measured by the site's next verification", async (t) => {
  const { url, calls, state } = await shop(t)
  reset({ shop: { url: url + "/", ready: "#home-ready", widths: [390], screenshots: true, readPaths: ["/search"] } })
  const before = settings()

  const dry = await qa(["smoke", "shop", "--path", "/delivery", "--save", "delivery", "--plan"])
  assert.match(dry.out, /Page smoke test of \/delivery/)
  assert(dry.out.includes(url + "/delivery"))
  assert.match(dry.out, /ready marker is for its start page/)
  assert.match(dry.out, /Nothing was opened or saved/)
  const full = await json(["smoke", "shop", "--path", "/delivery", "--save", "delivery", "--plan"])
  assert.deepEqual([full.request.target, full.request.path, full.effect], ["shop", "/delivery", "inspect"])
  assert.deepEqual([calls, names(), history().length], [[], [], 0])

  // The start page alone has the ready marker. Waiting for it here would fail.
  const saved = await qa(["smoke", "shop", "--path", "/delivery", "--save", "delivery"])
  assert.match(saved.err, /Saved delivery for shop\. qa verify --environment shop includes it\./)
  assert.deepEqual(calls.splice(0), ["GET /delivery"])
  const { request } = loadCase("delivery")
  assert.deepEqual([request.target, request.path, request.goal], ["shop", "/delivery", "Page smoke test of /delivery"])
  assert.equal(settings(), before)

  const report = await json(["verify", "--environment", "shop"])
  assert.equal(report.verdict, "pass")
  const rows = report.items[0].rows
  assert.deepEqual(rows.map((r: { id: string }) => r.id), ["delivery"])
  assert.deepEqual(calls.splice(0), ["GET /delivery"])
  const run = getRun(rows[0].run)
  assert.equal(run.plan.request.path, "/delivery")
  const shot = run.rows.find((r) => r.id === "render")?.evidence
  assert(shot && statSync(join(runPath(run.id), shot)).size > 0)

  state.broken = true
  const failed = await json(["verify", "--environment", "shop"], 1)
  assert.equal(failed.verdict, "fail")
  assert.deepEqual(calls.splice(0), ["GET /delivery"])
})

test("another page gets no approvals or stand-in evidence from its site", async (t) => {
  const { url, calls } = await shop(t)
  reset({ shop: { url: url + "/", widths: [390], readPaths: ["/search"], allowScripts: true, allowModels: true } })
  const blocked = await json(["smoke", "shop", "--path", "/search-page"], 2)
  assert.equal(blocked.verdict, "inconclusive")
  assert.deepEqual(blocked.plan.models, {})
  assert(!blocked.plan.request.scripts && !blocked.plan.request.readPaths)
  assert.deepEqual(calls.splice(0), ["GET /search-page"])
  const moved = await json(["smoke", "shop", "--path", "/members"], 2)
  assert.equal(moved.verdict, "inconclusive")
  assert.match(JSON.stringify(moved.rows), /The site opened .* instead of \/members/)
})

test("the start page keeps its ready marker with or without --path", async () => {
  reset({ shop: { url: "https://shop.invalid/", ready: "#home" }, team: { url: "https://shop.invalid/team" } })
  const plain = await json(["smoke", "shop", "--plan"])
  const start = await json(["smoke", "shop", "--path", "/", "--plan"])
  assert.equal(start.request.path, undefined)
  assert.equal(start.revision, plain.revision)
  assert.match((await qa(["smoke", "shop", "--path", "/", "--plan"])).out, /Waits for the site's ready marker/)
  // A path is absolute. It never continues from the site's own start page.
  assert.equal((await json(["smoke", "team", "--path", "/", "--plan"])).request.path, "/")
  assert((await qa(["smoke", "team", "--path", "/delivery", "--plan"])).out.includes("https://shop.invalid/delivery"))
})

test("a direct address stays separate and names the exact command for each matching site", async (t) => {
  const { url, calls } = await shop(t)
  const port = new URL(url).port
  reset({
    market: { url: url + "/", widths: [390] },
    other: { url: "http://localhost:" + port + "/" },
    secure: { url: "https://127.0.0.1:" + port + "/" },
  })
  const before = settings()
  const args = ["smoke", url + "/delivery", "--widths", "390", "--no-screenshots", "--save", "raw"]
  const dry = await qa([...args, "--plan"])
  assert.match(dry.err, /raw would be saved for a direct address/)
  assert.match(dry.err, /qa smoke market --path \/delivery --widths 390 --no-screenshots --save raw$/m)
  assert.deepEqual([calls, hasCase("raw")], [[], false])

  const { out, err } = await qa([...args, "--json"])
  assert.equal(JSON.parse(out).verdict, "pass")
  assert.equal(loadCase("raw").request.target, url + "/delivery")
  assert.equal(settings(), before)
  assert.doesNotMatch(err, /smoke (?:other|secure)/)
  await qa(["verify", "--environment", "market"], 2)

  // The suggested command works as printed and leaves the first test alone.
  const command = err.match(/^ {2}qa (smoke .+)$/m)?.[1]
  assert.equal(command, "smoke market --path /delivery --widths 390 --no-screenshots --save raw-market")
  await qa(command.split(" "))
  assert.equal(loadCase("raw").request.target, url + "/delivery")
  const report = await json(["verify", "--environment", "market"])
  assert.deepEqual(report.items[0].rows.map((r: { id: string }) => r.id), ["raw-market"])
  assert.equal(report.verdict, "pass")
})

test("guidance covers new sites, start pages, quoting and private queries", async () => {
  reset({ shop: { url: "https://shop.invalid/" }, sale: { url: "https://shop.invalid/sale" } })
  const note = async (url: string) => (await qa(["smoke", url, "--save", "page", "--plan"])).err
  const fresh = await note("https://new.invalid/delivery")
  assert.match(fresh, /No saved site uses https:\/\/new\.invalid/)
  assert.match(fresh, /qa env add SITE https:\/\/new\.invalid\/\n {2}qa smoke SITE --path \/delivery --save page/)
  const sale = await note("https://shop.invalid/sale")
  assert.match(sale, /qa smoke shop --path \/sale --save page/)
  assert.match(sale, /qa smoke sale --save page/)
  assert.match(await note("https://shop.invalid/$(id);x"), /--path '\/\$\(id\);x' --save/)
  const secret = await qa(["smoke", "https://shop.invalid/a?ref=PrivateCanary", "--save", "page", "--plan"])
  assert.doesNotMatch(secret.out + secret.err, /PrivateCanary|--path \/a/)
  assert.match(secret.err, /query string or encoded path cannot be used/)
  assert.match((await qa(["smoke", "https://shop.invalid/a", "--read-paths", "/x", "--save", "page", "--plan"])).err, /approval does not carry over/)
  assert.deepEqual((await qa(["smoke", "https://shop.invalid/a", "--plan"])).err, "")
})

test("unsafe or ambiguous smoke settings stop before anything opens or is saved", async () => {
  reset({ shop: { url: "https://shop.invalid/" } })
  const tests = names()
  const runs = history().length
  const cases: [string[], RegExp][] = [
    [["shop", "--path", "delivery"], /exact path such as/],
    [["shop", "--path", ""], /exact path such as/],
    [["shop", "--path", "//evil.invalid/x"], /exact path such as/],
    [["shop", "--path", "https://evil.invalid/"], /exact path such as/],
    [["shop", "--path", "/a/../b"], /exact path such as/],
    [["shop", "--path", "/a?token=PrivateCanary"], /exact path such as/],
    [["shop", "--path", "/a", "--path", "/b"], /one page at a time/],
    [["https://shop.invalid", "--path", "/a"], /saved site/],
    [["shop.invalid", "--path", "/a"], /saved site/],
    [["missing", "--path", "/a"], /Unknown environment/],
    [["control", "--path", "/a"], /needs a saved website/],
    [["shop", "--path", "/a", "--read-paths", "/x"], /Permissions/],
    [["shop", "--path", "/a", "--account", "admin"], /Unexpected --account/],
    [["shop", "/a"], /--path \/page/],
    [["shop", "--plan", "--summary"], /--plan/],
    [["shop", "--plan", "--save", "Not Valid"], /lowercase name/],
  ]
  const results = await Promise.all(cases.slice(0, 8).map(([args]) => qa(["smoke", ...args], 2)))
  results.push(...await Promise.all(cases.slice(8).map(([args]) => qa(["smoke", ...args], 2))))
  results.forEach(({ out, err }, i) => {
    assert.match(out + err, cases[i]![1], cases[i]![0].join(" "))
    assert.doesNotMatch(out + err, /PrivateCanary/)
  })
  assert.match((await qa(["run", "shop", "--path", "/a"], 2)).err, /Unexpected --path/)
  assert.match((await qa(["run", "shop", "--plan"], 2)).err, /Unexpected --plan/)
  assert.deepEqual([names(), history().length], [tests, runs])
  assert(existsSync(configPath))
})

test("saving a bundled example still works and points to a command that can run it", async () => {
  const { err } = await qa(["smoke", "control", "--widths", "390", "--save", "opening"])
  assert.match(err, /Repeat it with qa run --case opening/)
  assert.equal(loadCase("opening").request.target, "control")
  assert.match((await qa(["smoke", "--help"])).out, /qa smoke shop --path \/delivery --save delivery/)
})
