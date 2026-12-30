import type { ChallengePlan } from "../src/verify/challenge.ts"
import type { Challenge } from "../src/verify/challenge-types.ts"
import { challengeLabel, uncovered } from "../src/verify/challenge-notes.ts"

export function FaultPreview({ plan }: { plan: ChallengePlan }) {
  const count = plan.faults.length
  if (!count)
    return (
      <p class="verify-issue">
        No deliberate fault is registered for these checks. This request will need review.
      </p>
    )
  const limit = Math.ceil(plan.faults.reduce((n, f) => n + (f.budget ?? 0), 0) / 60)
  return (
    <details class="fault-review" open={plan.faults.some((f) => f.blocked)}>
      <summary>
        {count} deliberate {count === 1 ? "fault" : "faults"} · up to {limit} extra min
      </summary>
      {plan.faults.map((f) => (
        <p class={f.blocked ? "verify-issue" : ""}>
          <b>{f.check}</b> · {f.title}
          {f.blocked && " · " + f.blocked}
        </p>
      ))}
      {!!plan.uncovered.length && <p class="muted small">{uncovered(plan.uncovered)}</p>}
    </details>
  )
}

const labels = {
  caught: "Caught",
  missed: "Missed",
  different: "Different failure",
  blocked: "Blocked",
  cancelled: "Cancelled",
  inconclusive: "Incomplete",
}
export function FaultResults({ result: c }: { result: Challenge }) {
  const ready = c.faults.length > 0 && c.faults.every((f) => f.state === "caught")
  return (
    <details class={"fault-review" + (ready ? "" : " review")} open={!ready}>
      <summary>{challengeLabel(c)}</summary>
      {c.faults.map((f) => (
        <div class="verify-row">
          <strong>{labels[f.state]}</strong>
          <div>
            <b>{f.title}</b>
            <small>
              {f.check} · {f.reason}
            </small>
            {f.work && (
              <a href={"#projects/" + f.work} class="link small">
                {f.proof ? "Inspect fault evidence" : "View fault trial"}
              </a>
            )}
          </div>
        </div>
      ))}
      {!!c.uncovered.length && <p class="muted small">{uncovered(c.uncovered)}</p>}
    </details>
  )
}
