import type { Run } from "./model.ts"
import type { Blocker, HostVisit, SkillKind } from "./skill-spec.ts"

export const skillLabels: Record<SkillKind, string> = {
  guidance: "Guidance",
  live: "Live lookup",
  supplied: "Supplied data",
  simulated: "Simulated setup",
}
export const blockerLabels: Record<Blocker, string> = {
  workbench: "Blocked by Workbench",
  dependency: "Service unavailable",
  input: "Input needed",
  setup: "Setup incomplete",
}
export function blockers(run: Pick<Run, "rows">) {
  return [...new Set(run.rows.flatMap((row) => (row.blockedBy ? [row.blockedBy] : [])))]
}
export function simulated(run: Pick<Run, "skills">) {
  return run.skills?.some((s) => s.kind === "simulated" && s.status === "ready") ?? false
}

// Keep different visits separate even when widths or interactions match.
export function hostActivity(visits?: HostVisit[]) {
  if (!visits?.length) return []
  const many = new Set(visits.map((v) => v.check)).size > 1
  return visits.map(({ check, width, observed }) => ({
    title: (many ? check.replaceAll("-", " ") + " · " : "") + width + " px",
    calls: observed.length ? observed.map((s) => s.label) : ["No calls to the simulated host were recorded."],
  }))
}

export function hostNotes(visits?: HostVisit[]) {
  return hostActivity(visits).map(({ title, calls }) => title + " · " + calls.join(" "))
}
