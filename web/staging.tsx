import { useState } from "preact/hooks"
import type { AndroidPlan } from "../src/android/registry.ts"
import {
  completeTraffic, firstDevicePort, stageProblem, type StageAssertion, type StageProof, type StageRule, type StagingBinding,
} from "../src/android/staging-spec.ts"
import type { Verdict } from "../src/model.ts"
import type { Preview } from "../src/verify/plan.ts"
import { CleanupAction, useCleanupReview } from "./android-cleanup.tsx"
import { Mark, Notice } from "./ui.tsx"

const host = (origin: string) => new URL(origin).host
const plural = (n: number, label: string) => n + " " + label + (n === 1 ? "" : "s")
const state = ({ pointer, equals }: StageAssertion, verb = " is ") => pointer + verb + equals

/** How a journey reaches a network. An offline journey has no label. */
export const networkLabel = ({ guest, staging }: { guest?: unknown; staging?: { environment: string } }) =>
  staging ? "Staging · " + staging.environment : guest ? "Guest API" : undefined
export const isOffline = (j: Parameters<typeof networkLabel>[0]) => !networkLabel(j)
/** Hidden on purpose, which is different from missing evidence. */
export const screensOff = (s: { android?: { staging?: StageProof } }) =>
  !!s.android?.staging && !s.android.staging.policy.screenshots

export const stagingChanges = (plan?: Preview) =>
  plan?.subjects.flatMap((s): (AndroidPlan & { staging: StagingBinding })[] =>
    s.kind === "android" && "plan" in s && s.plan.staging?.requiresCommit ? [{ ...s.plan, staging: s.plan.staging }] : []) ?? []

/**
 * One approval for one start of one preview. It holds the preview object, so a
 * refreshed review never inherits it, even with an equal stamp. It is kept in
 * memory only and never becomes part of a request that can be saved.
 */
export function useStagingApproval(plan?: Preview) {
  const [approved, setApproved] = useState<Preview>()
  const needed = stagingChanges(plan).length > 0
  const given = needed && approved === plan
  return {
    needed, given,
    ready: !needed || given,
    set: (on: boolean) => setApproved(on ? plan : undefined),
    clear: () => setApproved(undefined),
    /** Use it up. The result goes beside "expect" in the start request. */
    take(): { allowCommit?: true } {
      setApproved(undefined)
      return given ? { allowCommit: true } : {}
    },
  }
}
type Approval = ReturnType<typeof useStagingApproval>

function Rule({ rule: r }: { rule: StageRule }) {
  const facts = [
    r.required ? "Required" : "Optional",
    "up to " + plural(r.limit, "request"),
    r.expectStatus && "expects HTTP " + r.expectStatus + " every time",
    r.query.length && "query: " + r.query.join(", "),
    r.fields.length && (r.body === "json" ? "JSON: " : "form: ") + r.fields.join(", "),
  ].filter(Boolean).join(" · ")
  return (
    <li>
      <b>{r.method}</b>
      <div>
        <code>{r.path}</code>
        <small>{facts}</small>
        {r.bearer && <small class="stage-bearer">May send the app’s Bearer credentials</small>}
      </div>
    </li>
  )
}

function AllowedRoutes({ routes }: { routes: StageRule[] }) {
  const list = <ul>{routes.map((r) => <Rule key={r.method + r.path} rule={r} />)}</ul>
  if (routes.length <= 3) return list
  const posts = routes.filter((r) => r.method === "POST").length
  const credentials = routes.filter((r) => r.bearer).length
  const expected = routes.filter((r) => r.expectStatus).length
  return (
    <details>
      <summary>
        Review {routes.length} routes · {posts ? posts + " POST" : "GET only"}
        {credentials > 0 && " · " + credentials + " with Bearer credentials"}
        {expected > 0 && " · " + expected + " with an expected status"}
      </summary>
      {list}
    </details>
  )
}

/** Everything the phone may reach and what Workbench itself calls. */
export function StagingReview({ staging, discovery = false }: { staging: StagingBinding; discovery?: boolean }) {
  const { environment, origins, policy, requiresCommit } = staging
  const { verify, cleanup } = policy
  return (
    <div class="stage" role="group" aria-label={"Staging access on " + environment}>
      <div class="row wrap spread">
        <b>Staging · {environment}</b>
        <small>{requiresCommit ? discovery ? "Needs approval for each search" : "Needs approval for each run" : "No approval needed"}</small>
      </div>
      <p class="small">The app can make only these requests.</p>
      {origins.map((origin, i) => (
        <div class="stage-site" key={origin}>
          <div class="stage-origin"><b>{origin}</b> <small>Port {firstDevicePort + i} on the phone</small></div>
          <AllowedRoutes routes={policy.routes.filter((r) => (r.origin ?? origins[0]) === origin)} />
        </div>
      ))}
      <dl>
        <div>
          <dt>Backend check</dt>
          <dd>{verify ? <>Workbench reads <code>GET {verify.path}</code> after the steps and expects {state(verify, " to be ")}.</> : "None. Only the app’s screens and requests are checked."}</dd>
        </div>
        <div>
          <dt>Cleanup</dt>
          <dd>{cleanup
            ? <>Workbench sends <code>POST {cleanup.path}</code>, then expects {state(cleanup.verify, " to be ")} at <code>GET {cleanup.verify.path}</code>. Once the app has sent a request, this runs even if the journey fails or is stopped.</>
            : "None registered."}</dd>
        </div>
        <div>
          <dt>Screenshots</dt>
          <dd>{discovery
            ? "Off during discovery. " + (policy.screenshots ? "A separate run of the saved journey will record each screen." : "Off for the saved journey too.")
            : policy.screenshots ? "On. Each step’s screen is saved in the report." : "Off. The report keeps each step’s result without its screen."}</dd>
        </div>
        <div>
          <dt>Data</dt>
          <dd>Use synthetic data only. {discovery ? "Workbench chooses controls locally. It sends nothing to a model." : "The report keeps request counts and omits submitted values and response bodies."}</dd>
        </div>
      </dl>
    </div>
  )
}

/** Keep changes visible by the checkbox even when the full route list is collapsed. */
export function StagingChanges({ name, staging: { origins, policy } }: { name: string; staging: StagingBinding }) {
  return (
    <li>
      <b>{name}</b>
      {policy.routes.filter((r) => r.method === "POST" || r.origin).map((r) => (
        <span key={r.method + r.origin + r.path}>{r.method} {host(r.origin ?? origins[0]!)}{r.path}{r.limit > 1 && " · up to " + r.limit}</span>
      ))}
      {policy.cleanup && <span>POST {host(origins[0]!)}{policy.cleanup.path} · cleanup</span>}
    </li>
  )
}

/** Put this next to the start button, and disable that until approval.ready. */
export function StagingApproval({ plan, approval, disabled }: { plan?: Preview; approval: Approval; disabled: boolean }) {
  const changes = stagingChanges(plan)
  if (!plan || !changes.length) return null
  const cleanup = changes.some((app) => app.staging.policy.cleanup)
  return (
    <section class="stage-approval" aria-label="Staging approval">
      <h3>Approve staging changes</h3>
      <ul>
        {changes.map(({ name, staging }) => <StagingChanges key={name} name={name} staging={staging} />)}
      </ul>
      <label class="verify-option">
        <input type="checkbox" data-approval checked={approval.given} disabled={disabled}
          onChange={(e) => approval.set(e.currentTarget.checked)} />
        <span>
          <b>Allow these {cleanup ? "changes and the cleanup" : "requests"} for one run</b>
          <small>Only for this review, {plan.stamp.slice(0, 10)}. Every run asks again.</small>
        </span>
      </label>
    </section>
  )
}
/** For a start button that can be on screen without the approval above it. */
export const ApprovalHint = ({ approval }: { approval: Approval }) =>
  approval.ready ? null : <p class="muted small">Approve the staging changes above to start.</p>

type Fact = { mark: Verdict; text: string }
function requests(stage: StageProof): Fact {
  const { traffic, blocked, errors, policy } = stage
  const received = traffic.reduce((n, r) => n + r.received, 0)
  const delivered = traffic.reduce((n, r) => n + r.delivered, 0)
  const missing = traffic.filter((r, i) => policy.routes[i]!.required && !r.delivered).length
  const problems = [
    blocked && blocked + " blocked", errors && errors + " failed", missing && plural(missing, "required route") + " not completed",
  ].filter(Boolean)
  return {
    mark: completeTraffic(stage) ? "pass" : "inconclusive",
    text: [received ? delivered + " of " + received + " delivered" : "None sent", ...problems].join(" · "),
  }
}
function backend({ verification, policy: { verify } }: StageProof): Fact {
  const expected = (verb?: string) => (verify ? state(verify, verb) : "")
  return {
    "not requested": { mark: "cancelled" as const, text: "No backend check registered" },
    "not run": { mark: "cancelled" as const, text: "Not run. Every step and request has to succeed first" },
    matched: { mark: "pass" as const, text: "Matched · " + expected() },
    mismatch: { mark: "fail" as const, text: "Did not match. Expected " + expected(" to be ") },
    unavailable: { mark: "inconclusive" as const, text: "The backend state could not be read" },
  }[verification]
}
const cleanups: Record<StageProof["cleanup"], Fact> = {
  "not requested": { mark: "cancelled", text: "None registered" },
  "not needed": { mark: "cancelled", text: "Not needed. The app sent no approved request" },
  pending: { mark: "inconclusive", text: "Not finished" },
  verified: { mark: "pass", text: "Confirmed on the backend" },
  unconfirmed: { mark: "inconclusive", text: "Unconfirmed" },
}

/** What reached staging in one run, what the backend showed and what is left. */
export function StagingOutcome({ stage }: { stage: StageProof }) {
  const { environment, origins, policy, traffic, run, cleanup } = stage
  const facts: [string, Fact][] = [["Requests", requests(stage)], ["Backend check", backend(stage)], ["Cleanup", cleanups[cleanup]]]
  const review = useCleanupReview()
  const problem = stageProblem(stage)
  const outcome = (
    <section class="stage stage-outcome" aria-label={"Staging result on " + environment}>
      <h3>Staging · {environment}</h3>
      <dl>
        {facts.map(([name, { mark, text }]) => (
          <div key={name}><dt>{name}</dt><dd class="stage-fact"><Mark value={mark} decorative /><span>{text}</span></dd></div>
        ))}
      </dl>
      {problem && <Notice kind="warn">{problem}</Notice>}
      {cleanup === "unconfirmed" && (
        <Notice kind="warn">
          <b>Test data may remain on {host(origins[0]!)}.</b> Before repeating this journey, review its cleanup here.
          <CleanupAction run={run} key={run} review={review} />
          <small>Or use a terminal on the computer running Workbench, with the stamp from the first command in the second.</small>
          <code>qa android cleanup {run} --plan</code>
          <code>qa android cleanup {run} --expect STAMP --allow-commit</code>
          <small>This report keeps its original outcome. If the record is unavailable, confirm the result on the backend before running again.</small>
        </Notice>
      )}
      <details>
        <summary>Requests by route</summary>
        <ul>
          {policy.routes.map((r, i) => {
            const { received, delivered } = traffic[i]!
            return (
              <li key={i}>
                <b>{r.method}</b>
                <div>
                  <code>{r.origin ?? origins[0]}{r.path}</code>
                  <small>{received ? delivered + " of " + received + " delivered" : r.required ? "Required, not sent" : "Optional, not sent"}{r.expectStatus && " · expected HTTP " + r.expectStatus} · limit {r.limit}</small>
                </div>
              </li>
            )
          })}
        </ul>
        <p class="muted">Run ID for the backend’s logs · {run}</p>
      </details>
    </section>
  )
  return <>{outcome}{review.dialog}</>
}
