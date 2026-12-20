import "./support.ts"
import { test } from "node:test"
import assert from "node:assert/strict"
import { createServer } from "node:http"
import { once } from "node:events"
import { join } from "node:path"
import { writeFileSync, readdirSync } from "node:fs"
import { configSchema } from "../src/model.ts"
import { plan, resolve } from "../src/plan.ts"
import { authDir, init, saveConfig } from "../src/local.ts"
import { launch } from "../src/browser.ts"
import { testSession } from "../src/account-session.ts"
import { start } from "../src/run.ts"
import { accountStorage } from "../src/accounts.ts"
import { removeEntry } from "../src/setup.ts"

init()
test("only a selected account can run a local sign-in and only the site session reaches the test", async (t) => {
  let signIns = 0
  const site = createServer((req, res) => {
    res.setHeader("Content-Type", "text/html")
    if (req.url === "/signin") {
      signIns++
      res.setHeader("Set-Cookie", "access=test-session-only; Path=/; HttpOnly")
      res.end("<div id='inside'>Signed in</div>")
    } else
      res.end(
        req.headers.cookie?.includes("access=test-session-only")
          ? "<div id='inside'>Signed in</div>"
          : "<div id='outside'>Sign in</div>",
      )
  })
  site.listen(0, "127.0.0.1")
  await once(site, "listening")
  t.after(() => {
    site.closeAllConnections()
    site.close()
  })
  const address = site.address()
  assert(address && typeof address !== "string")
  const url = "http://127.0.0.1:" + address.port
  const profile = {
    url,
    accountReady: "#inside",
    accounts: { reader: "login.mjs" },
    screenshots: true,
    widths: [768],
  }
  const config = configSchema.parse({ environments: { preview: profile } })
  saveConfig(config)
  const module = join(authDir, "login.mjs")
  const create = (source: string, origin = url) =>
    writeFileSync(
      module,
      "export const origin = " +
        JSON.stringify(origin) +
        "\nexport default async ({page,url})=>{" +
        source +
        "}",
    )
  const good =
    'await page.context().addCookies([{url:"https://identity.invalid", name:"skip", value:"unrelated"}]);await page.goto(new URL("/signin",url).href)'
  create(good)
  const browser = await launch()
  t.after(() => browser.close())
  assert.deepEqual(resolve("preview").env.automaticAccounts, ["reader"])
  assert(!JSON.stringify(resolve("preview").env).includes("login.mjs"))
  assert.throws(() => accountStorage("preview", "reader", true), /managed by a local script/)
  const guest = await plan({
    target: "preview",
    goal: "Guest",
    assertions: [{ title: "Signed out", selector: "#outside" }],
  })
  assert.equal((await start(guest).done).verdict, "pass")
  assert.equal(signIns, 0)
  const state = await testSession(browser, config.environments.preview!, "reader")
  assert.equal(typeof state, "object")
  assert(!JSON.stringify(state).includes("unrelated"))
  const request = {
    target: "preview",
    goal: "Reader",
    account: "reader",
    assertions: [{ title: "Signed in", selector: "#inside" }],
  }
  const p = await plan(request)
  assert.equal(p.screenshots, false)
  const run = await start(p).done
  assert.equal(run.verdict, "pass")
  assert.equal(signIns, 2)
  assert(!JSON.stringify(run).includes("test-session-only"))
  assert.deepEqual(readdirSync(authDir), ["login.mjs"])
  create(good, "https://different.invalid")
  assert.throws(() => start(p), /changed/)
  await assert.rejects(
    testSession(browser, config.environments.preview!, "reader"),
    /Automatic sign-in failed/,
  )
  assert.equal(signIns, 2)
  create('throw new Error("never-persist-this-secret")')
  const failure = await start(await plan(request)).done
  assert.notEqual(failure.verdict, "pass")
  assert.equal(failure.rows[0]?.blockedBy, "setup")
  assert.equal(failure.coverage.reached, 0)
  assert(!JSON.stringify(failure).includes("never-persist-this-secret"))
  assert.match(JSON.stringify(failure), /Automatic sign-in failed/)
  const removal = { target: "preview", kind: "account", name: "reader" }
  const impact = removeEntry(removal)
  assert.equal(impact.removeFile, false)
  if (impact.removed) assert.fail("expected preview")
  removeEntry({ ...removal, revision: impact.revision })
  assert.deepEqual(readdirSync(authDir), ["login.mjs"])
  await assert.rejects(plan(request), /no saved sign-in/)
})
