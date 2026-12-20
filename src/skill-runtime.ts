import { pathToFileURL } from "node:url"
import { randomUUID } from "node:crypto"
import { z } from "zod"
import type { Browser, BrowserContext, Page } from "playwright-core"
import { blocker, type SkillResult, type SkillUse } from "./skill-spec.ts"
import { key, type Profile } from "./model.ts"
import { type LoadedSkill } from "./skills.ts"
import { RoleStop, scrubber } from "./pi.ts"

const note = z.string().trim().min(1).max(1300)
const hostData = z.record(key, z.string().max(8192)).refine((v) => Object.keys(v).length <= 20)
const response = z.union([
  z.strictObject({ blocked: blocker, summary: note }),
  z.strictObject({
    open: z.string().max(16384).optional(),
    summary: note,
    values: z.record(key, z.string().max(8192)).default({}),
    host: hostData.optional(),
  }),
])
export type Prepared = {
  origin: string
  address?: string
  values: Record<string, string>
  redact: (text: string) => string
  scripts: {
    name: string
    content: string
    slot: string
    blockers?: Record<string, string>
    signals?: Record<string, string>
    observed?: Set<string>
  }[]
  guidance: {
    name: string
    instructions: string
    kind: SkillResult["kind"]
    summary: string
    fields?: string[]
  }[]
}

// Only an owner-declared reason can appear in the report. There is no
// callable binding back into Node and a page can never signal a pass.
export class HostBlocked extends RoleStop {}
export async function checkHost(page: Page, prepared?: Prepared) {
  if (!prepared?.scripts.length || page.isClosed() || new URL(page.url()).origin !== prepared.origin) return
  let blocked: HostBlocked | undefined
  for (const script of prepared.scripts) {
    const { slot, blockers, signals } = script
    const state = await page.evaluate((id) => Reflect.get(window, id), slot)
    if (signals && Array.isArray(state?.observed)) {
      const observed = (script.observed ??= new Set())
      for (const name of state.observed)
        if (typeof name === "string" && Object.hasOwn(signals, name)) observed.add(name)
    }
    const reason = state?.reason
    if (reason === null) continue
    blocked ??= new HostBlocked(
      typeof reason === "string" && blockers && Object.hasOwn(blockers, reason)
        ? blockers[reason]!
        : "The simulated host could not start or respond. Check its local initialization script.",
    )
  }
  if (blocked) throw blocked
}

class SetupIssue extends Error {}
function addressFor(site: string, raw: string) {
  if (!URL.canParse(raw)) throw new SetupIssue("The skill returned an invalid starting address.")
  const u = new URL(raw)
  if (
    !/^https?:\/\//i.test(raw) ||
    /[\u0000-\u0020\\]/.test(raw) ||
    u.username ||
    u.password ||
    u.hash ||
    new URL(site).origin !== u.origin ||
    [...u.searchParams].some(
      ([name, value]) =>
        /token|password|secret|signature|^key$|code$|auth|session|^(sig|pwd|pass|jwt|bearer|assertion|credential|samlresponse)$/i.test(
          name,
        ) ||
        /(?:^|[?&#])(?:[^&=]*(?:password|secret|signature|token|session|auth)|key|sig|code)=/i.test(value),
    )
  )
    throw new SetupIssue(
      "The skill must open a page on the selected site without credentials or sign-in parameters.",
    )
  return u.href
}
// These are trusted, owner-installed helpers. A fresh context has no sign-in,
// target state, or page object shared with the browser under test.
async function invoke(
  pkg: LoadedSkill,
  use: SkillUse,
  profile: Profile,
  browser: Browser,
  signal: AbortSignal,
  field: (name: string) => string | undefined,
) {
  const references = Object.fromEntries(
    (pkg.info.references ?? []).flatMap((input) => {
      const key = use.args[input]
      if (!key) return []
      const value = field(key)
      if (value === undefined) throw new Error()
      return [[input, value]]
    }),
  )
  const controller = new AbortController()
  let context: BrowserContext | undefined
  let timer: ReturnType<typeof setTimeout> | undefined
  const stop = () => controller.abort()
  signal.throwIfAborted()
  signal.addEventListener("abort", stop, { once: true })
  const data = Object.fromEntries((pkg.info.data ?? []).map((k) => [k, { ...profile.fixtures[k] }]))
  try {
    const run = async () => {
      const u = pathToFileURL(pkg.file!)
      u.searchParams.set("version", pkg.version)
      const fn = (await import(u.href)).default
      controller.signal.throwIfAborted()
      context = await browser.newContext({
        locale: pkg.info.locale ?? profile.locale,
        timezoneId: profile.timezone,
        serviceWorkers: "block",
        acceptDownloads: false,
      })
      if (controller.signal.aborted) await context.close()
      controller.signal.throwIfAborted()
      const raw = await fn({
        args: { ...use.args },
        references,
        data,
        target: profile.url,
        now: new Date(),
        locale: profile.locale,
        timezone: profile.timezone,
        context,
        signal: controller.signal,
      })
      const parsed = response.safeParse(raw)
      if (!parsed.success)
        throw new SetupIssue("The skill returned incomplete setup data. Check its summary and output fields.")
      return parsed.data
    }
    const result = await Promise.race([
      run(),
      new Promise<never>((_, reject) => {
        controller.signal.addEventListener("abort", () => reject(new Error()), { once: true })
        timer = setTimeout(() => {
          reject(new SetupIssue("Setup exceeded one minute. Check the lookup service and try again."))
          stop()
        }, 60000)
      }),
    ])
    if ("host" in result && result.host && !pkg.init)
      throw new SetupIssue("Only a simulated skill with an initialization script can pass data to a host.")
    const clean = setupScrubber([
      ...[...Object.values(data), references].flatMap(Object.values),
      ...("values" in result ? Object.values(result.values) : []),
      ...("host" in result ? Object.values(result.host ?? {}) : []),
    ])
    const summary = clean(result.summary.replace(/https?:\/\/\S+/gi, "[link]"))
    if ("blocked" in result) return { ...result, summary }
    const address = result.open === undefined ? undefined : addressFor(profile.url, result.open)
    const expected = pkg.info.fields ?? []
    if (
      Object.keys(result.values).length !== expected.length ||
      expected.some((k) => !Object.hasOwn(result.values, k))
    )
      throw new SetupIssue("The skill returned different fields from those declared in its manifest.")
    return { summary: linkRedactor(address)(summary), address, values: result.values, host: result.host }
  } finally {
    clearTimeout(timer)
    signal.removeEventListener("abort", stop)
    controller.abort()
    await context?.close().catch(() => {})
  }
}

// Use distinct placeholders even when two helpers use the same local name.
function setupScrubber(values: string[]) {
  return scrubber(Object.fromEntries(values.map((v, i) => ["setup-" + i, v])))
}

function linkRedactor(address?: string) {
  const keys = new Set<string>()
  if (address) {
    const url = new URL(address)
    keys.add(url.href)
    for (const part of url.pathname.split("/")) if (part.length >= 24) keys.add(part)
    for (const value of url.searchParams.values()) {
      if (value.length < 6) continue
      keys.add(value)
      keys.add(encodeURIComponent(value))
    }
  }
  const tokens = [...keys].sort((a, b) => b.length - a.length)
  return (s: string) => {
    for (const value of tokens) s = s.replaceAll(value, "[link data]")
    return s
  }
}

export async function prepareSkills(
  uses: SkillUse[],
  packages: LoadedSkill[],
  profile: Profile,
  browser: Browser,
  signal: AbortSignal,
  field: (name: string) => string | undefined,
  report: (r: SkillResult) => void,
): Promise<Prepared | undefined> {
  const hostValues: string[] = []
  const state: Prepared = {
    origin: new URL(profile.url).origin,
    scripts: [],
    values: {},
    guidance: [],
    redact: (s) => s,
  }
  for (const [i, pkg] of packages.entries()) {
    const at = performance.now()
    const { name, kind } = pkg.info
    const complete = (r: Pick<SkillResult, "status" | "summary" | "blockedBy">) =>
      report({ name, kind, ...r, ms: Math.round(performance.now() - at) })
    try {
      const answer = pkg.file
        ? await invoke(pkg, uses[i]!, profile, browser, signal, field)
        : {
            summary: "Applied the environment instructions.",
            values: {},
            address: undefined,
            host: undefined,
          }
      signal.throwIfAborted()
      if ("blocked" in answer) {
        complete({ status: "blocked", blockedBy: answer.blocked, summary: answer.summary })
        return
      }
      if (answer.address && state.address) {
        complete({
          status: "blocked",
          blockedBy: "setup",
          summary: "Two skills tried to open a page. Choose a single navigation for this test.",
        })
        return
      }
      state.address ??= answer.address
      Object.assign(state.values, answer.values)
      if (pkg.init) {
        // Keep the host payload separate from check fields in both directions.
        // Only this skill's script gets its payload, before page code starts.
        hostValues.push(...Object.values(answer.host ?? {}))
        const origin = JSON.stringify(state.origin)
        const slot = "__qa_" + randomUUID()
        const content = `if(window===window.top && location.origin===${origin}){
          let reason = null
          const observed = new Set()
          const allowed = new Set(${JSON.stringify(Object.keys(pkg.signals ?? {}))})
          Object.defineProperty(window, ${JSON.stringify(slot)}, {get: () => ({ reason, observed: [...observed] })})
          try {
            ((host, block, observe) => {
              ${pkg.init}
            })(${JSON.stringify(answer.host ?? {})}, key => { reason ??= typeof key === 'string' ? key : false },
              key => { if (allowed.has(key)) observed.add(key) })
          } catch { reason = false }
        }`
        state.scripts.push({ name, content, slot, blockers: pkg.blockers, signals: pkg.signals })
      }
      state.guidance.push({
        name,
        kind,
        instructions: pkg.instructions,
        summary: answer.summary,
        fields: pkg.info.fields,
      })
      complete({ status: "ready", summary: answer.summary })
    } catch (error) {
      signal.throwIfAborted()
      complete({
        status: "blocked",
        blockedBy: "setup",
        summary:
          error instanceof SetupIssue
            ? error.message
            : "The local setup script stopped unexpectedly. Check the installed skill and its inputs.",
      })
      return
    }
  }
  const hideAddress = linkRedactor(state.address)
  const hideHost = setupScrubber(hostValues)
  state.redact = hostValues.length ? (s) => hideHost(hideAddress(s)) : hideAddress
  return state
}
