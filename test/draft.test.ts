import "./support.ts"
import { test } from "node:test"
import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { createServer } from "node:http"
import { once } from "node:events"
import { launch } from "../src/browser.ts"
import { editCollection } from "../src/collections.ts"
import { acceptanceItems } from "../src/criteria.ts"
import { findingDraft } from "../src/draft.ts"
import { getRun, root, init } from "../src/local.ts"
import { groundedPlanSchema, requestSchema, type Run, type Row } from "../src/model.ts"
import { plan } from "../src/plan.ts"
import { start, history } from "../src/run.ts"
import { serve } from "../src/server.ts"
init()

test("turn an incidental expectation into a separate required check without inheriting access or instructions", async () => {
  const p = await plan({
    target: "sample",
    goal: "Signing in\n\nAcceptance criteria\n- The account page opens.\n\nUse a new session.",
    checks: ["render"],
  })
  const run = {
    plan: { ...p, scripts: false, account: "member", fixture: "old", inputKeys: ["person"] },
    ended: "done",
    verdict: "review",
  } as Run
  const row: Row = {
    quality: true,
    id: "dismiss",
    check: "agent",
    status: "review",
    width: 390,
    time: 123,
    title: "An unexpected label",
    actual: "page content",
    advice: "extra instructions",
    expected: "The dismiss button has a name.",
  }
  const request = findingDraft(run, row)!
  assert.deepEqual(requestSchema.parse(request), {
    target: "sample",
    scripts: false,
    screenshots: p.screenshots,
    widths: [390],
    goal: p.goal + "\n\nAdditional acceptance criterion\n- " + row.expected,
  })
  assert.deepEqual(acceptanceItems(request.goal), ["The account page opens.", row.expected])
  const schema = groundedPlanSchema(request.goal)
  const first = {
    id: "open",
    title: "Open",
    expected: "The account page opens.",
    requirement: "The account page opens.",
  }
  const result = { strategy: "Look", steps: ["Check"], checkpoints: [first] }
  assert(!schema.safeParse(result).success)
  assert(
    schema.safeParse({
      ...result,
      checkpoints: [first, { id: "name", title: "Name", expected: row.expected, requirement: row.expected }],
    }).success,
  )
  assert.equal(findingDraft({ ...run, plan: { ...run.plan, goal: request.goal } }, row), undefined)
  assert.equal(findingDraft({ ...run, plan: { ...run.plan, effect: "commit" } }, row), undefined)
  assert.equal(findingDraft({ ...run, ended: undefined }, row), undefined)
  assert.equal(findingDraft(run, { ...row, quality: undefined }), undefined)
  assert.equal(findingDraft(run, { ...row, status: "pass" }), undefined)
  assert.equal(findingDraft({ ...run, plan: { ...run.plan, goal: "x".repeat(12000) } }, row), undefined)
  const single = findingDraft(run, {
    ...row,
    expected: "When selected, the name stays visible.\n- Another line.",
  })!
  assert.equal(acceptanceItems(single.goal).length, 2)
})

test("a failed smoke check opens the same editable draft in the UI and CLI with no test or model calls", async (t) => {
  const host = createServer((_req, res) =>
    res
      .writeHead(200, { "content-type": "text/html" })
      .end(
        '<!doctype html><html lang="en"><title>Home</title><main style="width:860px"><h1>Home</h1></main></html>',
      ),
  ).listen(0, "127.0.0.1")
  await once(host, "listening")
  t.after(() => {
    host.close()
  })
  const addr = host.address()
  assert(addr && typeof addr !== "string")
  const target = "http://127.0.0.1:" + addr.port
  const group = editCollection({ op: "create", title: "Responsive layout" })!
  assert("id" in group)
  const p = await plan({ target, goal: "Page smoke test", widths: [320], screenshots: false })
  const run = await start(p, { collections: [group.id] }).done
  const layout = run.rows.find((r) => r.id === "layout")!
  assert(["review", "fail"].includes(layout.status))
  const draft = (ref: string) =>
    spawnSync(process.execPath, ["src/cli.ts", "draft", "latest", "--finding", ref, "--json"], {
      cwd: root,
      encoding: "utf8",
      timeout: 10000,
    })
  const result = draft("smoke/layout@320")
  assert.equal(result.status, 0, result.stdout.slice(0, 200))
  const value = JSON.parse(result.stdout)
  assert.deepEqual(value, findingDraft(run, layout))
  assert(value)
  assert.equal(value.screenshots, false)
  assert.equal(draft("smoke/layout@390").status, 2)
  const ui = await serve(0)
  t.after(() => ui.close())
  const b = await launch()
  t.after(() => b.close())
  const page = await b.newPage({ viewport: { width: 320, height: 780 } })
  page.setDefaultTimeout(7500)
  const posts: string[] = []
  page.on("request", (r) => {
    if (r.method() === "POST") posts.push(r.url())
  })
  await page.goto(ui.url + "/#runs/" + run.id + "/smoke%2Flayout%40320")
  const row = page.locator("article.finding").filter({ hasText: layout.title })
  await row.getByRole("button", { name: "Add to requirement" }).click()
  const form = page.getByRole("dialog", { name: "Add to requirement" })
  assert.match(await form.innerText(), /Responsive layout/)
  assert.equal(await form.getByLabel("URL or environment").inputValue(), target)
  const input = form.getByLabel("What should we test?")
  assert.equal(await input.inputValue(), value.goal)
  await page.waitForFunction(() => document.activeElement?.id === "requirement")
  assert.equal(
    await input.evaluate((e: HTMLTextAreaElement) => e.value.slice(e.selectionStart, e.selectionEnd)),
    layout.expected,
  )
  await page.waitForFunction(() => {
    const box = document.querySelector<HTMLTextAreaElement>("#requirement")!
    return (
      box.scrollHeight - box.clientHeight - box.scrollTop < 2 &&
      box.getBoundingClientRect().bottom <
        document.querySelector("dialog .footer")!.getBoundingClientRect().top
    )
  })
  await input.fill(value.goal + " Check small screens.")
  await form.getByRole("button", { name: "JSON", exact: true }).click()
  const req = JSON.parse(await form.getByLabel("Structured request").inputValue())
  assert.equal(req.goal, value.goal + " Check small screens.")
  assert.equal(req.screenshots, false)
  assert.deepEqual(req.widths, [320])
  assert.deepEqual(posts, [])
  assert.equal(history().length, 1)
  assert.equal(getRun(run.id).plan.goal, "Page smoke test")
})
