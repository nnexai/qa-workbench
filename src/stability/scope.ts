import { InputError } from "../model.ts"
import { previewVerification, savedIdentity, type Input, type Subject } from "../verify/plan.ts"
import type { Release } from "../verify/release-guard.ts"
import { record } from "../verify/records.ts"
import { repeatRequest, savedSelection } from "../verify/repeat.ts"
import { hash } from "../work/projects.ts"

export { runLimit } from "./types.ts"
const executionLimit = 100

export type Request = { environment: string; tests?: string[]; title?: string; release?: Release }
type Site = Extract<Subject, { kind: "environment"; plan: unknown }>
export type SeriesPlan = Awaited<ReturnType<typeof planSeries>>

const verification = ({ environment, tests, title, release }: Request) => ({
  format: "qa.verify/v1" as const,
  environment,
  tests,
  title,
  release,
})

// The saved definitions, host and release settings. A title or the way the
// same tests were selected does not make a different scope. An expected build
// does, because results from two builds cannot contradict each other.
function scopeKey(environment: string, identity: string, release?: Pick<Release, "expected">) {
  return JSON.stringify([environment, identity, release?.expected ?? null])
}

// Every test has to be able to supply an answer in every measurement. An
// ordinary verification may run around a blocked test. A series must not.
function blockers(subject: Subject, runs: number) {
  if ("blocked" in subject) return [subject.blocked]
  const { plan } = subject as Site
  const found = plan.tests.flatMap((t) => {
    if (t.account) return [t.name + " · Signed-in tests are not supported here. Choose guest tests."]
    if (t.status === "ready") return []
    const reason =
      t.status === "separate"
        ? "This test submits data and cannot be repeated."
        : t.status === "agent"
          ? "This test needs a model and cannot be repeated exactly."
          : "This test is not ready."
    return [t.name + " · " + (t.reason ?? reason)]
  })
  if (!plan.tests.length) found.push("No saved tests in this selection.")
  if (!plan.selected && plan.unreadable)
    found.push("Some saved tests are unreadable. Run qa doctor or name the tests to measure.")
  if (plan.tests.length * runs > executionLimit)
    found.push("Choose at most " + Math.floor(executionLimit / runs) + " tests for " + runs + " runs.")
  return found
}

export async function planSeries(request: Request, runs: number) {
  const preview = await previewVerification(verification(request))
  const subject = preview.subjects[0]!
  const site = "blocked" in subject ? undefined : (subject as Site)
  const blocked = blockers(subject, runs)
  return {
    format: "qa.stability.plan/v1" as const,
    title: preview.title,
    // The number of runs is part of what the caller reviews.
    stamp: hash(JSON.stringify(["qa.stability/v1", runs, preview.stamp])),
    verification: preview.stamp,
    ready: !blocked.length,
    blockers: blocked,
    environment: request.environment,
    host: site?.plan.host,
    release: request.release,
    runs,
    executions: runs * (site?.plan.tests.length ?? 0),
    tests: (site?.plan.tests ?? []).map(({ name, status, widths, endpoints }) => ({
      name,
      status,
      widths,
      endpoints,
    })),
    scope: site && scopeKey(request.environment, savedIdentity(site.plan, site.release), request.release),
  }
}
export { verification as verificationInput }

function savedScope(input: Input, identity?: string) {
  if (!input.environment || !identity)
    throw new InputError("Choose reports of a website environment whose tests were ready to run.")
  return { input: input as Input & { environment: string }, key: scopeKey(input.environment, identity, input.release) }
}

/** Read the scope of a finished report. The saved selection is checked against its digest. */
export function reportScope(id: string) {
  const { input, history } = repeatRequest(id)
  return savedScope(input, history.links[0]?.identity)
}

/** Read what a report set out to measure, even if it never finished. */
export function startedScope(id: string) {
  const { progress, selection } = record(id)
  const { input, bindings } = savedSelection(id, progress.stamp, selection)
  return savedScope(input, bindings[0]?.identity)
}
