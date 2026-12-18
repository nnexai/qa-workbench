import { existsSync } from "node:fs"
import { join } from "node:path"
import { pathToFileURL } from "node:url"
import { chromium, type Browser, type Page } from "playwright-core"
import { authDir, root } from "./local.ts"
import { InputError, type Check, type Plan } from "./model.ts"
import type { Resolved } from "./plan.ts"

export function chrome() {
  if (process.env.CHROME) {
    if (!existsSync(process.env.CHROME))
      throw new InputError("CHROME must point to an installed browser executable.")
    return process.env.CHROME
  }
  const paths =
    process.platform === "darwin"
      ? [
          "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
          "/Applications/Chromium.app/Contents/MacOS/Chromium",
          join(process.env.HOME || "", "Applications/Google Chrome.app/Contents/MacOS/Google Chrome"),
        ]
      : [
          "/usr/bin/google-chrome",
          "/usr/bin/google-chrome-stable",
          "/usr/bin/chromium",
          "/usr/bin/chromium-browser",
        ]
  const installed = [...paths, chromium.executablePath()].find((p) => existsSync(p))
  if (!installed) throw new InputError("Install Chrome or Chromium, or set CHROME to its executable.")
  return installed
}
export async function launch() {
  return chromium.launch({ executablePath: chrome(), headless: true, chromiumSandbox: true, timeout: 15000 })
}
export function entry(r: Resolved) {
  return r.fixtureApp
    ? pathToFileURL(
        join(root, r.fixtureApp === "workshop" ? "examples/workshop.html" : "examples/editor.html"),
      ).href +
        "?" +
        r.fixtureApp
    : r.profile.url
}
export function permitted(url: string, method: string, navigation: boolean, r: Resolved, c: Check) {
  if (r.fixtureApp) return url === entry(r) && method === "GET"
  const dest = new URL(url)
  const same = dest.origin === new URL(r.profile.url).origin
  if (!["http:", "https:"].includes(dest.protocol) || dest.username || dest.password) return false
  if (!same && c.effect === "commit" && r.profile.commitOrigins?.includes(dest.origin))
    return ["GET", "HEAD", "OPTIONS", "POST"].includes(method)
  if (!same)
    return (
      !navigation &&
      ["GET", "HEAD"].includes(method) &&
      r.profile.resources.some((u) => new URL(u).origin === dest.origin)
    )
  if (["GET", "HEAD", "OPTIONS"].includes(method)) return true
  // A POST to the origin root is a common bootstrap endpoint. Keep root
  // literal for agent and inspection grants, even if a path list includes it.
  const matches = (paths?: string[], legacyRoot = false) =>
    !!paths?.some(
      (path) =>
        dest.pathname === path ||
        ((legacyRoot || path !== "/") && path.endsWith("/") && dest.pathname.startsWith(path)),
    )
  if (method === "POST" && !navigation && matches(r.profile.readPaths)) return true
  if (c.effect === "inspect") return false
  if (c.id === "agent" || c.id === "recording") return matches(r.profile.agentWritePaths)
  return matches(r.profile.writePaths, true)
}
export type Traffic = {
  denied: number
  blockedDetails: string[]
  failures: number
  exceptions: number
  response?: number
}
export const newTraffic = (): Traffic => ({ denied: 0, blockedDetails: [], failures: 0, exceptions: 0 })
export function blockedLocation(url: string, start: string) {
  const dest = new URL(url)
  if (!["https:", "http:", "ws:", "wss:"].includes(dest.protocol)) return "another origin"
  const path = dest.pathname
    .replace(/[^/]*(?:%40|@)[^/]*/gi, "[address]")
    .replace(/(^|\/)[A-Za-z0-9._~-]{48,}(?=\/|$)/g, "$1[private]")
  return (dest.origin === new URL(start).origin ? "" : dest.origin) + path.slice(0, 300)
}
export async function openPage(
  browser: Browser,
  plan: Pick<Plan, "account" | "locale" | "timezone">,
  r: Resolved,
  check: Check,
  width: number,
  approve?: (origin: string) => Promise<boolean>,
  blocked?: (summary: string) => void,
  traffic: Traffic = newTraffic(),
) {
  const { profile } = r
  const context = await browser.newContext({
    viewport: { width, height: width < 600 ? 800 : 900 },
    deviceScaleFactor: 1,
    locale: plan.locale,
    timezoneId: plan.timezone,
    reducedMotion: "reduce",
    serviceWorkers: "block",
    acceptDownloads: false,
    storageState: plan.account ? join(authDir, profile.accounts[plan.account]!) : undefined,
  })
  function deny(method: string, url: string) {
    traffic.denied++
    const detail = method + " " + blockedLocation(url, profile.url)
    if (!traffic.blockedDetails.includes(detail) && traffic.blockedDetails.length < 12) {
      traffic.blockedDetails.push(detail)
      if (traffic.blockedDetails.length <= 5) blocked?.("Blocked " + detail)
    }
  }
  try {
    await context.routeWebSocket("**/*", (route) => {
      deny("WS", route.url())
      return route.close()
    })
    const approved = new Set<string>()
    const refused = new Set<string>()
    const page = await context.newPage()
    await context.route("**/*", async (route) => {
      const req = route.request()
      if (permitted(req.url(), req.method(), req.isNavigationRequest(), r, check)) return route.continue()
      const dest = new URL(req.url())
      if (
        check.effect === "commit" &&
        profile.pauseRedirects &&
        approve &&
        dest.protocol === "https:" &&
        !dest.username &&
        !dest.password &&
        dest.origin !== new URL(profile.url).origin &&
        ["GET", "POST", "HEAD", "OPTIONS"].includes(req.method())
      ) {
        if (
          req.isNavigationRequest() &&
          req.frame() === page.mainFrame() &&
          !refused.has(dest.origin) &&
          !approved.has(dest.origin)
        ) {
          if (await approve(dest.origin)) approved.add(dest.origin)
          else refused.add(dest.origin)
        }
        if (approved.has(dest.origin)) return route.continue()
      }
      deny(req.method(), req.url())
      return route.abort("blockedbyclient")
    })
    context.on("page", (popup) => {
      if (popup !== page) void popup.close().catch(() => {})
    })
    page.setDefaultTimeout(7500)
    page.setDefaultNavigationTimeout(20000)
    page.on("pageerror", () => {
      traffic.exceptions++
    })
    page.on("response", (response) => {
      if (response.status() >= 400) traffic.failures++
    })
    const response = await page.goto(entry(r), { waitUntil: "domcontentloaded" })
    traffic.response = response?.status()
    if (response && !response.ok())
      throw new InputError(`Initial navigation returned HTTP ${response.status()}.`)
    if (!r.fixtureApp && new URL(page.url()).origin !== new URL(profile.url).origin)
      throw new InputError("The page left its configured origin.")
    await page
      .locator(profile.ready || "body")
      .first()
      .waitFor({ state: "visible" })
    if (!profile.ready)
      await page.waitForFunction(
        () => !!document.body?.innerText.trim() || !!document.querySelector("canvas,svg,img"),
        null,
        { timeout: 6000 },
      )
    if (plan.account && profile.accountReady) {
      try {
        await page.locator(profile.accountReady).first().waitFor({ state: "visible" })
      } catch {
        throw new InputError("The signed-in state was not verified. Refresh the selected account.")
      }
    }
    await settle(page)
    return { page, context, traffic }
  } catch (e) {
    await context.close().catch(() => {})
    throw e
  }
}
export async function settle(page: Page) {
  await page.evaluate(async () => {
    await Promise.race([document.fonts.ready, new Promise((resolve) => setTimeout(resolve, 2500))])
    await new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve())))
  })
}
