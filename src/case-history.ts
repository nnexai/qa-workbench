import { createHash } from "node:crypto"
import { existsSync } from "node:fs"
import { join } from "node:path"
import { getRun, caseInventory, config, read, runPath } from "./local.ts"
import { needsAttention } from "./history-view.ts"
import type { Collection, Config, Listing, Plan, SavedCase } from "./model.ts"
import { frozen, resolvePlan, revision } from "./plan.ts"

// Keep prepared scripts local. Two tests with identical prose can have different
// actions, data, scripts or assertions, even at the same target and width.
export function signature({ revision, request, prepared }: Pick<SavedCase, "revision" | "request" | "prepared">) {
  const files = Object.keys(prepared ?? {})
    .sort()
    .map((name) => [name, prepared![name]])
  return createHash("sha256")
    .update(JSON.stringify([revision, request, files]))
    .digest("hex")
}

// Finished run plans and their prepared inputs are immutable. Repeated catalog
// refreshes should not parse entire event histories or keep their contents.
type Scope = Pick<Plan, "target" | "request" | "checks" | "account" | "fixture" | "availableData" | "skills">
const cache = new Map<string, { key: string; scope: Scope }>()
function recorded(r: Listing, unreadable?: (r: Listing) => void) {
  const key = r.id + "/" + r.ended
  // A portable proof must re-read the definition. A missing recent result
  // must not quietly promote a cached or older match into a current pass.
  if (!unreadable && r.ended && cache.has(key)) return cache.get(key)
  try {
    const run = getRun(r.id)
    const { plan } = run
    if (
      unreadable &&
      (run.id !== r.id ||
        run.started !== r.started ||
        run.ended !== r.ended ||
        run.saved !== r.saved ||
        run.verdict !== r.verdict ||
        plan.target !== r.target ||
        plan.goal !== r.goal)
    ) {
      unreadable(r)
      return
    }
    // These runs cannot have been saved and are legitimate non-matches.
    if (plan.pendingSimulation || plan.inputKeys?.length || plan.coverageGaps.length) return
    const file = join(runPath(r.id), "prepared.json")
    const identity = signature({
      revision: plan.revision,
      request: frozen(plan),
      prepared: existsSync(file) ? read(file) : undefined,
    })
    const { target, request, checks, account, fixture, availableData, skills } = plan
    const value = { key: identity, scope: { target, request, checks, account, fixture, availableData, skills } }
    if (r.ended) {
      if (cache.size >= 2048) cache.delete(cache.keys().next().value!)
      cache.set(key, value)
    }
    return value
  } catch {
    unreadable?.(r)
    return undefined
  }
}

// Two runs with the same definition used the same request, prepared files,
// trusted code and environment setup, including the host.
export const definition = (r: Listing) => recorded(r, () => {})?.key

// Name the definition of each result that is still open, and of any later one
// that could answer for it. Finished runs are read once and then cached.
export function withDefinitions(runs: Listing[]) {
  const name = (r: Listing) => JSON.stringify([r.target, r.saved])
  const open = new Map<string, string>()
  const repeated = new Set<string>()
  for (const r of runs) {
    if (!r.ended || r.verdict === "cancelled") continue
    // Run again can require a new plan if the environment changed. Link
    // both ends for comparison, even if neither was a saved test.
    if (r.previous) {
      repeated.add(r.previous)
      repeated.add(r.id)
    }
    if (!r.saved || !needsAttention(r.verdict) || r.mark?.correction) continue
    const key = name(r)
    const first = open.get(key)
    if (!first || r.started < first) open.set(key, r.started)
  }
  return runs.map((r) => {
    if (!r.ended || r.verdict === "cancelled") return r
    const first = r.saved && open.get(name(r))
    if (!repeated.has(r.id) && (!first || r.started < first)) return r
    return { ...r, definition: recorded(r)?.key }
  })
}

function result(r?: Listing) {
  if (r)
    return {
      id: r.id,
      started: r.started,
      verdict: r.verdict,
      behavior: r.behavior ?? r.verdict,
      ...(r.mark?.correction && { correction: r.mark.correction }),
    }
}

export function caseHistory(runs: Listing[], selected?: SavedCase[], unreadable?: (r: Listing) => void) {
  const { available: tests, unavailable } = selected
    ? { available: selected, unavailable: [] }
    : caseInventory()
  const relevant = new Set(tests.map((t) => JSON.stringify([t.request.target, t.request.goal])))
  const matches = new Map<string, Listing[]>()
  for (const r of runs.slice().sort((a, b) => b.started.localeCompare(a.started))) {
    if (!relevant.has(JSON.stringify([r.target, r.goal]))) continue
    const key = recorded(r, unreadable)?.key
    if (!key) continue
    if (!matches.has(key)) matches.set(key, [])
    matches.get(key)!.push(r)
  }
  const entries = tests.map((test) => ({
    test,
    results: (matches.get(signature(test)) ?? []).filter((r) => !r.saved || r.saved === test.name),
  }))
  // Match a result to the saved definition first. A matching definition can
  // still be out of date if its environment or trusted code changed on disk.
  // Check only the latest match and never reuse a setup decision across reads.
  let cfg: Config | undefined
  const validity = new Map<string, boolean>()
  function current(run: Listing, test: SavedCase) {
    if (!validity.has(run.id)) {
      try {
        const scope = recorded(run)!.scope
        const site = resolvePlan(scope, (cfg ??= config()))
        validity.set(run.id, revision(site, scope.checks, scope) === test.revision)
      } catch {
        validity.set(run.id, false)
      }
    }
    return validity.get(run.id)
  }
  function selection(group: Pick<Collection, "runs" | "tests">) {
    const members = new Set(group.runs)
    const rows = group.tests.map((name) => {
      const entry = entries.find((e) => e.test.name === name)
      const finished = entry?.results.filter(
        (r) => members.has(r.id) && r.ended && r.verdict !== "cancelled" && r.verdict !== "running",
      )
      // Neither an older pass nor a linked correction is evidence for this
      // saved expectation. Keep the measured outcome reachable for review.
      const last = finished?.[0]
      const withdrawn = last?.mark?.correction ? result(last) : undefined
      const stale = last && entry && !withdrawn && !current(last, entry.test) ? result(last) : undefined
      const latest = withdrawn || stale ? undefined : result(last)
      return {
        name,
        updated: entry?.test.updated,
        unavailable: !entry || undefined,
        withdrawn,
        stale,
        latest,
        previous: result(finished?.[1]),
        needsAttention: !!latest && latest.verdict !== "pass",
      }
    })
    const unreadable = rows.filter((t) => t.unavailable).length
    const withdrawn = rows.filter((t) => t.withdrawn).length
    const stale = rows.filter((t) => t.stale).length
    return {
      summary: {
        passed: rows.filter((r) => r.latest?.verdict === "pass").length,
        attention: rows.filter((r) => r.needsAttention).length,
        untested: rows.filter((r) => !r.latest && !r.unavailable && !r.withdrawn && !r.stale).length,
        ...(withdrawn ? { withdrawn } : {}),
        ...(stale ? { stale } : {}),
        ...(unreadable ? { unavailable: unreadable } : {}),
      },
      tests: rows,
    }
  }
  return {
    unavailable,
    cases: entries.map(({ test: { prepared, ...test }, results }) => ({
      ...test,
      latest: result(results[0]),
      ...(results[0]?.ended && !current(results[0], { ...test, prepared }) && { stale: true as const }),
    })),
    selection,
    status: (group: Collection) => ({
      format: "qa.collection.status/v1" as const,
      collection: group.id,
      revision: group.revision,
      ...selection(group),
    }),
  }
}
export type CollectionStatus = ReturnType<ReturnType<typeof caseHistory>["status"]>
