import "./support.ts"
import { directory, git, linux } from "./work-fixture.ts"
import assert from "node:assert/strict"
import { readFileSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { test } from "node:test"
import axe from "axe-core"
import type { Page } from "playwright-core"
import { launch } from "../src/browser.ts"
import { init } from "../src/local.ts"
import { serve } from "../src/server.ts"
import { inspectProject, installProject, recipes } from "../src/work/projects.ts"
import { recent, work } from "../src/work/store.ts"

function checkout(id: string, profile: unknown) {
  const dir = directory()
  git(dir, "init", "-q")
  writeFileSync(join(dir, "README.md"), "# Release 1\nMobile changes\nDesktop changes\nEditor: Sam\n")
  git(dir, "add", ".")
  git(dir, "commit", "-qm", "Write release notes")
  installProject(inspectProject(dir, { profile, id }).project)
}

async function layout(page: Page) {
  for (const width of [320, 390, 1280]) {
    await page.setViewportSize({ width, height: 844 })
    const overflow = await page.getByRole("dialog").evaluate((el) => el.scrollWidth - el.clientWidth)
    assert.equal(overflow, 0, "Dialog overflow at " + width)
  }
  await page.setViewportSize({ width: 320, height: 785 })
  const violations = await page.evaluate(async () => {
    const { violations } = await (window as any).axe.run(document, {
      runOnly: { type: "tag", values: ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"] },
    })
    return violations.map((v: { id: string; nodes: { html: string }[] }) => [v.id, v.nodes.map((n) => n.html)])
  })
  assert.deepEqual(violations, [])
}

test("on a phone a reviewer can see competing outcomes, assign shared evidence and keep an extra check", {
  ...linux,
  timeout: 45_000,
}, async (t) => {
  init()
  // Preview Factory titles only. All executed checks below inspect our private README.
  checkout("factory", JSON.parse(readFileSync(join(recipes, "factory/project.json"), "utf8")))
  const check = (id: string, title: string, ...command: string[]) => ({ id, title, command, report: "exit" })
  checkout("notes", {
    format: "qa.project/v1",
    name: "Release files",
    defaults: ["readme", "version"],
    checks: [
      check("readme", "The readme exists", "test", "-s", "README.md"),
      check("version", "The version is set", "grep", "-q", "^# Release 1", "README.md"),
      check("author", "The editor is identified", "grep", "-q", "Editor: Sam", "README.md"),
      check("notes", "Release notes include mobile and desktop changes", "sh", "-ec",
        "grep -q '^Mobile changes' README.md && grep -q '^Desktop changes' README.md"),
    ],
  })
  const ui = await serve(0)
  t.after(() => ui.close())
  const browser = await launch()
  t.after(() => browser.close())
  const page = await browser.newPage({ viewport: { width: 320, height: 785 } })
  page.setDefaultTimeout(7500)
  const errors: string[] = []
  page.on("pageerror", (e) => errors.push(e.message))
  const button = (name: string) => page.getByRole("button", { name, exact: true })
  const dialog = page.getByRole("dialog")
  const request = dialog.getByLabel("What should we verify?")
  const checkBox = (name: RegExp) => dialog.getByRole("checkbox", { name })
  const share = button("Assign one check to several criteria")
  await page.goto(ui.url + "/#projects")
  await button("Choose checks for Factory").click()
  await page.evaluate(axe.source)
  await request.fill("- The dates in the downloaded CSV must be earliest first.")
  await dialog.getByText("0 of 1 assigned").waitFor()
  const dates = button("desk/dates")
  await dates.waitFor()
  assert(await dialog.getByText("1 unassigned", { exact: true }).isVisible())
  assert.match(await dates.evaluate((e) => e.parentElement!.innerText), /reversed.*Failed/)
  await layout(page)
  await button("Cancel").click()
  assert.equal(recent("factory").length, 0)

  await button("Choose checks for Release files").click()
  const brief = "# Changes\n- Release notes list mobile changes.\n- Release notes list desktop changes."
  await request.fill(brief)
  await dialog.getByText("0 of 2 assigned").waitFor()
  await dialog.getByText("Planned revision").waitFor()
  assert.equal(await button("notes").count(), 2)
  assert(await checkBox(/^The version/).isChecked())
  await checkBox(/^The editor/).check()
  await share.click()
  const choice = dialog.getByLabel("Shared check or case")
  assert.equal(await choice.inputValue(), "notes")
  assert(await button("Assign to 0 criteria").isDisabled())
  assert(await button("Queue 3 checks").isDisabled())
  await button("Select unassigned").click()
  await checkBox(/^2\. Release notes/).uncheck()
  assert(await button("Assign to 1 criterion").isEnabled())
  await checkBox(/^2\. Release notes/).check()
  await layout(page)
  await button("Assign to 2 criteria").click()
  await dialog.getByText("2 of 2 assigned").waitFor()
  assert(!(await checkBox(/^The version/).isChecked()))
  assert(!(await checkBox(/^The readme/).isChecked()))
  assert(await checkBox(/^The editor/).isChecked())
  assert(await checkBox(/^Release notes/).isDisabled())

  // Adding a second link must leave the first one intact. Duplicate links
  // are unavailable and cancelling an in-progress edit makes no changes.
  await share.click()
  await choice.selectOption("notes")
  assert(await checkBox(/^1\. Release notes/).isDisabled())
  await choice.selectOption("readme")
  await checkBox(/^1\. Release notes/).check()
  await button("Assign to 1 criterion").click()
  assert.equal(await dialog.locator(".project-clause .selected").count(), 3)
  await button("Remove readme from criterion 1").click()
  await share.click()
  await choice.selectOption("version")
  await checkBox(/^2\. Release notes/).check()
  await button("Back to individual checks").click()
  await dialog.getByText("Planned revision").waitFor()
  await page.setViewportSize({ width: 1280, height: 840 })
  await button("Queue 2 checks").click()
  await page.locator(".work-report").getByText(/files verified/).waitFor()
  const item = work(recent("notes")[0]!.id)
  assert.equal(item.verdict, "pass")
  assert.equal(item.plan.order.brief, brief)
  assert.deepEqual(item.plan.checks.map((c) => c.id), ["author", "notes"])
  assert.deepEqual(item.plan.order.criteria?.map((c) => c.checks), [["notes"], ["notes"]])
  assert.deepEqual(errors, [])
})
