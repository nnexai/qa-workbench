import { randomUUID } from "node:crypto"
import { z } from "zod"
import { signInVersion, testSession } from "./account-session.ts"
import { launch, openPage } from "./browser.ts"
import { setupKey } from "./data-selection.ts"
import { config, configPath, saveConfig, withLocalEdit } from "./local.ts"
import { inUse, loginFields, loginStore, trustedSite } from "./login-store.ts"
import { accountDetails, InputError, key } from "./model.ts"
import { resolve } from "./plan.ts"

const input = loginFields.extend({
  target: key,
  name: key.optional(),
  title: accountDetails.shape.title,
  replace: z.boolean().optional(),
})

// Before retaining a login, check both sides of the actual handoff. A
// successful script alone does not prove a new browser can use its state.
export async function saveLogin(raw: unknown) {
  const parsed = input.safeParse(raw)
  if (!parsed.success) throw new InputError("Provide a test account name, username and password.")
  const { target, title, username, password, replace } = parsed.data
  if (title.includes(password) || (username.includes("@") && title.includes(username)))
    throw new InputError(
      "Use a separate display name for the test account. Leave login details out of its name.",
    )
  const name = key.parse(parsed.data.name ?? setupKey(title, "account"))
  const res = resolve(target)
  const { profile } = res
  const { signInHelper: helper, url, accountReady, locale, timezone, widths } = profile
  if (res.env.builtin || !url || !trustedSite(url) || !helper || !accountReady)
    throw new InputError(
      "Choose a saved HTTPS or loopback site with a local sign-in helper and signed-in marker.",
    )
  const previous = profile.accounts[name]
  if (replace ? !previous?.endsWith(".mjs") : !!previous)
    throw new InputError(
      replace
        ? "Only an existing automatic sign-in can be replaced here."
        : "This account name is in use. Choose another or replace the existing credentials.",
    )
  const version = signInVersion(helper)
  const binding = { url: new URL(url).href, account: name, helper, version }
  const credentials = { username, password }
  const trial = structuredClone(profile)
  trial.accounts[name] = helper
  delete trial.accountInfo?.[name]
  const browser = await launch()
  try {
    const verifying = await testSession(browser, trial, name, { credentials, version })
    if (typeof verifying === "string") throw new Error("Expected temporary sign-in state")
    const check = res.env.checks.find((c) => c.id === "render")!
    const verify = async (signed: boolean) => {
      const session = await openPage(
        browser,
        { locale, timezone, verifying: signed ? verifying : undefined },
        res,
        check,
        widths[0]!,
      )
      if ((session.traffic.response ?? 500) >= 400) throw new Error("Page did not load")
      const marker = session.page.locator(accountReady).filter({ visible: true }).first()
      const seen = await marker.waitFor({ timeout: signed ? 4500 : 1400 }).then(
        () => true,
        (error) => {
          if (error?.name === "TimeoutError") return false
          throw error
        },
      )
      if (new URL(session.page.url()).origin !== new URL(url).origin || signed !== seen)
        throw new Error("Invalid sign-in marker")
      await session.context.close()
    }
    await verify(true)
    await verify(false)
  } catch {
    throw new InputError(
      "Could not verify this login. Check the credentials, the sign-in helper and the signed-in marker. Nothing was saved.",
    )
  } finally {
    await browser.close()
  }
  return withLocalEdit(configPath, "accounts", () => {
    const cfg = config()
    const current = cfg.environments[target]
    if (!current || JSON.stringify(current) !== JSON.stringify(profile) || signInVersion(helper) !== version)
      throw new InputError("Test setup changed during sign-in. Review the site and try again.")
    const before = structuredClone(cfg)
    const old = current.accountInfo?.[name]?.credential
    const id = randomUUID()
    current.accounts[name] = helper
    current.accountInfo ??= {}
    current.accountInfo[name] = { title, credential: id }
    loginStore.write(id, JSON.stringify({ ...binding, credentials }))
    try {
      saveConfig(cfg)
      if (old && !inUse(cfg, old)) {
        try {
          loginStore.forget(old)
        } catch {
          saveConfig(before)
          throw new InputError("Could not remove the previous login. The original sign-in was kept.")
        }
      }
    } catch (error) {
      loginStore.forget(id)
      throw error
    }
    return { name, title }
  })
}
