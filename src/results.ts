import type { Coverage, Listing, Run, Verdict } from "./model.ts"

export function coverage(r: Pick<Run, "plan" | "rows">): Coverage {
  const expected = r.plan.checks.flatMap((c) =>
    r.plan.widths.flatMap((w) => c.required.map((id) => `${c.id}/${id} @ ${w}px`)),
  )
  const observed = new Set(
    r.rows
      .filter((row) => row.status !== "inconclusive")
      .map((row) => `${row.check}/${row.id} @ ${row.width}px`),
  )
  const missing = expected.filter((key) => !observed.has(key))
  return { reached: expected.length - missing.length, required: expected.length, missing }
}
export function outcome(r: Pick<Run, "plan" | "rows">, finished = true, cancelled = false): Verdict {
  if (cancelled) return "cancelled"
  if (r.rows.some((row) => row.status === "fail")) return "fail"
  const c = coverage(r)
  if (
    !finished ||
    c.required === 0 ||
    c.missing.length ||
    r.plan.coverageGaps.length ||
    r.rows.some((row) => row.status === "inconclusive")
  )
    return "inconclusive"
  return r.rows.some((row) => row.status === "review") ? "review" : "pass"
}
export function summary(run: Run): Listing {
  const { id, started, ended, verdict, previous, coverage } = run
  const counts = { pass: 0, fail: 0, review: 0, inconclusive: 0 }
  for (const row of run.rows) counts[row.status]++
  const { target, goal, widths, effect } = run.plan
  return { id, started, ended, verdict, coverage, target, goal, counts, widths, effect, previous }
}
export function code(v: Verdict) {
  return v === "pass" ? 0 : v === "fail" ? 1 : v === "review" ? 3 : v === "cancelled" ? 130 : 2
}
