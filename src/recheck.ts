import type { Plan, Row, Run } from "./model.ts"
import { sameSelection } from "./data-selection.ts"
import { sameMatch } from "./page-api-spec.ts"
import { interruption } from "./interruption.ts"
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
  warningAppeared: "New warning",
  warningRepeated: "Warning seen again",
  warningUnverified: "Warning not rechecked",
  warningQuiet: "Warning not seen again",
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

export function sampleExplanation(change: Change) {
  if (change === "warningQuiet")
    return "The runner sampled the same steps without this warning. Make it a required check to verify a fix."
  if (change === "warningUnverified")
    return "The runner could not compare this warning at the same step with the same test data."
  if (change === "warningAppeared") return "The same steps were sampled earlier without this warning."
}
function samples(run: Run, width?: number) {
  return (
    run.trace
      ?.filter((s) => s.kind === "check" && s.width === width)
      .flatMap((s) => s.quality?.points ?? []) ?? []
  )
}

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
  const stopped = !!interruption(after) || after.verdict === "cancelled"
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
    if ((prev ?? next)?.check === "quality" && (prev ?? next)?.quality) {
      const row = (prev ?? next)!
      const first = samples(before, row.width)
      const second = samples(after, row.width)
      const old = first.find((p) => p.warnings.includes(row.id))
      const current = second.find((p) => p.warnings.includes(row.id))
      const comparable = !dataChanged && !stopped && !interruption(before) && before.verdict !== "cancelled"
      if (prev && old) {
        if (comparable && next && old.key === current?.key) {
          matched++
          add("warningRepeated", prev, next)
        } else if (comparable && !next && second.some((p) => p.key === old.key)) {
          matched++
          add("warningQuiet", prev)
        } else {
          unmatched++
          add("warningUnverified", prev)
        }
        continue
      }
      if (comparable && !prev && next && current && first.some((p) => p.key === current.key)) {
        matched++
        add("warningAppeared", undefined, next)
        continue
      }
    }
    if (
      !prev ||
      !next ||
      prev.order?.kind !== next.order?.kind ||
      prev.live?.op !== next.live?.op ||
      prev.live?.against !== next.live?.against ||
      prev.live?.order !== next.live?.order ||
      prev.live?.delta !== next.live?.delta ||
      prev.live?.equals !== next.live?.equals ||
      ((prev.downloadProof || next.downloadProof) &&
        (!prev.downloadProof ||
          !next.downloadProof ||
          JSON.stringify(browserAims(before.plan).find((c) => c.id === prev.id)?.download) !==
            JSON.stringify(browserAims(after.plan).find((c) => c.id === next.id)?.download))) ||
      ((prev.apiProof || next.apiProof) && !sameMatch(prev.apiProof, next.apiProof)) ||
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
      if (dataChanged || stopped) add("unverified", prev, next)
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
      if (change === "warningAppeared") return [n + (n === 1 ? " new warning" : " new warnings")]
      if (change === "warningRepeated" || change === "warningUnverified" || change === "warningQuiet")
        return [n + (n === 1 ? " warning" : " warnings") + recheckLabels[change].slice("Warning".length)]
      if (change === "firstFailure")
        return [n + (n === 1 ? " failure" : " failures") + " without a previous pass"]
      if (change === "outcomeChanged") return [n + (n === 1 ? " result changed" : " results changed")]
      if (change === "reviewChanged") return [n + (n === 1 ? " review changed" : " reviews changed")]
      return [n + " " + recheckLabels[change].toLowerCase()]
    })
    .join(" · ")
}
