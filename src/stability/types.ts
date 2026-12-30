import type { Verification } from "../verify/result.ts"
import type { Release, ReleaseSample } from "../verify/release-guard.ts"

export const runLimit = { min: 2, max: 5 }

export type Verdict = Verification["verdict"]
export type Status = "pass" | "fail" | "review" | "inconclusive" | "cancelled" | "missing"
export type Finding = "stable" | "failing" | "review" | "unstable" | "unconfirmed"

export type Reading = {
  measurement: number
  status: "pass" | "fail" | "review" | "inconclusive" | "absent"
  actual?: string
  http?: number
  ms?: number
}
// One check at one width. Only checks with something other than a pass in at
// least one measurement are listed.
export type CheckReadings = {
  ref: string
  title: string
  width?: number
  kind: "browser" | "http"
  differs: boolean
  readings: Reading[]
}
export type TestResult = {
  measurement: number
  status: Status
  run?: string
  recorded?: string
  reason?: string
}
export type TestAgreement = {
  name: string
  agreement: "same" | "contradictory" | "incomplete"
  outcome?: "pass" | "fail" | "review"
  counts: Record<Status, number>
  results: TestResult[]
  checks: CheckReadings[]
  moreChecks?: number
  next: string[]
}
export type Measurement = {
  number: number
  state: "finished" | "running" | "interrupted" | "unavailable" | "not-run"
  verdict: Verdict
  recorded?: Verdict
  id?: string
  view?: string
  started?: string
  ended?: string
  release?: { before: ReleaseSample; after?: ReleaseSample }
  issues: string[]
}
export type Outside = { id: string; view: string; started: string; verdict: Verdict | "running" | "interrupted" }
export type Stability = {
  format: "qa.stability/v1"
  title: string
  environment: string
  release?: Release
  finding: Finding
  verdict: Verdict
  ready: boolean
  headline: string
  planned: number
  finished: number
  started?: string
  ended?: string
  measurements: Measurement[]
  tests: TestAgreement[]
  issues: string[]
  // Local reports with exactly this scope that the series does not include.
  outside?: { total: number; failed: number; reports: Outside[] }
  next: string[]
  limits: string[]
  // Recheck the same saved evidence later. This never contacts the site.
  recheck?: string
}
