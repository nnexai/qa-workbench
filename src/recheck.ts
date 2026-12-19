import type { Plan, Row, Run } from "./model.ts"
import { sameSelection } from "./data-selection.ts"
import { observationRef, probes, browserAims } from "./scopes.ts"

export function sameScope(next: Plan, prior: Plan) {
  return (
    !next.inputKeys?.length &&
    !prior.inputKeys?.length &&
    next.contextRevision !== undefined &&
    next.contextRevision === prior.contextRevision &&
    next.target === prior.target &&
    next.goal === prior.goal &&
    next.account === prior.account &&
    sameSelection(next.fixture, prior.fixture) &&
    next.widths.join() === prior.widths.join() &&
    next.effect === prior.effect &&
    JSON.stringify(next.request.readPaths) === JSON.stringify(prior.request.readPaths)
  )
}

export const recheckLabels = {
  newFailure: "Newly failing",
  stillFailing: "Still failing",
  unverified: "Not verified",
  firstFailure: "Failure without a previous pass",
  reviewChanged: "Review changed",
  outcomeChanged: "Result changed",
  nowPassing: "Now passing",
}
type Change = keyof typeof recheckLabels
export type RecheckItem = {
  change: Change
  title: string
  width?: number
  beforeRef?: string
  afterRef?: string
}
const normalize = (s: string) => s.trim().replace(/\s+/g, " ")

function reading(plan: Plan, id: string) {
  const r = probes(plan).find((p) => p.id === id)?.read
  return (
    r &&
    JSON.stringify([
      r.source,
      r.op,
      r.path ?? "",
      r.items?.mode,
      r.items?.path ?? "",
      r.after,
      r.from,
      r.value,
    ])
  )
}

// A missing result, a different criterion or a browser interruption cannot
// clear a failure. Only fresh measurements of the same expectation can.
export function recheck(before: Run, after: Run, a: Map<string, Row>, b: Map<string, Row>) {
  if (!before.ended || !after.ended || !sameScope(after.plan, before.plan)) return
  const items: RecheckItem[] = []
  const dataChanged =
    before.dataRevision !== after.dataRevision || !sameSelection(before.dataUsed, after.dataUsed)
  let matched = 0
  let unmatched = 0
  const add = (change: Change, prev?: Row, next?: Row) => {
    const row = (next ?? prev)!
    items.push({
      change,
      title: row.title,
      width: row.width,
      beforeRef: prev && observationRef(prev),
      afterRef: next && observationRef(next),
    })
  }
  for (const key of new Set([...a.keys(), ...b.keys()])) {
    const prev = a.get(key),
      next = b.get(key)
    if (
      !prev ||
      !next ||
      prev.order?.kind !== next.order?.kind ||
      ((prev.downloadProof || next.downloadProof) &&
        (!prev.downloadProof ||
          !next.downloadProof ||
          JSON.stringify(browserAims(before.plan).find((c) => c.id === prev.id)?.download) !==
            JSON.stringify(browserAims(after.plan).find((c) => c.id === next.id)?.download))) ||
      (prev.check === "sources" && reading(before.plan, prev.id) !== reading(after.plan, next.id)) ||
      !!next.quality !== !!prev.quality ||
      normalize(prev.expected) !== normalize(next.expected)
    ) {
      unmatched++
      if (prev?.status === "fail") add("unverified", prev)
      if (next?.status === "fail") add("firstFailure", undefined, next)
      continue
    }
    matched++
    if (prev.status === "fail") {
      if (dataChanged || after.verdict === "cancelled") add("unverified", prev, next)
      else if (next.status === "fail") add("stillFailing", prev, next)
      else if (next.status === "pass") add("nowPassing", prev, next)
      else add("unverified", prev, next)
    } else if (next.status === "fail") {
      add(prev.status === "pass" && !dataChanged ? "newFailure" : "firstFailure", prev, next)
    } else if (
      prev.wordingReview?.conclusion !== next.wordingReview?.conclusion &&
      (prev.wordingReview || next.wordingReview)
    ) {
      add("reviewChanged", prev, next)
    } else if (prev.status !== next.status) add("outcomeChanged", prev, next)
  }
  const order = Object.keys(recheckLabels)
  items.sort((x, y) => order.indexOf(x.change) - order.indexOf(y.change))
  return { against: before.id, matched, unmatched, dataChanged, items }
}

export function recheckSummary(items: RecheckItem[]) {
  return (Object.keys(recheckLabels) as Change[])
    .flatMap((change) => {
      const n = items.filter((item) => item.change === change).length
      if (!n) return []
      if (change === "firstFailure")
        return [n + (n === 1 ? " failure" : " failures") + " without a previous pass"]
      if (change === "outcomeChanged") return [n + (n === 1 ? " result changed" : " results changed")]
      if (change === "reviewChanged") return [n + (n === 1 ? " review changed" : " reviews changed")]
      return [n + " " + recheckLabels[change].toLowerCase()]
    })
    .join(" · ")
}
