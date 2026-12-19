import "./support.ts"
import { test } from "node:test"
import assert from "node:assert/strict"
import { readFileSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { spawnSync } from "node:child_process"
import { caseDir, caseInventory, cases, init, loadCase, root, write } from "../src/local.ts"
import { editCollection, getCollection, storeTest } from "../src/collections.ts"
import { launch } from "../src/browser.ts"
import { frozen, plan } from "../src/plan.ts"
import { serve } from "../src/server.ts"
import { history } from "../src/run.ts"
import { beginBatch } from "../src/batch.ts"
import { caseHistory } from "../src/case-history.ts"

init()
test("a newer or damaged saved test cannot take down the library, run accidentally or be overwritten", async (t) => {
  const id = "recovery"
  editCollection({ op: "create", title: "Recovery" })
  const p = await plan({ target: "control", goal: "Check render", widths: [320], checks: ["render"] })
  const save = (name: string) => storeTest([name, frozen(p), p.revision], [id])
  const ready = save("ready"),
    unused = save("unavailable")
  const protectedFile = join(caseDir, "unavailable.json")
  const changed = JSON.stringify({ ...unused, request: { ...unused.request, futureFlag: "PrivateCanary" } })
  writeFileSync(protectedFile, changed)
  const badName = "x".repeat(48)
  const partial = join(caseDir, badName + ".json")
  writeFileSync(partial, '{"test":"AnotherPrivateCanary"')
  assert.deepEqual(caseInventory().unavailable, ["unavailable", badName])
  assert.throws(() => cases(), /could not check/i)
  assert.throws(() => loadCase("unavailable"), /could not be read/)
  assert.throws(() => save("unavailable"), /could not be read/)
  assert.throws(() => editCollection({ op: "add", id, item: { test: badName } }), /could not be read/)
  await assert.rejects(beginBatch({ id }), /could not be read/)
  assert.equal(history().length, 0)
  const status = () => caseHistory(history()).status(getCollection(id))
  assert.deepEqual(status().summary, { passed: 0, attention: 0, untested: 1, unavailable: 1 })
  assert.equal(status().tests[1]?.unavailable, true)
  const cli = (...args: string[]) => {
    const child = spawnSync(process.execPath, ["src/cli.ts", ...args, "--json"], {
      cwd: root,
      timeout: 14000,
      encoding: "utf8",
    })
    assert.equal(child.status, 2, child.stderr)
    assert(!/Canary/i.test(child.stderr + child.stdout))
    return JSON.parse(child.stdout)
  }
  assert.deepEqual(cli("doctor").unavailableCases, ["unavailable", badName])
  assert.deepEqual(
    cli("list", "cases").map((c: { name: string }) => c.name),
    ["ready"],
  )
  assert.equal(cli("collection", "run", id, "--recheck").items.length, 0)
  const ui = await serve(0)
  t.after(() => ui.close())
  const b = await launch()
  t.after(() => b.close())
  const page = await b.newPage({ viewport: { width: 320, height: 820 } })
  page.setDefaultTimeout(7500)
  const errors: string[] = []
  page.on("pageerror", (e) => errors.push(e.message))
  await page.goto(ui.url + "/#saved")
  await page.getByText("2 saved tests are unavailable").waitFor()
  await page.getByText(ready.name, { exact: true }).first().waitFor()
  assert(!/Canary/.test(await page.locator("body").innerText()))
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth), 0)
  await page.goto(ui.url + "/#collections/" + id)
  await page.getByText("One saved test is unavailable").waitFor()
  await page.getByRole("button", { name: "Run saved tests" }).click()
  const modal = page.getByRole("dialog")
  await modal.waitFor()
  assert.equal(await modal.getByRole("checkbox").count(), 1)
  await modal.getByRole("button", { name: "Start 1 test" }).click()
  await page.getByText("1 passed · 1 unavailable").waitFor()
  assert.equal(history().length, 1)
  assert.equal(readFileSync(protectedFile, "utf8"), changed)
  write(protectedFile, unused)
  await page.reload()
  await page.getByText("1 passed · 1 untested", { exact: true }).waitFor()
  assert.deepEqual(status().summary, { passed: 1, attention: 0, untested: 1 })
  assert.deepEqual(errors, [])
})
