import "./support.ts"
import { test } from "node:test"
import assert from "node:assert/strict"
import { createServer } from "node:http"
import { once } from "node:events"
import { join } from "node:path"
import { readFileSync, readdirSync, writeFileSync } from "node:fs"
import { authDir, init, config, configPath, saveConfig } from "../src/local.ts"
import { configSchema, InputError, explain } from "../src/model.ts"
import { loginStore, trustedSite } from "../src/login-store.ts"
import { saveLogin } from "../src/credential-setup.ts"
import { removeEntry } from "../src/setup.ts"
import { plan, resolve } from "../src/plan.ts"
import { testSession } from "../src/account-session.ts"
import { launch, openPage } from "../src/browser.ts"
import { start } from "../src/run.ts"
import { serve } from "../src/server.ts"

init()

test("automatic test logins are opt-in, bound to verified helpers and never exported", async (t) => {
  const store = new Map<string, string>()
  let locked = false
  t.mock.method(loginStore, "read", (id: string) => store.get(id) ?? null)
  t.mock.method(loginStore, "write", (id: string, value: string) => {
    store.set(id, value)
  })
  t.mock.method(loginStore, "forget", (id: string) => {
    if (locked) throw new InputError("The keyring is locked.")
    return store.delete(id)
  })
  let signIns = 0
  let guestHasMarker = false
  const site = createServer((req, res) => {
    res.setHeader("Content-Type", "text/html")
    if (req.url === "/signin") {
      signIns++
      res.setHeader("Set-Cookie", "access=test-session-only; Path=/; HttpOnly")
      res.end("<div id='inside'>Signed in</div>")
    } else
      res.end(
        req.headers.cookie?.includes("access=test-session-only") || guestHasMarker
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
  const profile = { url, accountReady: "#inside", widths: [768], accounts: { manual: "manual.json" } }
  const login = {
    target: "preview",
    name: "test",
    title: "Test reader",
    username: "test-reader@example.invalid",
    password: "value-only-in-keychain",
  }
  const checkClean = (value: unknown) => {
    const text = JSON.stringify(value)
    for (const secret of [login.username, login.password, "new-private-password", "test-session-only"])
      assert(!text.includes(secret))
  }
  saveConfig(configSchema.parse({ environments: { preview: profile } }))
  const guest = { target: "preview", goal: "Guest", checks: ["render"] }
  const before = await plan(guest)
  assert(!resolve("preview").env.canSaveLogin)
  await assert.rejects(saveLogin(login), /local sign-in helper/)
  assert(!trustedSite("http://127.0.0.1.example.org"))
  assert(!trustedSite("http://shop.example.org/"))
  assert(trustedSite("https://example.org"))
  const file = join(authDir, "login.mjs")
  const code = [
    "export const origin = " + JSON.stringify(url),
    "export default async ({page,url,credentials})=>{",
    "  if(credentials.username !== " + JSON.stringify(login.username) + " ||",
    "    !['value-only-in-keychain','new-private-password'].includes(credentials.password))",
    "    throw new Error(JSON.stringify(credentials))",
    "  await page.goto(new URL('/signin',url).href)",
    "}",
  ].join("\n")
  writeFileSync(file, code)
  saveConfig(configSchema.parse({ environments: { preview: { ...profile, signInHelper: "login.mjs" } } }))
  assert(resolve("preview").env.canSaveLogin)
  await assert.rejects(saveLogin({ ...login, name: "manual", replace: true }), /existing automatic/)
  await assert.rejects(saveLogin({ ...login, [login.password]: "typo" }), (error) => {
    checkClean(explain(error))
    return true
  })
  const password = "new-private-password"
  await assert.rejects(saveLogin({ ...login, password: "rejected" }), /Nothing was saved/)
  assert.equal(store.size, 0)
  assert.equal(signIns, 0)
  guestHasMarker = true
  await assert.rejects(saveLogin(login), /Nothing was saved/)
  guestHasMarker = false
  assert.equal(store.size, 0)
  assert.deepEqual(await saveLogin(login), { name: "test", title: "Test reader" })
  assert.equal(store.size, 1)
  await assert.rejects(saveLogin(login), /name is in use/)
  const env = resolve("preview").env
  assert.deepEqual(env.loginAccounts, ["test"])
  assert(!JSON.stringify(env).includes("login.mjs"))
  assert(!JSON.stringify(env).includes([...store.keys()][0]!))
  assert.equal((await plan(guest)).revision, before.revision)
  const request = { ...guest, goal: "Check signed-in reader", account: "test" }
  const p = await plan(request)
  const browser = await launch()
  t.after(() => browser.close())
  // Keep the mock store in this process. Each visit still launches an
  // independent sign-in context and the same page setup used by the worker.
  for (let i = 0; i < 2; i++) {
    const visit = await openPage(browser, p, resolve("preview"), p.checks[0]!, 768)
    assert(await visit.page.locator("#inside").isVisible())
    checkClean(visit.traffic)
    await visit.context.close()
  }
  assert.equal(signIns, 4)
  checkClean([readFileSync(configPath, "utf8"), env, p])
  assert.deepEqual(readdirSync(authDir), ["login.mjs"])
  const owner = config().environments.preview!
  await assert.rejects(testSession(browser, { ...owner, url: url + "/changed" }, "test"), /helper changed/)
  writeFileSync(file, code + "\n// Revision")
  await assert.rejects(testSession(browser, owner, "test"), /helper changed/)
  assert.equal(signIns, 4)
  const id = owner.accountInfo!.test!.credential!
  const replace = { ...login, password, replace: true }
  await saveLogin(replace)
  assert(!store.has(id))
  assert.equal(store.size, 1)
  assert.throws(() => start(p), /changed/)
  const current = config()
  assert.equal((await plan(guest)).revision, before.revision)
  checkClean(current)
  const removal = { target: "preview", kind: "account", name: "test" }
  const impact = removeEntry(removal)
  assert.equal(impact.removeCredential, true)
  if (impact.removed) assert.fail("expected preview")
  locked = true
  assert.throws(() => removeEntry({ ...removal, revision: impact.revision }), /Unlock the credential store/)
  assert.deepEqual(config(), current)
  assert.equal(store.size, 1)
  locked = false
  const refreshed = removeEntry(removal)
  if (refreshed.removed) assert.fail("expected preview")
  assert(removeEntry({ ...removal, revision: refreshed.revision }).removed)
  assert.equal(store.size, 0)
  assert.deepEqual(readdirSync(authDir), ["login.mjs"])
  await assert.rejects(plan(request), /no saved sign-in/)

  const ui = await serve(0)
  t.after(() => ui.close())
  const page = await browser.newPage({ viewport: { width: 320, height: 760 } })
  page.setDefaultTimeout(12000)
  const modal = page.getByRole("dialog").last()
  const button = (name: string) => modal.getByRole("button", { name, exact: true })
  await page.goto(ui.url + "/#environments/preview")
  await button("Add account").click()
  const method = modal.getByLabel("Sign-in method")
  await method.selectOption("manual")
  await button("Open sign-in window").waitFor()
  await method.selectOption("fresh")
  await modal.getByLabel("Account name").fill("Test")
  assert.equal(await modal.evaluate((d) => d.scrollWidth - d.clientWidth), 0)
  const submit = async (value: string) => {
    await modal.getByLabel("Username or email").fill(login.username)
    await modal.getByLabel("Password").fill(value)
    const pending = page.waitForResponse((response) => response.url().endsWith("/api/sign-in/credentials"))
    await button("Verify and save").click()
    const response = await pending
    checkClean(await response.json())
    return response.status()
  }
  assert.equal(await submit("rejected"), 400)
  assert.equal(await modal.getByLabel("Password").inputValue(), "")
  assert.equal(store.size, 0)
  assert.equal(await submit(login.password), 200)
  await button("Manage sign-in for Test").click()
  await button("Replace credentials").click()
  assert.equal(await modal.getByLabel("Username or email").inputValue(), "")
  assert.equal(await modal.getByLabel("Password").inputValue(), "")
  assert.equal(await submit(password), 200)
  assert.equal(store.size, 1)
  checkClean(await page.evaluate(() => [document.body.innerText, localStorage, sessionStorage]))
  await button("Manage sign-in for Test").click()
  await button("Forget sign-in").click()
  await modal.getByText(/delete the stored username/).waitFor()
  await button("Forget sign-in").click()
  await modal.getByText(/Sign-in forgotten/).waitFor()
  assert.equal(store.size, 0)
  assert.equal(await button("Manage sign-in for Test").count(), 0)
})
