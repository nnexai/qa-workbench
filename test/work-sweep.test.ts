import "./support.ts"
import { git, linux } from "./work-fixture.ts"
import { register } from "./verify-fixture.ts"
import assert from "node:assert/strict"
import { writeFileSync } from "node:fs"
import { join } from "node:path"
import { test } from "node:test"
import axe from "axe-core"
import { launch } from "../src/browser.ts"
import { serve } from "../src/server.ts"
import { submit, wait } from "../src/work/dispatch.ts"
import { installProject, project } from "../src/work/projects.ts"
import { recent, work } from "../src/work/store.ts"
import { sweep } from "../src/work/sweep.ts"

const opts = { ...linux, timeout: 60000 }

async function setup(id: string) {
  const repo = register(id)
  const p = project(id)
  p.profile.defaults = ["file"]
  p.profile.changes = {
    tests: ["probe.mjs", "*.test.mjs"],
    suites: [{ check: "persist", tests: ["probe.mjs"], when: ["input"] }],
  }
  installProject(p, true)
  const initial = await submit({ project: id }, undefined, true)
  return { ...repo, initial }
}

test("the updates preview explains the range on a phone and refuses a moved commit", opts, async (t) => {
  const id = "mobile"
  const { dir, initial, commit } = await setup(id)
  commit("yes ")
  const server = await serve(0)
  t.after(() => server.close())
  const browser = await launch()
  t.after(() => browser.close())
  const page = await browser.newPage({ viewport: { width: 320, height: 785 } })
  page.setDefaultTimeout(10000)
  const errors: string[] = []
  page.on("pageerror", (e) => errors.push(e.message))
  const button = (name: string) => page.getByRole("button", { name, exact: true })
  const preview = page.getByRole("dialog", { name: "Review updates" })
  await page.goto(server.url + "/#projects")
  await button("Review updates").click()
  await preview.getByText("Added persist for input.").waitFor()
  assert.equal(
    await preview.getByRole("link", { name: /Verified/ }).getAttribute("href"),
    "#projects/" + initial.id,
  )
  assert.equal(recent(id).length, 1)
  for (const width of [1280, 390, 320]) {
    await page.setViewportSize({ width, height: 785 })
    assert.equal(await preview.evaluate((el) => el.scrollWidth - el.clientWidth), 0)
  }
  await page.evaluate(axe.source)
  const violations = await preview.evaluate(async (dialog) => {
    const result = await (window as any).axe.run(dialog, {
      runOnly: { type: "tag", values: ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"] },
    })
    return result.violations.map((v: { id: string }) => v.id)
  })
  assert.deepEqual(violations, [])
  writeFileSync(join(dir, "outside.test.mjs"), "// not included")
  git(dir, "add", ".")
  git(dir, "commit", "-qm", "add external test")
  await button("Queue 1 update").click()
  await preview.getByRole("alert").waitFor()
  assert.equal(recent(id).length, 1)
  await button("Refresh preview").click()
  await preview.getByText(/outside\.test\.mjs/).waitFor()
  await button("Queue 1 update").click()
  await page.getByText("Queued 1 update.").waitFor()
  const measured = await wait(recent(id)[0]!.id)
  assert.equal(measured.verdict, "review")
  await button("Review updates").click()
  await preview.getByText("No new runs to queue.").waitFor()
  assert.equal(
    await preview.getByRole("link", { name: /mobile/ }).getAttribute("href"),
    "#projects/" + measured.id,
  )
  assert.equal(recent(id).length, 2)
  assert.deepEqual(errors, [])
})

test(
  "updates keep requests independent, including budgets, comparison and uncovered criteria",
  opts,
  async () => {
    const id = "orders"
    const { base, commit } = await setup(id)
    const from = commit("no")
    const tickets = []
    for (const budget of [61, 62]) {
      const ticket = await submit(
        {
          project: id,
          title: "Verify " + budget,
          checks: ["persist"],
          confirm: false,
          budget,
          against: base,
          since: base,
          criteria: [{ text: "Save order " + budget, checks: ["persist"] }],
        },
        undefined,
        true,
      )
      assert.equal(ticket.verdict, "fail")
      tickets.push(ticket)
    }
    const target = commit("yes")
    const selection = { mode: "updates", projects: [id] }
    const first = await sweep({ ...selection, plan: true }, false)
    const gap = await submit(
      { project: id, criteria: [{ text: "Check the invoice manually" }] },
      undefined,
      true,
    )
    await assert.rejects(sweep({ ...selection, expect: first.stamp }, false), /sweep changed/)
    const preview = await sweep({ ...selection, plan: true }, false)
    assert.equal(preview.plans.length, 3)
    assert.deepEqual(preview.plans.find((p) => p.anchor)?.checks, ["persist", "file"])
    assert.equal(preview.blocked[0]?.previous, gap.id)
    const result = await sweep({ ...selection, expect: preview.stamp }, false)
    assert.equal(result.items.length, 3)
    assert.equal(result.status?.[0]?.verdict, "pass")
    assert.deepEqual(
      result.remaining?.map((t) => t.id),
      [gap.id],
    )
    for (const ticket of tickets) {
      const plan = preview.plans.find((p) => p.previous === ticket.id)!
      assert.equal(plan.commit, target)
      assert.equal(plan.from, from)
      assert.equal(plan.against, base)
      assert.equal(plan.changes?.base, base)
      assert.equal(plan.budget, ticket.plan.order.budget)
      const next = work(result.items.find((i) => i.previous === ticket.id)!.id)
      assert.equal(next.request, ticket.request)
      assert.equal(next.verdict, "pass")
      assert.deepEqual(next.plan.order.criteria, ticket.plan.order.criteria)
    }
    const again = await sweep(selection, false)
    assert.equal(again.items.length, 0)
    assert.deepEqual(
      again.remaining?.map((t) => t.id),
      [gap.id],
    )
  },
)

test(
  "automatic updates reserve time for wide selections without extending a ticket's own limit",
  opts,
  async () => {
    const id = "long-range"
    const { commit } = register(id, "no")
    const p = project(id)
    const [persist, file] = p.profile.checks
    persist!.timeout = 1400
    file!.timeout = 35
    p.profile.defaults = ["file"]
    p.profile.changes = {
      tests: ["probe.mjs"],
      suites: [{ check: "persist", tests: ["probe.mjs"], when: ["input"] }],
    }
    installProject(p, true)
    const first = await submit({ project: id }, undefined, true)
    assert.equal(first.plan.order.budget, 1800)
    const ticket = await submit(
      { project: id, criteria: [{ text: "Save", checks: ["persist"] }], budget: 60 },
      undefined,
      true,
    )
    assert.equal(ticket.verdict, "fail")
    commit("yes")
    const ask = { mode: "updates", projects: [id] }
    const preview = await sweep({ ...ask, plan: true }, false)
    assert.deepEqual(
      preview.plans.map((p) => [p.previous, p.budget]),
      [
        [undefined, 2835],
        [ticket.id, 60],
      ],
    )
    const measured = await sweep({ ...ask, expect: preview.stamp }, false)
    assert.equal(measured.items.length, 2)
    for (const [i, w] of measured.items.entries()) {
      const actual = work(w.id).plan
      assert.equal(w.verdict, "pass")
      assert.equal(actual.order.budget, preview.plans[i]!.budget)
      assert.equal(actual.stamp, preview.plans[i]!.stamp)
    }
    assert.equal((await sweep({ ...ask, plan: true }, false)).plans.length, 0)
  },
)

test("a wide automatic selection stays within the maximum project budget", opts, async () => {
  const id = "wide"
  register(id)
  const p = project(id)
  const check = p.profile.checks[1]!
  p.profile.checks = Array.from({ length: 10 }, (_, i) => ({ ...check, id: "wide-" + i, timeout: 1800 }))
  p.profile.defaults = p.profile.checks.map((c) => c.id)
  installProject(p, true)
  const plan = await sweep({ mode: "updates", projects: [id], plan: true }, false)
  assert.equal(plan.plans[0]?.budget, 14400)
  assert.equal(recent(id).length, 0)
})
