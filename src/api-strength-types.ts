import type { Probe, Request, Row } from "./model.ts"

// Shared by the runner, the CLI and the browser. Keep it free of Node imports.
export const maxProbes = 40
export type Strengths = "caught" | "inconclusive" | "missed"
export type StrengthPlan = {
  format: "qa.api-strength.plan/v1"
  test: string
  updated: string
  environment: string
  host: string
  source: { name: string; title: string }
  request: string
  checks: { id: string; title: string; expected: string }[]
  /** Fields this test names. The response decides which of them can be changed. */
  fields: string[]
  changes: string[]
  stamp: string
}
export type Improvement = {
  /** A gap lets a changed response pass. A sharper check turns inconclusive into fail. */
  kind: "gap" | "sharper"
  expected: string[]
  note?: string
  stops: { change: string; outcome: "caught" | "inconclusive" }[]
  probes: Probe[]
}
export type Strength = {
  format: "qa.api-strength/v1"
  finding: "noticed" | "gaps" | "failing" | "unconfirmed"
  test: string
  updated: string
  environment: string
  host: string
  source: { name: string; title: string }
  read: { at: string; status?: number }
  /** What the unchanged response did. Changes are only tried after a pass. */
  baseline: { id: string; title: string; expected: string; status: Row["status"] }[]
  summary: { changes: number } & Record<Strengths, number>
  changes: { id: string; title: string; outcome: Strengths; checks: string[] }[]
  suggestions: Improvement[]
  /** Missed changes that no available check could be shown to stop. */
  unresolved: string[]
  /** Fields outside the test whose removal it would not notice. Not part of the summary. */
  otherFields: { fields: { id: string; expected: string[] }[]; more: number }
  room: number
  notes: string[]
  limits: string[]
}

/** The checks to start from. An empty list may be valid, so that decision stays with the author. */
export const recommended = (s: Improvement) => s.kind === "gap" && !s.note

/** A copy of the saved request with more checks. The saved test keeps its definition. */
export const strengthened = (request: Request, chosen: Improvement[]): Request => ({
  ...request,
  probes: [...(request.probes ?? []), ...chosen.flatMap((s) => s.probes)],
})
