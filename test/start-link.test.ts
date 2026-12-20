import "./support.ts"
import { test } from "node:test"
import assert from "node:assert/strict"
import { once } from "node:events"
import { createServer } from "node:http"
import { join } from "node:path"
import { spawnSync } from "node:child_process"
import { init, config, saveConfig, root, runPath, loadCase } from "../src/local.ts"
import { configSchema } from "../src/model.ts"
import { readFileSync, readdirSync } from "node:fs"
import { listData, removeEntry, saveData } from "../src/setup.ts"
import { linkRedactor, startingLink } from "../src/start-link.ts"
import { resolve, plan, frozen } from "../src/plan.ts"
import { active, replay, start } from "../src/run.ts"
import { serve } from "../src/server.ts"
import { launch } from "../src/browser.ts"
import { editCollection, storeTest } from "../src/collections.ts"
import { beginBatch } from "../src/batch.ts"
import { availableEntries, dataReferences } from "../src/test-data.ts"
import { history } from "../src/run.ts"
import { caseHistory } from "../src/case-history.ts"

init()
const target = "website",
  name = "handoff",
  title = "Review an order",
  info = { title }
const make = (url = "https://test.invalid/") =>
  saveConfig(
    configSchema.parse({
      environments: {
        [target]: { url, ready: "#home-only", timezone: "Europe/Berlin", screenshots: true, widths: [390] },
      },
    }),
  )
test("private starting addresses open only on the chosen site and expire at local midnight", async () => {
  make()
  const redact = linkRedactor("https://test.invalid/path?ref=opaque%2Btest%2Ftext&view=list")
  assert.equal(redact("list opaque+test/text opaque%2Btest%2Ftext"), "list [link data] [link data]")
  const add = (url: string) => saveData({ target, name, info, link: { url } })
  for (const bad of [
    "file:///tmp/url",
    "//test.invalid/x",
    "https://user:test@test.invalid/",
    "http://test.invalid/x",
    "https://sub.test.invalid/x",
    "https://test.invalid:8443/x",
    "https://test.invalid/x?code=abc",
    "https://test.invalid/x?key=abc",
    "https://test.invalid/?tOkEn=a",
    "https://test.invalid/#access_token=x",
    "https://test.invalid/?return=https%3A%2F%2Fother.invalid%2F%3Fpassword%3Da",
  ]) {
    assert.throws(() => add(bad), bad)
  }
  assert.deepEqual(listData(target), [])
  const link = { url: "https://test.invalid/view?ref=ABCDEFGHIJKLMNO", useBefore: "2032-01-02" }
  saveData({ target, name, info, link })
  const { profile, env } = resolve(target)
  assert.equal(startingLink(profile, name, new Date("2032-01-01T22:59:59Z"))?.url, link.url)
  assert.throws(() => startingLink(profile, name, new Date("2032-01-01T23:00:00Z")), /expired/)
  assert.deepEqual(env.startLinks?.[name], { useBefore: link.useBefore })
  assert.equal(startingLink(profile), undefined)
  assert.deepEqual(availableEntries(profile), [])
  assert.equal(dataReferences(profile, { fixture: name }).size, 0)
  assert.throws(() => saveData({ target, name, info, value: "ordinary", replace: true }), /entry type/)
  saveData({ target, name, info, replace: true, link: {} })
  assert.equal(config().environments[target]!.startLinks![name]!.url, link.url)
  saveData({
    target,
    name: "second",
    info: { title: "Second entry" },
    link: { url: "https://test.invalid/another" },
  })
  await assert.rejects(plan({ target, goal: "Just look", fixture: [name, "second"] }), /only one/)
  await assert.rejects(
    plan({ target, goal: "check", fixture: name, responseOnly: true }),
    /browser test|response check/i,
  )
  assert.doesNotMatch(JSON.stringify([env, listData(target)]), /ABCDEFGHIJKLMNO/)
  saveData({ target, name, info, replace: true, link: { useBefore: "2000-01-02" } })
  await assert.rejects(plan({ target, goal: "Check", fixture: name }), /expired/)
})
test("a saved browser test follows fresh opaque values but a preview, route or replay cannot change silently", async (t) => {
  const visits: string[] = []
  const site = createServer((req, res) => {
    const u = new URL(req.url!, "http://localhost")
    if (u.pathname !== "/favicon.ico")
      visits.push(u.pathname + " " + (u.searchParams.get("ref")?.slice(0, 12) || ""))
    res.setHeader("Content-type", "text/html")
    res.end(u.pathname === "/review" ? "<main id='review'>Review</main>" : "<main>Home</main>")
  })
  site.listen(0, "127.0.0.1")
  await once(site, "listening")
  t.after(() => {
    site.closeAllConnections()
    site.close()
  })
  const addr = site.address()
  assert(addr && typeof addr !== "string")
  const url = "http://127.0.0.1:" + addr.port
  make(url)
  const secret = "NoRunCanEcho" + "a".repeat(2800)
  const cmd = spawnSync(
    process.execPath,
    [join(root, "src/cli.ts"), "data", "add", target, name, "--label", title, "--start-link", "--file", "-"],
    { input: url + "/review?ref=" + secret + "%2B%2F%3D\n", encoding: "utf8" },
  )
  assert.equal(cmd.status, 0, cmd.stderr)
  assert(!cmd.stdout.includes("NoRunCanEcho"))
  const req = {
    target,
    fixture: name,
    goal: "Show review",
    assertions: [{ title: "Review is open", selector: "#review" }],
  }
  const p = await plan(req)
  assert(p.caseRevision)
  assert(!p.screenshots)
  assert(p.warnings.some((w) => w.includes(title)))
  assert(!JSON.stringify(p).includes("NoRunCanEcho"))
  const group = editCollection({ op: "create", title: "Replacements", id: "replacements" })
  assert("id" in group)
  storeTest(["open-review", frozen(p), p.caseRevision], [group.id])
  const run = await start(p).done
  assert.equal(run.verdict, "pass")
  assert.deepEqual(visits, ["/review NoRunCanEcho"])
  for (const file of readdirSync(runPath(run.id)).filter((s) => /\.(md|json|jsonl)$/.test(s))) {
    assert(!readFileSync(join(runPath(run.id), file), "utf8").includes("NoRunCanEcho"), file)
  }
  const set = (address: string) =>
    saveData({ target, name, info, replace: true, link: { url: url + address } })
  set("/review?ref=replacement")
  assert.throws(() => start(p), /changed/)
  assert.throws(() => replay(run.id), /changed/)
  const next = await plan(loadCase("open-review").request)
  assert.equal(next.caseRevision, p.caseRevision)
  assert.notEqual(next.contextRevision, p.contextRevision)
  assert.notEqual(next.revision, p.revision)
  const task = await beginBatch({ id: group.id, allowModels: false })
  await task.done
  assert.equal(active(), undefined)
  assert.deepEqual(visits, ["/review NoRunCanEcho", "/review replacement"])
  assert.equal(
    caseHistory(history()).cases.find((c) => c.name === "open-review")?.latest?.id,
    history()[0]?.id,
  )
  set("/different?ref=new")
  assert.notEqual((await plan(req)).caseRevision, p.caseRevision)
  set("/review?other=new")
  assert.notEqual((await plan(req)).caseRevision, p.caseRevision)
  const entry = { kind: "data", target, name }
  const preview = removeEntry(entry)
  if (preview.removed) assert.fail("expected preview")
  assert.equal(preview.uses, 1)
  removeEntry({ ...entry, revision: preview.revision })
  assert.equal(config().environments[target]?.startLinks, undefined)
  await assert.rejects(plan(req), /unavailable/)
})
test("on a phone the starting link is selectable and can be replaced without reading it back", async (t) => {
  make()
  const ui = await serve(0)
  t.after(() => ui.close())
  const b = await launch()
  t.after(() => b.close())
  const p = await b.newPage({ viewport: { width: 360, height: 800 } })
  p.setDefaultTimeout(5000)
  await p.goto(ui.url + "/#environments/website")
  const button = (name: string) => p.getByRole("button", { name, exact: true })
  await button("Add link").click()
  await p.getByLabel("Name", { exact: true }).fill(title)
  await p.getByLabel("Starting URL").fill("https://test.invalid/review?ref=private-value")
  await p.getByLabel("Use before").fill("2035-09-10")
  await button("Save link").click()
  await button("Edit link").waitFor()
  const open = p.getByLabel("Open first")
  assert.equal(await open.inputValue(), "review-an-order")
  assert(
    !(await p
      .locator("body")
      .innerText()
      .then((s) => s.includes("private-value"))),
  )
  assert(
    await p
      .locator("dialog[open]")
      .last()
      .evaluate((d) => d.scrollWidth <= d.clientWidth + 1),
  )
  await button("Edit link").click()
  assert.equal(await p.getByLabel("Starting URL").inputValue(), "")
  await p.getByLabel("Starting URL").fill("https://test.invalid/review?ref=fresh-value")
  await button("Save changes").click()
  await button("Edit link").waitFor()
  assert.equal(
    resolve(target).profile.startLinks!["review-an-order"]!.url,
    "https://test.invalid/review?ref=fresh-value",
  )
  await p
    .getByRole("dialog", { name: /Test setup/ })
    .getByRole("button", { name: "New test" })
    .click()
  await p.getByRole("dialog", { name: "New test" }).getByText(new RegExp(title)).waitFor()
})
