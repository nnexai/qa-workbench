import { getCollection } from "../collections.ts"
import { isDeepStrictEqual as equal } from "node:util"
import { summarizeSite } from "./site-summary.ts"
import { phoneScreens } from "../android/evidence.ts"
import { savedTestsHandoff } from "../collection-handoff.ts"
import { InputError } from "../model.ts"
import { auditEvidence } from "../work/artifacts.ts"
import { forSignoff, work } from "../work/store.ts"
import { receipt } from "../work/summary.ts"
import { checkChallenge } from "./challenge.ts"
import { challengeVerdict } from "./challenge-types.ts"
import { checkInvestigation, lostInvestigation } from "./investigation.ts"
import { overall, proofFolder, totals, type Target, type Verification } from "./result.ts"
import type { Verified } from "./run.ts"

function weaken(item: Target, status: "review" | "inconclusive", reason: string) {
  item.verdict = overall([item.verdict, status])
  item.issues.push(reason)
  item.next =
    status === "review"
      ? "Inspect the disputed proof before accepting this result."
      : "Restore the original evidence or run a fresh verification."
}

// Re-read the evidence bound to a historical request, never a new revision
// of the project or the latest browser run with a similar name. A subsequent
// correction or lost proof can weaken a claim, never upgrade an old result.
// With an index, only that target is checked. The others stay as recorded.
export function reopen(original: Verification, only?: number): Verified {
  const result = structuredClone(original)
  const proofs: Verified["proofs"] = []
  for (const [i, item] of result.items.entries()) {
    if (!item.proof || (only !== undefined && i !== only)) continue
    const { folder, verified } = item.proof
    try {
      if (folder !== proofFolder(i))
        throw new InputError("Invalid proof link.")
      if (item.kind === "project") {
        const raw = work(item.work!)
        const w = raw.request ? raw : forSignoff(raw)
        const audit = auditEvidence(w)
        if (
          !audit.intact ||
          audit.checked !== verified ||
          w.plan.order.project !== item.id ||
          w.plan.source.commit !== item.commit ||
          w.plan.source.patch?.sha256 !== item.patch ||
          w.plan.reference?.commit !== item.reference ||
          JSON.stringify(w.plan.changes) !== JSON.stringify(item.changes) ||
          w.plan.control ||
          w.plan.isolation
        )
          throw new InputError("The original work or its evidence changed.")
        if (w.concerns?.length) {
          for (const c of w.concerns) {
            const issue = c.check + " · " + c.reason
            if (!item.issues.includes(issue)) weaken(item, "review", issue)
          }
          item.criteria = receipt(w).criteria
        } else if (item.criteria?.some((c) => c.outcome === "review") && w.verdict === "pass") {
          throw new InputError("The earlier review could not be replicated.")
        }
        if (item.verdict === "pass" && w.verdict !== "pass")
          throw new InputError("The work is no longer an intact pass.")
        if (item.challenge) {
          const count = item.challenge.faults.filter((f) => f.proof).length
          const audits = checkChallenge(item.challenge, w, i, true)
          if (audits.length !== count)
            weaken(
              item,
              "inconclusive",
              "A deliberate fault or its original test evidence could not be verified.",
            )
          item.verdict = overall([item.verdict, challengeVerdict(item.challenge)])
          proofs.push(...audits)
        }
        if (item.investigation) {
          const checked = checkInvestigation(item.investigation, w, i)
          if (checked.detail.status !== item.investigation.status)
            weaken(
              item,
              "inconclusive",
              "A recorded intermediate result or the first-parent path could not be verified.",
            )
          proofs.push(...checked.proofs)
          item.investigation = checked.detail
        }
        proofs.push({ folder, work: w })
      } else if (item.kind === "android") {
        proofs.push({ folder, android: phoneScreens(result.id, item) })
      } else {
        const tests = item.rows.map((r) => r.id)
        const runs = [...new Set(item.rows.flatMap((r) => (r.run ? [r.run] : [])))]
        if (item.kind === "collection") {
          const group = getCollection(item.id)
          if (!tests.every((name) => group.tests.includes(name)) || !runs.every((id) => group.runs.includes(id)))
            throw new InputError("The original collection no longer includes this evidence.")
        }
        const saved = savedTestsHandoff({ tests, runs })
        if (
          (item.kind === "environment" && saved.results.some((p) => p.result.run.environment !== item.id)) ||
          saved.missingSummaries ||
          saved.results.length !== verified ||
          saved.results.length !== runs.length
        )
          throw new InputError("Missing or unavailable browser evidence.")
        for (const [index, t] of saved.tests.entries()) {
          const row = item.rows[index]!
          if ("run" in t) {
            if (row.run !== t.run || row.status !== t.status)
              throw new InputError("This test result changed.")
            if (item.kind === "environment") {
              const proof = saved.results.find((p) => p.result.run.id === t.run)
              if (!proof) throw new InputError("Missing deployment evidence.")
              const site = summarizeSite(proof.result)
              if (row.site && !equal(row.site, site)) throw new InputError("The deployment observations changed.")
              row.site = site
            }
            if (t.needsRecheck && !row.reason) {
              row.reason = "Review the outstanding evidence for this test."
              weaken(item, "review", t.name + " · " + row.reason)
            }
          } else if (row.run || row.status === "pass")
            throw new InputError("An expectation changed or this result was withdrawn.")
        }
        if (!saved.ready && item.verdict === "pass")
          throw new InputError("The original collection is no longer verified.")
        proofs.push({ folder, saved })
      }
    } catch {
      delete item.proof
      delete item.android?.bootRetry
      if (item.investigation) item.investigation = lostInvestigation(item.investigation)
      for (const row of item.rows) {
        delete row.movement
        delete row.site
      }
      for (const f of item.challenge?.faults ?? [])
        if (f.proof) {
          delete f.proof
          if (f.state !== "cancelled") f.state = "inconclusive"
          f.reason = "The original project proof could not be verified."
        }
      const reason =
        item.kind === "project"
          ? "The original project proof is missing or changed. The recorded result is retained."
          : item.kind === "android"
            ? "The original Android evidence is missing or changed. The recorded result is retained."
          : item.kind === "environment"
            ? "The saved journeys, environment or evidence changed. The recorded result is retained."
            : "The original saved tests, collection membership or evidence changed. The recorded result is retained."
      weaken(item, "inconclusive", reason)
      // Preserve the observations as history. Never present an unsupported
      // row or criterion as currently verified.
      for (const row of item.rows)
        if (row.status === "pass") {
          row.recorded = "pass"
          row.status = "inconclusive"
          row.reason = "The original proof could not be verified."
        }
      for (const criterion of item.criteria ?? [])
        if (criterion.outcome === "pass") criterion.outcome = "inconclusive"
    }
  }
  Object.assign(result, totals(result.items))
  return { result, proofs }
}
