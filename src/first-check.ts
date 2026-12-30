import { isDeepStrictEqual } from "node:util"
import { z } from "zod"
import { storeTest } from "./collections.ts"
import { setupKey } from "./data-selection.ts"
import { environmentSettings } from "./environment-setup.ts"
import { caseInventory, config, configPath, hasCase, loadCase, saveConfig, withLocalEdit } from "./local.ts"
import {
  explain,
  httpUrl,
  InputError,
  key,
  profileSchema,
  type Config,
  type Probe,
  type Profile,
  type Request,
} from "./model.ts"
import { environments, frozen, isSample, plan, resolvePlan, revision } from "./plan.ts"
import { address, pageSmokeGoal, smokeGoal } from "./request.ts"
import { active } from "./run.ts"
import { condition, probes } from "./scopes.ts"
import { privateValue } from "./sensitive.ts"
import { smokeTitles } from "./smoke.ts"
import { background } from "./verify/jobs.ts"
import { previewVerification } from "./verify/plan.ts"
import { latestRecords } from "./verify/records.ts"
import { hash } from "./work/projects.ts"

// One new address, one guest test. This path never accepts a method, header,
// credential, account, script or model, and never edits an existing site. A
// chosen site on the same origin can hold the test under the page's own path.
const screens = { phone: 390, desktop: 1280 } as const
const common = { url: z.string().max(4096), site: key.optional() }
export const firstCheckInput = z.discriminatedUnion("kind", [
  z.strictObject({
    kind: z.literal("page"),
    ...common,
    screens: z.array(z.enum(["phone", "desktop"])).max(2),
    screenshots: z.boolean().default(true),
    hosts: z.array(z.string().max(2048)).max(12).default([]),
  }),
  z.strictObject({
    kind: z.literal("json"),
    ...common,
    status: z.int(),
    body: z.enum(["json", "object", "array", "none"]),
    field: z.string().max(350).default(""),
  }),
])
type Input = z.infer<typeof firstCheckInput>
// Names are checked separately so an error can point at the right field.
const submission = z.strictObject({
  input: firstCheckInput,
  expect: z.string().regex(/^[0-9a-f]{64}$/),
  site: z.string().max(200),
  test: z.string().max(200),
})

function decoded(segment: string) {
  try {
    return decodeURIComponent(segment)
  } catch {
    return segment
  }
}
// A capability link is a credential even though it has no query string.
// Prefer a false alarm here. Named environments still accept other paths.
function looksPrivate(pathname: string) {
  const parts = pathname.split("/").map(decoded)
  return parts.some((s, i) => {
    const mixed = /\d/.test(s) && /[a-z]/i.test(s)
    return (
      /[^@\s]+@[^@\s]+\.[^@\s]+/.test(s) ||
      /^eyJ[\w-]{10,}/.test(s) ||
      /AKIA[0-9A-Z]{16}/.test(s) ||
      (mixed && /^(?:sk|pk|rk|gh[a-z]|glpat|github_pat|xox[a-z])[-_][\w-]{12,}$/i.test(s)) ||
      (mixed && (s.match(/[A-Za-z0-9+=_]{24,}/g) ?? []).some((run) => /\d/.test(run) && /[a-z]/i.test(run))) ||
      (mixed && /^[\w~.+=-]{40,}$/.test(s) && /[a-z]/.test(s) && /[A-Z]/.test(s)) ||
      (mixed && s.length >= 16 && /token|invit|reset|verif|magic|secret|passw|auth|session|unsubscribe/i.test(parts[i - 1] ?? ""))
    )
  })
}
// Errors describe the problem and never repeat the rejected text.
export function guestAddress(raw: string) {
  const text = address(raw)
  if (!text) throw new InputError("Enter the address of a page or endpoint.")
  if (!/^https?:\/\//i.test(text))
    throw new InputError("Enter a web address such as https://example.com. Only HTTP and HTTPS are supported.")
  if (/[?#]/.test(text))
    throw new InputError("Remove the query string or fragment. Everything after ? or # can carry private values.")
  const parsed = httpUrl.safeParse(text)
  if (!parsed.success) throw new InputError("Use a plain address without spaces, a user name or a password.")
  const url = new URL(parsed.data)
  if (looksPrivate(url.pathname))
    throw new InputError("Part of this path looks like a private token or email address. Use a public address.")
  return url
}

function newProfile(url: URL, input: Input) {
  if (input.kind === "json")
    return profileSchema.parse({ url: url.href, allowModels: false, allowScripts: false })
  const hosts = environmentSettings.shape.resources.safeParse(input.hosts)
  if (!hosts.success)
    throw new InputError("Enter each asset host as an exact origin such as https://cdn.example.com, without a path.")
  return profileSchema.parse({
    url: url.href,
    widths: input.screens.map((s) => screens[s]),
    screenshots: input.screenshots,
    allowModels: false,
    allowScripts: false,
    resources: [...new Set(hosts.data)].filter((origin) => origin !== url.origin),
  })
}

// An existing site qualifies if it has the same scheme, host and port. A test
// of its own address uses its settings as they are. A page check would also
// inherit approved read-only POST paths there, so refuse those. Any other page
// gets a path and only the guest settings, without those permissions.
const start = (profile: Profile) => new URL(profile.url)
function obstacle(profile: Profile, url: URL, kind: Input["kind"]) {
  if (!profile.url || start(profile).origin !== url.origin) return "It has a different address."
  if (start(profile).href === url.href && kind === "page" && profile.readPaths?.length) return "It allows POST requests."
}
const otherPage = (profile: Profile, url: URL) => (start(profile).href === url.href ? undefined : url.pathname)
function reusable(cfg: Config, name: string, url: URL, kind: Input["kind"]) {
  const profile = !isSample(name) && Object.hasOwn(cfg.environments, name) && cfg.environments[name]
  if (!profile) throw new InputError("The chosen site is no longer available. Review the test again.")
  const issue = obstacle(profile, url, kind)
  if (issue) throw new InputError("This test cannot use the chosen site. " + issue)
  return profile
}

function reads(input: Extract<Input, { kind: "json" }>) {
  const { status, body, field } = input
  if (status < 100 || status > 599) throw new InputError("Enter an expected status from 100 to 599.")
  if (body === "none" && field) throw new InputError("Choose a JSON response to check a field.")
  if (body !== "none" && (status < 200 || status > 299))
    throw new InputError("Only the status can be checked on a response outside 200 to 299. Choose Status only.")
  if (field && !/^(?:\/(?:[^~/\u0000-\u001f]|~[01])+)+$/.test(field))
    throw new InputError("Start the required field with /, for example /version or /items/0/id.")
  const list: Probe[] = [
    { id: "http-status", title: "HTTP status", read: { source: "entry", op: "status", value: status } },
  ]
  if (body === "none") return list
  // Text such as an HTML error page also counts as a document. Require the
  // media type as well, so that a present body has been parsed as JSON.
  list.push({
    id: "content-type",
    title: "Content type",
    read: { source: "entry", op: "content-type", value: "application/json" },
  })
  list.push(
    body === "json"
      ? { id: "json", title: "Valid JSON", read: { source: "entry", op: "exists" } }
      : { id: "json", title: "JSON type", read: { source: "entry", op: "type", value: body } },
  )
  if (field)
    list.push({ id: "field", title: "Required field", read: { source: "entry", op: "exists", path: field } })
  return list
}

// Results and saved tests are listed by goal. Quote the exact field, so that its
// spaces, punctuation or invisible characters can't be read as part of the
// sentence. Goals are shown and exported more widely than checks, so never
// repeat a name there that looks like a credential, address or card number.
function fieldGoal(field: string) {
  if (!field) return ""
  const name = field.replaceAll("~1", "/").replaceAll("~0", "~")
  if (looksPrivate(name) || privateValue(name)) return " with a field whose name looks private"
  const quoted = JSON.stringify(field).replace(
    /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu,
    (c) => "\\u{" + c.codePointAt(0)!.toString(16) + "}",
  )
  return " with field " + quoted
}
function endpointGoal({ status, body, field }: Extract<Input, { kind: "json" }>, path?: string) {
  const reply = { json: " and valid JSON", object: " and a JSON object", array: " and a JSON list", none: "" }[body]
  return "The guest endpoint " + (path === undefined ? "" : path + " ") + "returns HTTP " + status + reply + fieldGoal(field) + "."
}

async function prepare(input: Input, cfg: Config) {
  const url = guestAddress(input.url)
  if (input.kind === "page" && !input.screens.length) throw new InputError("Choose at least one screen size.")
  const profile = input.site ? reusable(cfg, input.site, url, input.kind) : newProfile(url, input)
  const path = input.site ? otherPage(profile, url) : undefined
  // The plan does not depend on the name. Use a stand-in until it is saved.
  const target = input.site ?? "new-site"
  const request: Request =
    input.kind === "page"
      ? {
          target,
          goal: path === undefined ? smokeGoal : pageSmokeGoal(path),
          path,
          checks: ["smoke"],
          widths: [...new Set(input.screens)].map((s) => screens[s]),
          screenshots: input.screenshots,
          environmentData: false,
          usePi: false,
        }
      : {
          target,
          goal: endpointGoal(input, path),
          path,
          responseOnly: true,
          environmentData: false,
          usePi: false,
          probes: reads(input),
        }
  const p = await plan(request, { environments: { [target]: profile }, models: {} })
  if (p.effect !== "inspect" || p.account || p.coverageGaps.length || Object.keys(p.models).length)
    throw new InputError("This address needs a separate test plan. Use Test a requirement instead.")
  const saved = frozen(p)
  return {
    url,
    profile,
    path,
    plan: p,
    request: saved,
    stamp: hash(JSON.stringify(["qa.first-check/v1", url.href, profile, saved, p.revision])),
  }
}
type Prepared = Awaited<ReturnType<typeof prepare>>

const plain = (value: unknown) => JSON.parse(JSON.stringify(value))
const same = (a: unknown, b: unknown) => isDeepStrictEqual(plain(a), plain(b))
function sameTest(name: string, site: string, p: Prepared) {
  if (!hasCase(name)) return false
  try {
    const saved = loadCase(name)
    return (
      saved.revision === p.plan.revision && !saved.requiresCommit && same(saved.request, { ...p.request, target: site })
    )
  } catch {
    return false
  }
}

function usedNames(cfg: Config) {
  const { available } = caseInventory()
  // A test can outlive its site. Never adopt it by recreating that name.
  return new Set([...environments(cfg).map((e) => e.name), ...available.map((t) => t.request.target)])
}
function unique(base: string, taken: (name: string) => boolean) {
  for (let n = 1; ; n++) {
    const tail = n > 1 ? "-" + n : ""
    const name = base.slice(0, 48 - tail.length).replace(/-+$/, "") + tail
    if (!taken(name)) return name
  }
}
function suggest({ url, path }: Pick<Prepared, "url" | "path">, kind: Input["kind"], cfg: Config, site?: string) {
  const sites = usedNames(cfg)
  const host = url.host.replace(/^www\./, "")
  const tail = kind === "page" ? "-smoke" : "-api"
  const named = site ? (path === undefined ? site : setupKey(site + " " + decoded(path), site)) : setupKey(host + " " + decoded(url.pathname), "site")
  const subject = named.endsWith(tail) ? named.slice(0, -tail.length) : named
  return {
    site: site ?? unique(setupKey(host, "site"), (s) => sites.has(s)),
    test: unique(subject.slice(0, 44 - tail.length).replace(/-+$/, "") + tail, hasCase),
  }
}

// Every site that already covers this scheme, host and port, with what it
// measures at this exact address. A named source or test there is only shown.
function related(url: URL, cfg: Config) {
  const { available } = caseInventory()
  return Object.entries(cfg.environments).flatMap(([name, profile]) => {
    if (isSample(name) || !profile.url || start(profile).origin !== url.origin) return []
    const tests = available.filter((t) => t.request.target === name)
    const path = otherPage(profile, url)
    const sources = Object.entries(profile.sources ?? {}).filter(
      ([, s]) => s.kind === "http" && new URL(s.path, url.origin).href === url.href,
    )
    return [{
      name,
      profile,
      path,
      tests: tests.length,
      same: tests.filter((t) =>
        t.request.path === undefined ? path === undefined : t.request.path === url.pathname),
      sources: sources.map(([id]) => ({
        id,
        tests: tests.filter((t) => t.request.probes?.some((p) => p.read.source === id)).map((t) => t.name),
      })),
    }]
  })
}
// Settings the user asked for, or that apply to the site's own tests, which
// this test does not get. Nothing is added to the site to make up for it.
function limits(input: Input, { profile, path }: Prepared) {
  const list: string[] = []
  if (!input.site || input.kind !== "page") return list
  const allowed = new Set(profile.resources.map((s) => new URL(s).origin))
  const hosts = newProfile(guestAddress(input.url), input).resources.filter((s) => !allowed.has(s))
  if (hosts.length)
    list.push("Files from " + hosts.join(", ") + " stay blocked. " + input.site + " does not allow them.")
  if (input.screenshots && !profile.screenshots) list.push("No screenshots are kept. They are off for " + input.site + ".")
  if (path === undefined) return list
  if (profile.ready)
    list.push("The ready marker of " + input.site + " belongs to its start page. This check waits for visible content instead.")
  if (profile.readPaths?.length)
    list.push("The POST requests approved for " + input.site + " stay blocked in this check.")
  return list
}

// Local reads only. The target is first contacted by the verification worker.
export async function reviewFirstCheck(raw: unknown) {
  const input = firstCheckInput.parse(raw)
  const cfg = config()
  const p = await prepare(input, cfg)
  const all = related(p.url, cfg)
  const sites = all.filter((s) => s.path === undefined)
  return {
    format: "qa.first-check/v1" as const,
    stamp: p.stamp,
    kind: input.kind,
    address: p.url.href,
    site: input.site,
    /** Set if the chosen site starts at another address. */
    path: p.path,
    limits: limits(input, p),
    names: suggest(p, input.kind, cfg, input.site),
    widths: p.plan.widths,
    checks: input.kind === "page" ? smokeTitles : probes(p.plan).map((c) => condition(c.read)),
    screenshots: p.plan.screenshots,
    hosts: input.kind === "page" ? [...new Set(p.profile.resources.map((s) => new URL(s).origin))] : [],
    ready: input.kind === "page" && p.path === undefined && !!p.profile.ready,
    locale: p.plan.locale,
    timezone: p.plan.timezone,
    // Offer these by name. Nothing is reused unless the user picks one.
    sites: sites.map(({ name, profile }) => ({ name, issue: obstacle(profile, p.url, input.kind) })),
    // The same origin with another start page. A query can hold an identifier.
    // Show that there is one, never its value.
    nearby: all
      .filter((s) => s.path !== undefined)
      .map(({ name, profile, tests }) => ({ name, start: start(profile).pathname + (start(profile).search && "?…"), tests })),
    sources: input.kind === "json"
      ? all.flatMap((s) => s.sources.map((source) => ({ site: s.name, ...source }))) : [],
    saved: all.flatMap((s) =>
      s.same
        .filter(({ request: r }) =>
          input.kind === "json" ? r.responseOnly && same(r.probes, p.request.probes) : r.checks?.join() === "smoke" && same(r.widths, p.request.widths))
        .map((t) => ({ site: s.name, test: t.name })),
    ),
  }
}
export type FirstReview = Awaited<ReturnType<typeof reviewFirstCheck>>

type Started = { site: string; test: string; report?: string; problem?: string }
export type FirstSave =
  | ({ saved: true; already?: true } & Started)
  | { saved: false; reason: "changed"; message: string }
  | { saved: false; reason: "name"; field: "site" | "test"; message: string; suggestion?: string }

const changed: FirstSave = {
  saved: false,
  reason: "changed",
  message: "The setup changed since this review. Nothing was saved. Review the test again.",
}
function store(input: Input, site: string, test: string, p: Prepared): FirstSave {
  for (const [field, value] of [["site", site], ["test", test]] as const) {
    const name = key.safeParse(value)
    if (!name.success)
      return { saved: false, reason: "name", field, message: name.error.issues[0]!.message }
  }
  if (input.site && input.site !== site) return changed
  return withLocalEdit(configPath, "environments", () => {
    const cfg = config()
    const current = Object.hasOwn(cfg.environments, site) ? cfg.environments[site] : undefined
    const matches = current && same(current, p.profile)
    if (input.site && !matches) return changed
    // The same pair can only come from this review, or an identical one.
    // Report it as saved and leave the decision to run it to the user.
    if (matches && sameTest(test, site, p)) return { saved: true, already: true, site, test }
    const names = suggest(p, input.kind, cfg, input.site)
    if (!input.site && usedNames(cfg).has(site))
      return { saved: false, reason: "name", field: "site", suggestion: names.site,
        message: "That site name is already in use. Nothing was saved." }
    if (hasCase(test))
      return { saved: false, reason: "name", field: "test", suggestion: names.test,
        message: "That test name is already in use. Nothing was saved." }
    if (!input.site) {
      cfg.environments[site] = p.profile
      if (revision(resolvePlan({ target: site, request: p.request }, cfg), p.plan.checks, p.plan) !== p.plan.revision) return changed
      saveConfig(cfg)
    }
    try {
      storeTest([test, { ...p.request, target: site }, p.plan.revision], [], undefined, null)
    } catch (error) {
      // The definition is written before the collection index.
      if (sameTest(test, site, p)) return { saved: true, site, test }
      if (!input.site) withdraw(site, p.profile)
      throw error
    }
    return { saved: true, site, test }
  })
}
// Still inside the lock that added the site. Remove only that exact entry.
function withdraw(site: string, profile: Profile) {
  try {
    const cfg = config()
    if (!same(cfg.environments[site], profile)) return
    delete cfg.environments[site]
    saveConfig(cfg)
  } catch {
    throw new InputError(
      "The site " + site + " was saved, but its test was not. Review the address again and choose that site.",
    )
  }
}

function verification(site: string, test: string) {
  const { request } = loadCase(test)
  const profile = config().environments[site]
  if (!profile?.url || request.target !== site || !(request.responseOnly || request.checks?.join() === "smoke"))
    throw new InputError("Open this test from Apps to run it.")
  const { host, pathname: own } = start(profile)
  const pathname = request.path ?? own
  const place = (host + (pathname === "/" ? "" : pathname)).slice(0, 200)
  return {
    format: "qa.verify/v1" as const,
    environment: site,
    tests: [test],
    title: (request.responseOnly ? "API check · " : "Page check · ") + place,
  }
}
// The stamp covers this title, host and exact saved revision. A match is the
// report for this test, even if the reply that named it was lost.
function reportFor(stamp: string) {
  return latestRecords().find((r) => r.stamp === stamp && r.phase !== "interrupted")?.id
}
const starting = new Map<string, Promise<string>>()
export async function startFirstCheck(site: string, test: string): Promise<Started> {
  let stamp: string | undefined
  try {
    const input = verification(site, test)
    const preview = await previewVerification(input)
    stamp = preview.stamp
    const s = preview.subjects[0]
    if (!s || s.kind !== "environment") throw new InputError("The saved test could not be prepared.")
    if ("blocked" in s) throw new InputError(s.blocked)
    const row = s.plan.tests[0]
    if (row?.status !== "ready") throw new InputError(row?.reason ?? "Review the saved test before running it.")
    const known = reportFor(stamp)
    if (known) return { site, test, report: known }
    let job = starting.get(stamp)
    if (!job) {
      // A busy runner would only leave an inconclusive report behind.
      if (active()) throw new InputError("Another run is in progress. Start this test when it finishes.")
      job = background({ input, expect: stamp }).then((p) => p.id)
      starting.set(stamp, job)
      const id = stamp
      void job.catch(() => {}).finally(() => starting.delete(id))
    }
    return { site, test, report: await job }
  } catch (e) {
    const report = stamp && reportFor(stamp)
    return report ? { site, test, report } : { site, test, problem: explain(e) }
  }
}

export async function saveFirstCheck(raw: unknown, run = false): Promise<FirstSave> {
  const { input, expect, site, test } = submission.parse(raw)
  const cfg = config()
  // A chosen site can disappear or change its address after the review.
  if (input.site) {
    try {
      reusable(cfg, input.site, guestAddress(input.url), input.kind)
    } catch {
      return changed
    }
  }
  const p = await prepare(input, cfg)
  if (p.stamp !== expect) return changed
  const result = store(input, site, test, p)
  // An identical save may be a repeated click or a lost reply. Do not start
  // it twice on the strength of the first click.
  if (!result.saved || result.already) return result.saved ? { ...result, ...(await findReport(site, test)) } : result
  return run ? { saved: true, ...(await startFirstCheck(site, test)) } : result
}
async function findReport(site: string, test: string) {
  try {
    const { stamp } = await previewVerification(verification(site, test))
    return { report: reportFor(stamp) }
  } catch {
    return {}
  }
}
// After a lost reply, establish what happened without saving or starting.
export async function findFirstCheck(raw: unknown) {
  const { input, site, test } = submission.parse(raw)
  try {
    const p = await prepare(input, config())
    const profile = config().environments[key.parse(site)]
    if (profile && same(profile, p.profile) && sameTest(key.parse(test), site, p))
      return { saved: true as const, site, test, ...(await findReport(site, test)) }
  } catch {
    /* A changed setup has no matching saved pair. */
  }
  return { saved: false as const }
}

export async function firstCheckPost(path: string, raw: unknown) {
  if (path === "/api/first-check/review") return reviewFirstCheck(raw)
  if (path === "/api/first-check/save") return saveFirstCheck(raw)
  if (path === "/api/first-check/run") return saveFirstCheck(raw, true)
  if (path === "/api/first-check/find") return findFirstCheck(raw)
  if (path === "/api/first-check/start") {
    const { site, test } = z.strictObject({ site: key, test: key }).parse(raw)
    return startFirstCheck(site, test)
  }
  throw new InputError("Unknown operation.")
}
