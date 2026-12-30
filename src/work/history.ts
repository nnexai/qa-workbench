import { advances } from "./git.ts"
import { project } from "./projects.ts"
import { selection } from "./summary.ts"
import type { Work } from "./types.ts"

// Cache only within a read of the board or a report. A shallow checkout can
// change between reads, and Git may no longer have all the required objects.
export function ancestry() {
  const known = new Map<string, boolean>()
  return (id: string, before: string, after: string) => {
    const key = [id, before, after].join("/")
    if (!known.has(key)) {
      try {
        known.set(key, advances(project(id).root, before, after))
      } catch {
        known.set(key, false)
      }
    }
    return known.get(key)!
  }
}

function complete(w: Work) {
  return (
    !!w.ended &&
    !w.error &&
    !w.stopped &&
    !w.integrity &&
    w.results.length === w.plan.checks.length &&
    // Older workers could time out on their last attempt without setting
    // item.error. Preserve individual observations, never use that incomplete
    // run as proof that a failure was settled before its test was dropped.
    w.results.every(
      (r) =>
        r.outcome !== "inconclusive" &&
        r.attempts.every((a) => a.outcome !== "inconclusive" && !a.issues?.length) &&
        (!w.plan.reference || !!r.comparison),
    )
  )
}

// Only passes in the requested history can support a fix. Independent
// observations can disprove a pass at the same commit, never supply one.
// With newest first, a supporting pass must also follow the failure in Git
// and be on the path to the revision under review.
export function unresolved(
  items: Work[],
  checkId?: string,
  independent: Work[] = [],
  later = ancestry(),
  head = items[0]!.plan.source.commit,
) {
  const concerns: NonNullable<Work["concerns"]> = []
  const latest = items[0]!
  const projectId = latest.plan.order.project
  const samples = items.flatMap((item) =>
    item.results
      .filter((r) => !checkId || r.id === checkId)
      .map((result) => ({
        item,
        result,
        signature: selection(item, result),
        commit: item.plan.source.commit,
      })),
  )
  const failed = new Map<string, Work>()
  for (const w of [...items, ...independent]) {
    if (
      w.plan.order.project !== projectId ||
      w.plan.isolation ||
      w.plan.control ||
      w.plan.source.patch ||
      w.verdict === "cancelled"
    )
      continue
    for (const r of w.results) {
      if (r.outcome !== "fail" || (checkId && r.id !== checkId)) continue
      const signature = selection(w, r)
      const key = signature + "@" + w.plan.source.commit
      if (signature && !failed.has(key)) failed.set(key, w)
    }
  }
  const passed = new Map<string, Set<string>>()
  for (const { item, result, signature, commit } of samples) {
    if (concerns.some((c) => c.check === result.id)) continue
    if (result.outcome === "pass" && signature) {
      const conflict = failed.get(signature + "@" + commit)
      if (item === latest && conflict) {
        concerns.push({
          id: conflict.id,
          check: result.id,
          kind: "mixed",
          removed: conflict.removed,
          reason: "This commit both passed and failed the same check.",
        })
      } else if (
        !conflict &&
        complete(item) &&
        (!item.plan.reference || result.comparison === "improved" || result.comparison === "unchanged")
      ) {
        const commits = passed.get(signature) ?? new Set<string>()
        commits.add(commit)
        passed.set(signature, commits)
      }
    }
    if (result.outcome !== "fail") continue
    // A measurement of an older revision is still valid for that revision.
    // It cannot settle a later failure, nor did the failure exist there yet.
    if (commit !== head && later(projectId, head, commit)) continue
    const support = signature && passed.get(signature)
    if (
      support &&
      [...support].some((at) => later(projectId, commit, at) && (at === head || later(projectId, at, head)))
    )
      continue
    concerns.push({
      id: item.id,
      check: result.id,
      kind: "changed",
      removed: item.removed,
      reason:
        "An earlier failure still needs a clean pass with the same tests and setup on a descendant commit.",
    })
  }
  return concerns
}
