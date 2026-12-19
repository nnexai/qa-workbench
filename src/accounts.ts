import { existsSync } from "node:fs"
import { join } from "node:path"
import { chromium, type BrowserContext } from "playwright-core"
import { chrome } from "./browser.ts"
import { authDir, config, saveConfig, write } from "./local.ts"
import { InputError, key } from "./model.ts"

export function accountStorage(target: string, alias: string, replace = false) {
  const { environments } = config()
  const profile = environments[key.parse(target)]
  if (!profile) throw new InputError("Choose a configured environment, not a pasted URL or offline example.")
  const file = target + "_" + key.parse(alias) + ".json"
  if (!replace && (profile.accounts[alias] || existsSync(join(authDir, file))))
    throw new InputError("That account already exists. Choose another name or refresh the existing sign-in.")
  if (
    Object.entries(environments).some(([env, p]) =>
      Object.entries(p.accounts).some(([k, v]) => (env !== target || k !== alias) && v === file),
    )
  )
    throw new InputError("Another account uses this session. Add a sign-in with a different name.")
  return { file, profile }
}
export function accountTarget(target: string, alias: string, ready?: string, replace = false) {
  const { file, profile } = accountStorage(target, alias, replace)
  const marker = profile.accountReady || ready?.trim()
  if (!marker) throw new InputError("Pass --ready with a selector that is only visible after sign-in.")
  if (ready && ready.trim() !== marker)
    throw new InputError("Use the configured signed-in selector for this environment.")
  return { file, marker, url: profile.url }
}
// Keep target-origin web storage and cookies applicable to that host.
// Credentials for an intermediate identity provider stay in the temporary context.
export async function accountState(context: BrowserContext, site: URL) {
  const state = await context.storageState({ indexedDB: true })
  state.origins = state.origins.filter((o) => o.origin === site.origin)
  state.cookies = state.cookies.filter(
    (c) =>
      c.domain === site.hostname ||
      (c.domain.startsWith(".") && (site.hostname === c.domain.slice(1) || site.hostname.endsWith(c.domain))),
  )
  if (!state.origins.length && !state.cookies.length)
    throw new InputError("No reusable cookies or local storage were found.")
  return state
}
export async function saveAccount(
  context: BrowserContext,
  target: string,
  alias: string,
  ready?: string,
  replace = false,
) {
  const { file, marker, url } = accountTarget(target, alias, ready, replace)
  const site = new URL(url)
  const page = context.pages().find((p) => new URL(p.url()).origin === site.origin)
  if (!page || !(await page.locator(marker).first().isVisible()))
    throw new InputError("No signed-in state was verified on the configured origin.")
  const state = await accountState(context, site)
  const cfg = config()
  const env = cfg.environments[target]
  if (!env || env.url !== url) throw new InputError("The environment changed while signing in.")
  env.accountReady = marker
  if (env.accountInfo) delete env.accountInfo[alias]
  env.accounts[alias] = file
  write(join(authDir, file), state)
  saveConfig(cfg)
}
export async function login(target: string, alias: string, ready?: string, replace = false) {
  const { url, marker } = accountTarget(target, alias, ready, replace)
  const browser = await chromium.launch({
    executablePath: chrome(),
    headless: false,
    chromiumSandbox: true,
    timeout: 15000,
  })
  try {
    const context = await browser.newContext({ acceptDownloads: false })
    const page = await context.newPage()
    await page.goto(url, { waitUntil: "domcontentloaded" })
    console.error(
      "Sign in to the test account in the new browser window. Waiting up to five minutes for the signed-in marker.",
    )
    const start = Date.now()
    while (Date.now() - start < 300000) {
      if (page.isClosed()) throw new InputError("Browser closed before sign-in was confirmed.")
      if (
        new URL(page.url()).origin === new URL(url).origin &&
        (await page
          .locator(marker)
          .first()
          .isVisible()
          .catch(() => false))
      ) {
        await saveAccount(context, target, alias, marker, replace)
        return
      }
      await new Promise((resolve) => setTimeout(resolve, 300))
    }
    throw new InputError("The signed-in marker was not found. No browser state was saved.")
  } finally {
    await browser.close()
  }
}
