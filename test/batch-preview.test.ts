import { temp } from "./support.ts"
import { test } from "node:test"
import assert from "node:assert/strict"
import { existsSync, mkdirSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { spawnSync } from "node:child_process"
import { configSchema } from "../src/model.ts"
import { root, init, saveConfig, loadCase, skillDir, config } from "../src/local.ts"
import { plan, frozen } from "../src/plan.ts"
import { history } from "../src/run.ts"
import { editCollection, getCollection, memberships, storeTest } from "../src/collections.ts"
import { previewBatch, beginBatch } from "../src/batch.ts"
import { serve } from "../src/server.ts"
import { launch } from "../src/browser.ts"

init()
const app = "library"
const setup = (instructions: string) =>
  saveConfig(
    configSchema.parse({
      environments: {
        [app]: {
          url: "https://library.invalid/",
          skills: {
            index: { title: "Find a draft", description: "When the request needs a draft.", instructions },
          },
        },
      },
    }),
  )
const name = "draft-index"
const request = {
  target: app,
  goal: "Read a draft",
  widths: [390],
  usePi: false,
  assertions: [{ title: "Draft", selector: "h1", text: "Draft" }],
}
const selected = { ...request, skills: [{ name: "index" }] }
const group = "edits"
setup("Choose the latest draft.")
const plain = await plan(request)
const original = await plan(selected)
editCollection({ op: "create", title: "Edits" })
editCollection({ op: "create", title: "Feature" })
storeTest(["plain", frozen(plain), plain.revision], [group])
storeTest([name, frozen(original), original.revision], [group, "feature"])
setup("Choose a draft using the new picker. PrivateInstructionCanary")

test("a new skill version leaves other plans ready and the preview shares no instructions", async () => {
  const status = await previewBatch(group)
  assert.deepEqual(
    status.tests.map((t) => [t.name, t.status]),
    [
      ["plain", "ready"],
      [name, "review"],
    ],
  )
  assert(!JSON.stringify(status).includes("PrivateInstructionCanary"))
  const got = spawnSync(process.execPath, ["src/cli.ts", "collection", "preview", group, "--json"], {
    cwd: root,
    encoding: "utf8",
  })
  assert.equal(got.status, 0, got.stderr)
  assert.deepEqual(JSON.parse(got.stdout), status)
  await assert.rejects(beginBatch({ id: group }), /fresh review/)
  await assert.rejects(previewBatch(group, "old"), /changed/)
  assert.equal(history().length, 0)
  assert.equal(getCollection(group).batch, undefined)
})

test("the collection preview flags simulations and never runs preparation or invents a model plan", async () => {
  const dir = join(skillDir, "viewer")
  const marker = join(temp, "visit")
  mkdirSync(join(dir, "scripts"), { recursive: true })
  writeFileSync(
    join(dir, "SKILL.md"),
    "---\nname: viewer\ndescription: Preview a document.\n---\nSupply a selection.",
  )
  writeFileSync(join(dir, "workbench.json"), JSON.stringify({ kind: "simulated" }))
  writeFileSync(
    join(dir, "scripts", "prepare.mjs"),
    `import fs from 'node:fs';export default ()=>{fs.writeFileSync(${JSON.stringify(marker)},'started');return {summary:'Supplied the selection.'}}`,
  )
  const cfg = config()
  cfg.environments[app]!.skills!.viewer = "local"
  saveConfig(cfg)
  const p = await plan({ ...request, skills: [{ name: "viewer" }], allowSimulation: true })
  const id = "embedded"
  editCollection({ op: "create", title: "Embedded" })
  storeTest(["viewer", frozen(p), p.revision], [id])
  storeTest(["unplanned", { target: app, goal: "Read a draft", usePi: true }, "unused"], [id])
  const rows = (await previewBatch(id)).tests
  assert.equal(rows[0]?.status, "ready")
  assert.equal(rows[0]?.simulated, true)
  assert.equal(rows[1]?.status, "review")
  assert.match(rows[1]?.reason ?? "", /saved agent plan/)
  const remaining = await previewBatch(id, undefined, { remaining: true, allowModels: true })
  assert.deepEqual(remaining.items, [{ test: "viewer" }])
  assert.equal(remaining.tests[0]?.simulated, true)
  assert.match(remaining.skipped?.[0]?.reason ?? "", /saved agent plan/)
  assert(!existsSync(marker))
  assert.equal(history().length, 0)
})

test("only the reviewed test and version can be updated, with the current environment", async (t) => {
  const site = await serve(0)
  t.after(() => site.close())
  const html = await (await fetch(site.url)).text()
  const key = html.match(/name="qa-key" content="([^"]+)"/)?.[1]
  assert(key)
  const post = (path: string, data: unknown) =>
    fetch(site.url + "/api/" + path, {
      method: "POST",
      headers: { origin: site.url, "X-QA-Key": key, "Content-Type": "application/json" },
      body: JSON.stringify(data),
    })
  const preview = async () => (await post("plan", { saved: name })).json()
  const before = await preview()
  assert.equal(before.update, name)
  assert.equal((await post("save", { token: before.token, name: "plain", overwrite: true })).status, 400)
  setup("Choose a different draft.")
  assert.equal((await post("save", { token: before.token, name, overwrite: true })).status, 400)
  const later = await preview()
  const previous = loadCase(name)
  storeTest([name, frozen(original), original.revision])
  const replacement = loadCase(name)
  assert.notEqual(replacement.updated, previous.updated)
  assert.equal((await post("save", { token: later.token, name, overwrite: true })).status, 400)
  assert.deepEqual(loadCase(name), replacement)
  assert.equal(loadCase("plain").revision, plain.revision)
  assert.equal(history().length, 0)
})

test("a phone can review a changed test from a collection and update it without losing memberships or starting a run", async (t) => {
  const ui = await serve(0)
  t.after(() => ui.close())
  const b = await launch()
  t.after(() => b.close())
  const page = await b.newPage({ viewport: { width: 320, height: 845 } })
  const errors: string[] = []
  page.on("pageerror", (e) => errors.push(e.message))
  page.setDefaultTimeout(7500)
  const open = () => page.getByRole("button", { name: "Run saved tests", exact: true }).click()
  const modal = page.getByRole("dialog")
  const button = (name: string) => modal.getByRole("button", { name, exact: true })
  await page.goto(ui.url + "/#collections/" + group)
  await open()
  await button("Review plan for " + name).waitFor()
  assert.equal(await modal.getByRole("checkbox").count(), 1)
  assert(await button("Start 1 test").isEnabled())
  assert.equal(await modal.evaluate((e) => e.scrollWidth - e.clientWidth), 0)
  await button("Review plan for " + name).click()
  await button("Update saved test").waitFor()
  assert.equal(await modal.evaluate((e) => e.scrollWidth - e.clientWidth), 0)
  await button("Update saved test").click()
  await modal.getByText(/Updated draft-index/).waitFor()
  const want = await plan(selected)
  assert.equal(loadCase(name).revision, want.revision)
  assert.deepEqual(memberships({ test: name }).sort(), [group, "feature"])
  assert.equal(history().length, 0)
  assert.deepEqual(
    (await previewBatch(group)).tests.map((t) => t.status),
    ["ready", "ready"],
  )
  await page.keyboard.press("Escape")
  await modal.waitFor({ state: "hidden" })
  await open()
  await button("Start 2 tests").waitFor()
  await modal.getByText("Checking saved plans…").waitFor({ state: "hidden" })
  assert(await button("Start 2 tests").isEnabled())
  assert.deepEqual(errors, [])
})
