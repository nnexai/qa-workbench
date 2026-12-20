import { createHash } from "node:crypto"
import { existsSync } from "node:fs"
import { join } from "node:path"
import { getRun, caseInventory, read, runPath } from "./local.ts"
import type { Collection, Listing, SavedCase } from "./model.ts"
import { frozen } from "./plan.ts"

// Keep prepared scripts local. Two tests with identical prose can have different
// actions, data, scripts or assertions, even at the same target and width.
function signature({ revision, request, prepared }: Pick<SavedCase, "revision" | "request" | "prepared">) {
  const files = Object.keys(prepared ?? {})
    .sort()
    .map((name) => [name, prepared![name]])
  return createHash("sha256")
    .update(JSON.stringify([revision, request, files]))
    .digest("hex")
}

// Finished run plans and their prepared inputs are immutable. Repeated catalog
// refreshes should not parse entire event histories or keep their contents.
const cache = new Map<string, string>()
function recorded(r: Listing) {
  const key = r.id + "/" + r.ended
  if (r.ended && cache.has(key)) return cache.get(key)
  try {
    const { plan } = getRun(r.id)
    const file = join(runPath(r.id), "prepared.json")
    const value = signature({
      revision: plan.caseRevision ?? plan.revision,
      request: frozen(plan),
      prepared: existsSync(file) ? read(file) : undefined,
    })
    if (r.ended) {
      if (cache.size >= 2048) cache.delete(cache.keys().next().value!)
      cache.set(key, value)
    }
    return value
  } catch {
    // Missing reports, one-run inputs and incomplete plans cannot match.
    return undefined
  }
}

function result(r?: Listing) {
  if (r) return { id: r.id, started: r.started, verdict: r.verdict, behavior: r.behavior ?? r.verdict }
}

export function caseHistory(runs: Listing[], selected?: SavedCase[]) {
  const { available: tests, unavailable } = selected
    ? { available: selected, unavailable: [] }
    : caseInventory()
  const relevant = new Set(tests.map((t) => JSON.stringify([t.request.target, t.request.goal])))
  const matches = new Map<string, Listing[]>()
  for (const r of runs.slice().sort((a, b) => b.started.localeCompare(a.started))) {
    if (!relevant.has(JSON.stringify([r.target, r.goal]))) continue
    const key = recorded(r)
    if (!key) continue
    if (!matches.has(key)) matches.set(key, [])
    matches.get(key)!.push(r)
  }
  const entries = tests.map((test) => ({
    test,
    results: (matches.get(signature(test)) ?? []).filter((r) => !r.saved || r.saved === test.name),
  }))
  function status(group: Collection) {
    const members = new Set(group.runs)
    const rows = group.tests.map((name) => {
      const entry = entries.find((e) => e.test.name === name)
      const finished = entry?.results.filter(
        (r) => members.has(r.id) && r.ended && r.verdict !== "cancelled" && r.verdict !== "running",
      )
      const latest = result(finished?.[0])
      return {
        name,
        updated: entry?.test.updated,
        unavailable: !entry || undefined,
        latest,
        previous: result(finished?.[1]),
        needsAttention: !!latest && latest.verdict !== "pass",
      }
    })
    const unreadable = rows.filter((t) => t.unavailable).length
    return {
      format: "qa.collection.status/v1" as const,
      collection: group.id,
      revision: group.revision,
      summary: {
        passed: rows.filter((r) => r.latest?.verdict === "pass").length,
        attention: rows.filter((r) => r.needsAttention).length,
        untested: rows.filter((r) => !r.latest && !r.unavailable).length,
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
    })),
    status,
  }
}
export type CollectionStatus = ReturnType<ReturnType<typeof caseHistory>["status"]>
