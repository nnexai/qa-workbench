import { createHash } from "node:crypto"
import { readFileSync } from "node:fs"
import { join } from "node:path"
import { pathToFileURL } from "node:url"
import type { Browser, BrowserContext } from "playwright-core"
import { authDir } from "./local.ts"
import { savedLogin, type Credentials } from "./login-store.ts"
import { InputError, type Profile } from "./model.ts"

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

// These modules are installed on disk by the owner. The UI can select or
// disconnect a configured account, but cannot provide code or choose a file.
export function signInVersion(file: string) {
  try {
    return createHash("sha256")
      .update(readFileSync(join(authDir, file)))
      .digest("hex")
  } catch {
    throw new InputError("The local sign-in script could not be read.")
  }
}

export async function testSession(
  browser: Browser,
  profile: Profile,
  account: string,
  trial?: { credentials: Credentials; version: string },
) {
  const file = profile.accounts[account]
  if (!file) throw new InputError("Choose an existing account.")
  if (file.endsWith(".json")) return join(authDir, file)
  const site = new URL(profile.url)
  const version = signInVersion(file)
  if (trial && trial.version !== version) throw new InputError("The sign-in helper changed. Start again.")
  const id = profile.accountInfo?.[account]?.credential
  const credentials =
    trial?.credentials ??
    (id ? savedLogin(id, { url: site.href, helper: file, version, account }) : undefined)
  const signIn = await browser.newContext({
    locale: profile.locale,
    timezoneId: profile.timezone,
    serviceWorkers: "block",
    acceptDownloads: false,
  })
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    const run = async () => {
      const location = pathToFileURL(join(authDir, file))
      location.searchParams.set("version", version)
      const module = await import(location.href)
      if (
        module.origin !== site.origin ||
        typeof module.default !== "function" ||
        signInVersion(file) !== version
      )
        throw new Error("Unmatched sign-in script")
      const page = await signIn.newPage()
      page.setDefaultTimeout(15_000)
      await module.default({ page, url: site.href, account, credentials })
      if (new URL(page.url()).origin !== site.origin) throw new Error("Not back on the test site")
      const text = profile.accountInfo?.[account]?.text
      const marker = text ? page.getByText(text, { exact: true }) : page.locator(profile.accountReady!)
      await marker.filter({ visible: true }).first().waitFor({ timeout: 7500 })
      if (new URL(page.url()).origin !== site.origin) throw new Error("The site changed")
      return accountState(signIn, site)
    }
    return await Promise.race([
      run(),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error("Timed out")), 45_000)
      }),
    ])
  } catch {
    // Module exceptions can contain credentials, URLs or browser call logs.
    throw new InputError("Automatic sign-in failed. Check the local script and the signed-in marker.")
  } finally {
    clearTimeout(timer)
    await signIn.close().catch(() => {})
  }
}
