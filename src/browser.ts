import { existsSync } from "node:fs"
import { join } from "node:path"
import { pathToFileURL } from "node:url"
import { chromium, type Browser, type BrowserContext, type Page } from "playwright-core"
import { root } from "./local.ts"
import { testSession } from "./account-session.ts"
import { checkHost } from "./skill-runtime.ts"
import { InputError, type Check, type Plan } from "./model.ts"
import type { BrowserTiming } from "./metrics.ts"
import { GuestTabs } from "./guest-tabs.ts"
import { watchTiming } from "./timing.ts"
import { trackResponses, type NetworkContext, type ResponseIssue } from "./http-observations.ts"
import type { Resolved } from "./plan.ts"

export class AccountBlocked extends InputError {}
const controlTimeout = 7500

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
    : (r.prepared?.address ?? r.profile.url)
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
  if (
    (c.id === "agent" || c.id === "recording" || c.effect === "inspect") &&
    matches(r.profile.agentCommitPaths)
  )
    return c.id === "agent" && c.effect === "commit" && method === "POST"
  if (method === "POST" && !navigation && matches(r.profile.readPaths)) return true
  if (c.effect === "inspect") return false
  if (c.id === "agent" || c.id === "recording") return matches(r.profile.agentWritePaths)
  return matches(r.profile.writePaths, true)
}
export type Traffic = {
  denied: number
  blockedDetails: string[]
  failures: number
  httpErrors?: Record<string, number>
  interaction?: NetworkContext
  deniedData?: { context?: NetworkContext }
  issues?: ResponseIssue[]
  exceptions: number
  response?: number
  readyIssue?: string
  documentChanges?: number
  approved?: ReadonlySet<string>
  submissionClosed?: boolean
  postNavigation?: boolean
  readOnlyChallenge?: boolean | "download"
  timing?: BrowserTiming
}
export const newTraffic = (): Traffic => ({ denied: 0, blockedDetails: [], failures: 0, exceptions: 0 })
export function httpSummary(traffic: Traffic) {
  const codes = Object.entries(traffic.httpErrors ?? {}).map(([code, n]) =>
    n === 1 ? code : code + " × " + n,
  )
  return (
    traffic.failures +
    " HTTP error response" +
    (traffic.failures === 1 ? "" : "s") +
    (codes.length ? " (" + codes.join(", ") + ")" : "")
  )
}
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
  plan: Pick<Plan, "account" | "locale" | "timezone"> & {
    verifying?: Awaited<ReturnType<BrowserContext["storageState"]>>
  },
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
    storageState: plan.account
      ? await testSession(browser, profile, plan.account).catch((e: unknown) => {
          throw new AccountBlocked(e instanceof InputError ? e.message : "The test account could not sign in.")
        })
      : plan.verifying,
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
    for (const { content } of r.prepared?.scripts ?? []) await context.addInitScript({ content })
    await context.routeWebSocket("**/*", (route) => {
      deny("WS", route.url())
      return route.close()
    })
    const approved = new Set<string>()
    traffic.approved = approved
    const refused = new Set<string>()
    const page = await context.newPage()
    async function authorize(url: string, method: string, navigation: boolean, main: boolean) {
      if (
        traffic.readOnlyChallenge &&
        ((traffic.readOnlyChallenge === true && navigation) || !["GET", "HEAD", "OPTIONS"].includes(method))
      ) {
        deny(method, url)
        return false
      }
      if (method === "POST" && navigation) traffic.postNavigation = true
      // A review follow-up never gets another opportunity to submit.
      const current = traffic.submissionClosed ? { ...check, effect: "inspect" as const } : check
      if (permitted(url, method, navigation, r, current)) return true
      const dest = new URL(url)
      if (
        current.effect === "commit" &&
        profile.pauseRedirects &&
        approve &&
        dest.protocol === "https:" &&
        !dest.username &&
        !dest.password &&
        dest.origin !== new URL(profile.url).origin &&
        ["GET", "POST", "HEAD", "OPTIONS"].includes(method)
      ) {
        if (navigation && main && !refused.has(dest.origin) && !approved.has(dest.origin)) {
          if (await approve(dest.origin)) approved.add(dest.origin)
          else refused.add(dest.origin)
        }
        if (approved.has(dest.origin)) return true
      }
      deny(method, url)
      return false
    }
    const useTabs =
      !r.fixtureApp &&
      !plan.account &&
      !plan.verifying &&
      check.effect === "interact" &&
      ["agent", "recording"].includes(check.id)
    const tabs = useTabs
      ? new GuestTabs(page, entry(r), async (other) => {
          const session = await instrument(other)
          await countReplacements(session, true)
        })
      : undefined
    if (!tabs)
      context.on("page", (popup) => {
        if (popup !== page) void popup.close().catch(() => {})
      })
    await context.route("**/*", async (route) => {
      const req = route.request()
      const nav = req.isNavigationRequest()
      // Only a runner-created page may navigate, including while another
      // tab is opening. The same origin and write policy applies in both.
      let main = false
      if (nav) {
        // An app-created popup can request navigation before Playwright has
        // a frame for it. It cannot be the original or our prepared second tab.
        try {
          const frame = req.frame()
          if (tabs && !tabs.owns(frame.page())) return route.abort("blockedbyclient")
          main = frame === page.mainFrame()
        } catch {
          return route.abort("blockedbyclient")
        }
      }
      const interaction = traffic.interaction
      const ok = await authorize(req.url(), req.method(), nav, main)
      // Correlate a blocked data request with a visible error on this step.
      // An earlier denied asset or background tab should not hide a real failure.
      if (
        !ok &&
        ["xhr", "fetch"].includes(req.resourceType()) &&
        new URL(req.url()).origin === new URL(profile.url).origin
      ) {
        try {
          const owner = req.frame().page()
          if (tabs ? tabs.isActive(owner) : owner === page) traffic.deniedData = { context: interaction }
        } catch {
          /* A detached page is no longer the active observation. */
        }
      }
      return ok ? route.continue() : route.abort("blockedbyclient")
    })
    async function instrument(page: Page) {
      const client = await context.newCDPSession(page)
      if (["agent", "recording", "smoke"].includes(check.id))
        traffic.timing = await watchTiming(client, traffic.timing).catch(() => traffic.timing)
      if (!r.fixtureApp) {
        // Playwright routes see only the first URL in an HTTP redirect chain.
        // Check each subsequent hop before Chrome can forward a form body.
        const { frameTree } = await client.send("Page.getFrameTree")
        client.on(
          "Fetch.requestPaused",
          async ({ requestId, request, resourceType, frameId, redirectedRequestId }) => {
            const ok =
              !redirectedRequestId ||
              (await authorize(
                request.url,
                request.method,
                resourceType === "Document",
                frameId === frameTree.frame.id,
              ).catch(() => false))
            const result = ok
              ? client.send("Fetch.continueRequest", { requestId })
              : client.send("Fetch.failRequest", { requestId, errorReason: "BlockedByClient" })
            await result.catch(() => {}) // The context may have been closed during approval.
          },
        )
        await client.send("Fetch.enable", { patterns: [{ urlPattern: "*", requestStage: "Request" }] })
      }
      page.setDefaultTimeout(controlTimeout)
      page.setDefaultNavigationTimeout(check.effect === "commit" && profile.pauseRedirects ? 75000 : 20000)
      page.on("pageerror", () => {
        traffic.exceptions++
      })
      trackResponses(page, entry(r), traffic, () => !tabs || tabs.isActive(page))
      return client
    }
    async function countReplacements(client: Awaited<ReturnType<typeof instrument>>, initialLoad = false) {
      await client.send("Page.enable")
      client.on("Page.frameNavigated", ({ frame }) => {
        if (frame.parentId) return
        if (initialLoad) initialLoad = false
        else traffic.documentChanges!++
      })
    }
    const client = await instrument(page)
    const response = await page.goto(entry(r), { waitUntil: "domcontentloaded" })
    traffic.response = response?.status()
    if (!r.fixtureApp && new URL(page.url()).origin !== new URL(profile.url).origin)
      throw new InputError("The page left its configured origin.")
    if (response && !response.ok()) {
      // Readiness explicitly tests the entry response. A broken entry cannot
      // establish anything about downstream journeys or signed-in state.
      if ((check.id === "render" || check.id === "smoke") && !plan.account) return { page, context, traffic }
      throw new InputError(`Initial navigation returned HTTP ${response.status()}.`)
    }
    await checkHost(page, r.prepared)
    try {
      const ready = r.prepared?.address ? undefined : profile.ready
      const measureEntry = !ready && !plan.account && (check.id === "render" || check.id === "smoke")
      const marker = page.locator(ready || "body").first()
      try {
        await marker.waitFor({ state: measureEntry ? "attached" : "visible" })
      } catch (error) {
        if (!ready || !(error instanceof Error) || error.name !== "TimeoutError") throw error
        // A selector can contain private text. Report what matched, without
        // copying the selector or Playwright's call log into the receipt.
        const found = await marker.count().catch(() => undefined)
        const status = traffic.response ? `The entry page returned HTTP ${traffic.response}. ` : ""
        const issue =
          found === 0
            ? "The configured ready selector matched no elements after"
            : "The first match for the configured ready selector was not visible within"
        const reason = `${status}${issue} ${controlTimeout / 1000} seconds.`
        // Smoke can capture the opening screen as evidence of this blocker.
        // Never start a journey or confirm a login on an unready page.
        if (check.id !== "smoke" || plan.account || plan.verifying) throw new InputError(reason)
        traffic.readyIssue = reason
        return { page, context, traffic }
      }
      if (!ready) {
        try {
          await page.waitForFunction(
            () =>
              !!document.body?.innerText.trim() || !!document.querySelector("canvas,svg,img,input,button"),
            null,
            { timeout: 6000 },
          )
        } catch (error) {
          // A blank guest entry is itself measurable. Preserve the screenshot
          // and the network evidence rather than losing both on a ready timeout.
          if (!measureEntry || !(error instanceof Error) || error.name !== "TimeoutError") throw error
        }
      }
      const signedInText = plan.account && profile.accountInfo?.[plan.account]?.text
      if (plan.account && (signedInText || profile.accountReady)) {
        try {
          const marker = signedInText
            ? page.getByText(signedInText, { exact: true })
            : page.locator(profile.accountReady!)
          await marker.filter({ visible: true }).first().waitFor({ state: "visible" })
        } catch {
          const fresh = profile.accounts[plan.account]?.endsWith(".mjs")
          if (r.prepared?.address)
            throw new AccountBlocked(
              (fresh ? "Sign-in succeeded during setup. " : "") +
                "Workbench could not verify the account on the page opened by the skill. Check how that page receives and displays the account.",
            )
          throw new AccountBlocked(
            fresh
              ? "Sign-in succeeded during setup. Workbench could not verify the account in a fresh browser. Check whether the session carries over."
              : "The signed-in state was not verified. Refresh the selected account.",
          )
        }
      }
      await settle(page)
    } finally {
      // A host can report missing context while the app is loading, including on an otherwise empty page.
      await checkHost(page, r.prepared)
    }
    if (check.id === "agent" || check.id === "recording") {
      // Unlike framenavigated in Playwright, CDP splits pushState/hash
      // changes from document replacements. Count only the top frame.
      // A new guest context is a document boundary, too. Keep the whole journey count.
      traffic.documentChanges = traffic.documentChanges === undefined ? 0 : traffic.documentChanges + 1
      await countReplacements(client)
    }
    return { page, context, traffic, tabs }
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
