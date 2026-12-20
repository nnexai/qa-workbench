import { randomUUID } from "node:crypto"
import { join } from "node:path"
import { chromium, type Browser, type BrowserContext } from "playwright-core"
import { z } from "zod"
import { accountStorage } from "./accounts.ts"
import { accountState } from "./account-session.ts"
import { chrome, launch, openPage } from "./browser.ts"
import { setupKey } from "./data-selection.ts"
import { authDir, config, configPath, saveConfig, withLocalEdit, write } from "./local.ts"
import { accountDetails, InputError, key } from "./model.ts"
import { resolve } from "./plan.ts"

const begin = z.strictObject({
  target: key,
  title: accountDetails.shape.title,
  refresh: key.optional(),
})
const finish = z.strictObject({ id: z.uuidv4(), text: accountDetails.shape.text.optional() })
const timeout = 5 * 60_000
type Pending = {
  id: string
  target: string
  name: string
  title: string
  url: string
  refresh: boolean
  browser?: Browser
  verifier?: Browser
  context?: BrowserContext
  checking?: boolean
  timer: ReturnType<typeof setTimeout>
}

function interactive() {
  return chromium.launch({ executablePath: chrome(), headless: false, chromiumSandbox: true, timeout: 15000 })
}

// The UI can request, verify or discard one isolated window. It cannot
// inspect the page, enter a password or retrieve any browser state.
export class SignIn {
  private pending?: Pending
  private openBrowser: () => Promise<Browser>
  constructor(openBrowser = interactive) {
    this.openBrowser = openBrowser
  }
  get status() {
    if (!this.pending) return
    const { id, target, name, title, refresh, checking } = this.pending
    return { id, target, name, title, refresh, checking: !!checking }
  }
  async open(raw: unknown) {
    if (this.pending) throw new InputError("A sign-in window is already open. Finish it or close it first.")
    const { target, title, refresh } = begin.parse(raw)
    const name = key.parse(refresh || setupKey(title, "account"))
    const { profile } = accountStorage(target, name, !!refresh)
    if (refresh && !profile.accounts[refresh]) throw new InputError("Choose an existing account to refresh.")
    const id = randomUUID()
    const session: Pending = {
      id,
      target,
      name,
      title,
      url: profile.url,
      refresh: !!refresh,
      timer: setTimeout(() => void this.cancel(id), timeout),
    }
    this.pending = session
    try {
      const browser = (session.browser = await this.openBrowser())
      if (this.pending !== session) {
        await browser.close()
        throw new InputError("The sign-in window was closed.")
      }
      browser.on("disconnected", () => void this.cancel(id))
      const context = (session.context = await browser.newContext({
        acceptDownloads: false,
        locale: profile.locale,
        timezoneId: profile.timezone,
      }))
      const page = await context.newPage()
      context.on("page", (child) => child.once("close", () => this.closedWindow(session)))
      page.once("close", () => this.closedWindow(session))
      await page.goto(profile.url, { waitUntil: "domcontentloaded", timeout: 20000 })
      if (session !== this.pending) throw new InputError("The sign-in window was closed.")
      return { id, name }
    } catch (e) {
      await this.cancel(id)
      if (e instanceof InputError) throw e
      throw new InputError(
        "Could not open the sign-in window. Check Chrome and the site on the computer running Workbench.",
      )
    }
  }
  private closedWindow(session: Pending) {
    if (!session.context?.pages().length) void this.cancel(session.id)
  }
  async cancel(id: string) {
    const current = this.pending
    if (!current || current.id !== id) return
    this.pending = undefined
    clearTimeout(current.timer)
    await Promise.all([current.browser, current.verifier].map((b) => b?.close().catch(() => {})))
  }
  async close() {
    if (this.pending) await this.cancel(this.pending.id)
  }
  async save(raw: unknown) {
    const { id, text } = finish.parse(raw)
    const current = this.pending
    if (!current || current.id !== id || !current.context)
      throw new InputError("The sign-in window closed or expired. Open it again.")
    if (current.checking) throw new InputError("Sign-in verification is already in progress.")
    current.checking = true
    const { target, name, url, refresh, title, context } = current
    try {
      const site = new URL(url)
      if (!context.pages().some((p) => new URL(p.url()).origin === site.origin))
        throw new InputError("Finish signing in and return to the test site in the new window.")
      const state = await accountState(context, site)
      const res = resolve(target)
      if (res.profile.url !== url) throw new InputError("The environment changed. Start sign-in again.")
      const { locale, timezone, widths } = res.profile
      const browser = (current.verifier = await launch())
      if (this.pending !== current) throw new InputError("The sign-in window closed.")
      const check = res.env.checks.find((c) => c.id === "render")!
      // Use the same entry address, permissions and fresh browser as a test.
      const saved = await openPage(browser, { locale, timezone, verifying: state }, res, check, widths[0]!)
      const logout =
        /^(?:sign out|log out|logout|déconnexion|se déconnecter|abmelden|ausloggen|cerrar sesión|esci|disconnetti)$/i
      const marker = saved.page
        .getByText(text || logout, { exact: true })
        .filter({ visible: true })
        .first()
      await marker.waitFor({ state: "visible", timeout: 3500 }).catch(() => {})
      if (!(await marker.isVisible()))
        throw new InputError(
          text
            ? "That text did not appear when reopening the saved session. Choose text on the site's starting page."
            : "No sign-out link was visible after reopening the site. Enter text that appears only when signed in.",
        )
      const proof = text || (await marker.innerText()).trim()
      if (!text && !logout.test(proof)) throw new InputError("Enter text visible only when signed in.")
      const guest = await openPage(browser, { locale, timezone }, res, check, widths[0]!)
      if (guest.traffic.response && guest.traffic.response >= 400)
        throw new InputError("The guest page did not load. The sign-in could not be verified.")
      const guestMarker = guest.page.getByText(proof, { exact: true }).filter({ visible: true }).first()
      const guestSeesIt = await guestMarker.waitFor({ state: "visible", timeout: 1200 }).then(
        () => true,
        (error) => {
          if (error?.name === "TimeoutError") return false
          throw error
        },
      )
      if (guestSeesIt)
        throw new InputError("Guests can see that text too. Choose something visible only after sign-in.")
      if (this.pending !== current) throw new InputError("The sign-in window closed.")
      withLocalEdit(configPath, "accounts", () => {
        const { file } = accountStorage(target, name, refresh)
        const cfg = config()
        const profile = cfg.environments[target]
        if (!profile || profile.url !== url || (refresh && !profile.accounts[name]))
          throw new InputError("The environment changed. Start sign-in again.")
        const details = accountDetails.parse({ title, text: proof })
        profile.accountInfo ??= {}
        profile.accountInfo[name] = details
        profile.accounts[name] = file
        write(join(authDir, file), state)
        saveConfig(cfg)
      })
      await this.cancel(id)
      return { name, title }
    } catch (e) {
      if (e instanceof InputError) throw e
      throw new InputError(
        "The site could not be reopened with that sign-in. Please check the window and try again.",
      )
    } finally {
      await current.verifier?.close().catch(() => {})
      current.verifier = undefined
      current.checking = false
    }
  }
}
