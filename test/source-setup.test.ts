import "./support.ts"
import { test } from "node:test"
import assert from "node:assert/strict"
import { existsSync, writeFileSync } from "node:fs"
import { spawnSync } from "node:child_process"
import { join } from "node:path"
import { config, configDir, init, root, saveCase, saveConfig } from "../src/local.ts"
import { configSchema } from "../src/model.ts"
import { addSiteSource, registerLocalSource, listSources, removeSource } from "../src/source-setup.ts"
import { frozen, plan, resolve } from "../src/plan.ts"
import { serve } from "../src/server.ts"
import { getRun } from "../src/local.ts"

init()
const target = "documents"
const name = "result"
const key = { target, name }
const file = join(configDir, "private-daily-export.json")
const source = { kind: "file", title: "Daily export", file, format: "json", note: "Row count in /rows" }
const request = {
  target,
  goal: "Report three exported rows",
  probes: [
    { id: "rows", title: "Three rows", read: { source: name, path: "/rows", op: "equals", value: 3 } },
  ],
}

test("local sources are explicit, private, replaceable and removed without touching the actual file", async () => {
  writeFileSync(file, JSON.stringify({ rows: 3 }))
  saveConfig(configSchema.parse({}))
  assert.throws(() => registerLocalSource({ target: "sample", name, source }))
  assert.throws(() => registerLocalSource({ target, name: "entry", source }))
  assert.throws(() => registerLocalSource({ ...key, source, replace: true }))
  registerLocalSource({ ...key, source, enableModels: true })
  assert.equal(config().environments[target]?.allowModels, true)
  assert.equal(resolve(target).env.localOnly, true)
  assert.throws(() => registerLocalSource({ ...key, source }))
  assert.throws(() => registerLocalSource({ ...key, source, enableModels: true, replace: true }))
  assert.throws(() => addSiteSource({ target, source: { title: "Site", kind: "http", path: "/tests" } }))
  assert.throws(() => removeSource(key))
  const preview = removeSource(key, true)
  const p = await plan(request)
  assert.doesNotMatch(JSON.stringify([p, listSources(target), preview]), /private-daily/)
  saveCase("export-count", frozen(p), p.revision)
  assert.throws(() => removeSource({ ...key, revision: preview.revision }, true), /changed/)
  const newer = removeSource(key, true)
  assert.equal(newer.uses, 1)
  registerLocalSource({ ...key, source: { ...source, title: "Updated" }, replace: true })
  assert.throws(() => removeSource({ ...key, revision: newer.revision }, true), /changed/)
  assert.equal(removeSource({ ...key, revision: removeSource(key, true).revision }, true).removed, true)
  assert(existsSync(file))
  assert.deepEqual(listSources(target), [])
  await assert.rejects(plan(request), /Register a file/)
})

test("web actions cannot introduce a local file, replace an adapter, change the origin or remove a local binding", async (t) => {
  saveConfig(
    configSchema.parse({
      environments: { site: { url: "https://example.test", sources: { result: source } } },
    }),
  )
  const site = await serve(0)
  t.after(() => site.close())
  const token = (await (await fetch(site.url)).text()).match(/name="qa-key" content="([^"]+)"/)?.[1]
  assert(token)
  const call = async (data: unknown, remove = false) =>
    fetch(site.url + "/api/sources" + (remove ? "/remove" : ""), {
      method: "POST",
      headers: { origin: site.url, "X-QA-Key": token, "Content-Type": "application/json" },
      body: JSON.stringify(data),
    })
  const post = (s: unknown) => call({ target: "site", source: s })
  const http = { kind: "http", title: "Current state", path: "/api/status" }
  for (const value of [
    source,
    { kind: "adapter", module: "local.mjs", title: "Probe" },
    { ...http, file },
    { ...http, title: "result" },
    ...[
      "//other.test/data",
      "/one/../two",
      "/one%2ftwo",
      "/unsafe?token=redacted",
      "/one#part",
      "https://other.test/",
    ].map((path) => ({ ...http, path })),
  ]) {
    const response = await post(value)
    assert.equal(response.status, 400, await response.text())
  }
  assert.equal((await call({ target: "site", name: "result" }, true)).status, 400)
  const response = await post(http)
  const entry = await response.json()
  assert(response.ok)
  assert.equal(entry.name, "current-state")
  assert.equal(entry.showValues, false)
  assert.deepEqual(
    listSources("site").map((s) => s.name),
    ["entry", "result", "current-state"],
  )
  const binding = { target: "site", name: entry.name }
  const preview = await (await call(binding, true)).json()
  assert(!preview.removed && preview.revision)
  assert((await (await call({ ...binding, revision: preview.revision }, true)).json()).removed)
  assert(config().environments.site?.sources?.result)
})

test("the CLI can register, measure, save, repeat and remove independent checks with no browser or model", () => {
  saveConfig(configSchema.parse({}))
  writeFileSync(file, JSON.stringify({ rows: 3 }))
  const cli = (args: string[], code = 0) => {
    const p = spawnSync(process.execPath, ["src/cli.ts", ...args, "--json"], {
      cwd: root,
      encoding: "utf8",
      env: { ...process.env, CHROME: "/missing-browser" },
    })
    assert.equal(p.status, code, p.stdout + p.stderr)
    assert.doesNotMatch(p.stdout, /private-daily-export/)
    return JSON.parse(p.stdout)
  }
  const add = cli([
    "source",
    "add",
    target,
    name,
    "--file",
    file,
    "--format",
    "json",
    "--label",
    "Export",
    "--show-values",
  ])
  assert.equal(add.title, "Export")
  assert.equal(cli(["source", "list", target])[0].showValues, true)
  cli(["source", "add", target, name, "--file", file, "--path", "/a"], 2)
  cli(["source", "add", target, "unknown", "--adapter", "missing.mjs"], 2)
  const filename = join(configDir, "test.json")
  writeFileSync(filename, JSON.stringify(request))
  const first = cli(["run", "--file", filename, "--save", "daily"])
  assert.equal(getRun(first.id).verdict, "pass")
  writeFileSync(file, JSON.stringify({ rows: 1 }))
  const second = cli(["run", "--case", "daily"], 1)
  assert.equal(getRun(second.id).verdict, "fail")
  const rm = ["source", "remove", target, name]
  const preview = cli(rm)
  assert(preview.uses > 0)
  assert(cli([...rm, "--confirm", preview.revision]).removed)
})
