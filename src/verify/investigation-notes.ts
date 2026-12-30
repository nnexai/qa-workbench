import type { Investigation, InvestigationPlan } from "./investigation-types.ts"

export function maximumProbes(p: InvestigationPlan) {
  return Math.min(p.limit, Math.ceil(Math.log2(p.distance)))
}

export function investigationPlan(p: InvestigationPlan) {
  const basis = {
    chosen: "selected comparison",
    since: "start of the change range",
    pass: "earlier pass of all default checks",
    parent: "immediate parent",
  }[p.origin]
  const n = maximumProbes(p)
  return (
    "Recheck the " +
    basis +
    ". " +
    (n
      ? "For one reproduced regression, test up to " +
        n +
        " intermediate " +
        (n === 1 ? "commit" : "commits") +
        " twice each."
      : "The revisions are adjacent. No intermediate checks are needed.")
  )
}

// These endpoints are computed from the observed steps on the reviewed
// interval. Never take an extra pair of advertised commit IDs on trust.
export function boundary(d: Investigation, reference: string, commit: string) {
  if (!("probes" in d)) return
  let lo = 0,
    hi = d.distance,
    passing = reference,
    failing = commit
  for (const p of d.probes) {
    if (hi - lo <= 1) return
    const middle = Math.floor((lo + hi) / 2)
    if (p.outcome === "pass") {
      passing = p.commit
      lo = middle
    } else {
      failing = p.commit
      hi = middle
    }
  }
  return { passing, failing, remaining: hi - lo }
}

export function investigationLabel(d: Investigation, reference: string, commit: string) {
  if (!("probes" in d)) return d.reason
  const b = boundary(d, reference, commit)
  if (!b) return "The recorded diagnostic range is incomplete."
  return (
    d.check +
    " · " +
    b.passing.slice(0, 12) +
    " passed, " +
    b.failing.slice(0, 12) +
    " failed. " +
    (b.remaining === 1
      ? "The commits are adjacent on the first-parent path."
      : b.remaining + " commits remain in the range after " + d.probes.length + " probes.")
  )
}
