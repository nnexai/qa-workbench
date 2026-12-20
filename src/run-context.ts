import type { Run } from "./model.ts"
import type { Blocker, SkillKind } from "./skill-spec.ts"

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
