import type { Preview } from "../src/verify/plan.ts"
import type { Verification } from "../src/verify/result.ts"
import { windowLimit, windowNotes, windowPlanNotes } from "../src/verify/release-window-notes.ts"
import { Notice } from "./ui.tsx"

/** What a reviewed suite will wait for, and what it leaves open. */
export function WindowPlan({ plan }: { plan: Preview }) {
  if (!plan.releaseWindow) return null
  const { blocked, summary, lines, gaps } = windowPlanNotes(plan.releaseWindow)
  return (
    <section class="release-window" aria-labelledby="release-window-plan">
      <h2 id="release-window-plan">Suite-wide release check</h2>
      {blocked ? <Notice kind="warn">{blocked}</Notice> : <p>{summary}</p>}
      <ul>
        {lines.map((c) => (
          <li key={c.environment}>
            <b>{c.environment}</b>
            <small>{c.text}</small>
            {c.issue && <p class="verify-issue">{c.issue}</p>}
          </li>
        ))}
      </ul>
      {gaps.map((text) => <p class="verify-issue" key={text}>{text}</p>)}
      <p class="muted small">{windowLimit}</p>
    </section>
  )
}

export function WindowResult({ report }: { report: Verification }) {
  const w = windowNotes(report)
  if (!w) return null
  return (
    <section class="work-surface verify-pad release-window" aria-labelledby="release-window-result">
      <div class="row wrap spread">
        <h2 id="release-window-result">Suite-wide release check</h2>
        <span class={"badge " + (w.verified ? "pass" : "inconclusive")}>{w.verified ? "Confirmed" : "Not confirmed"}</span>
      </div>
      <p>{w.headline}</p>
      <ul>
        {w.lines.map((c) => (
          <li key={c.environment}>
            <b>{c.environment} · {c.state}</b>
            <small>{c.expected}</small>
            <small>{c.before}</small>
            <small>{c.after}</small>
          </li>
        ))}
      </ul>
      {w.limits.map((text) => <p class="muted small" key={text}>{text}</p>)}
    </section>
  )
}
