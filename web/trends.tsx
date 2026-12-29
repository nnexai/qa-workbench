import { useState, useEffect } from "preact/hooks"
import { ReviewStats } from "./evaluation.tsx"
import type { Listing, RunMode } from "../src/model.ts"
import type { aggregate } from "../src/metrics.ts"
import { widthLabel } from "../src/scopes.ts"
import { count, usageLabel } from "./agent-work.tsx"
import { api, displayDate, duration, Icon, message, Notice, targetLabel, findingLink, type Open } from "./ui.tsx"

type Stats = ReturnType<typeof aggregate>
const kinds = {
  failure: "Failed check",
  review: "Review",
  incomplete: "Missing evidence",
  blocked: "Blocked request",
}
const modes: Record<RunMode, string> = {
  checks: "Local checks",
  agent: "Agent tests",
  recording: "Recorded tests",
  retest: "Agent rechecks",
}

const changes = { newFailure: "Failed after a pass", stillFailing: "Failed again", unverified: "Needs verification" }
const readings = {
  fail: "Failed",
  pass: "Passed",
  review: "Review needed",
  inconclusive: "Inconclusive",
  blocked: "Blocked",
  interrupted: "Interrupted",
  differentData: "Different data",
  missing: "No reading",
}

function FollowUp({ items }: { items: Stats["followUp"] }) {
  const [all, show] = useState(false)
  if (!items.length) return null
  return (
    <section aria-label="Checks to follow up">
      <h3>Checks to follow up · {items.length}</h3>
      <p class="helper">
        Each pair compares the latest attempt with the previous pass or failure for the same plan,
        required check and width. Open either result to inspect the evidence.
      </p>
      {items.slice(0, all ? undefined : 4).map(({ target, title, width, change, latest, earlier }) => (
        <div class="trend-mode" key={latest.id + earlier.ref}>
          <div>
            <strong>
              <span class={change === "unverified" ? "delta" : "delta " + change}>{changes[change]}</span> · {title}
            </strong>
            <small>{targetLabel(target)} · {widthLabel(width)} · {displayDate(latest.started)}</small>
          </div>
          <div class="row wrap" style={{ columnGap: 16 }}>
            <a class="link" href={latest.ref ? findingLink(latest.id, latest.ref) : "#runs/" + latest.id}>
              Latest · {readings[latest.status]}
              <span class="sr-only"> · {title} · {widthLabel(width)} · {displayDate(latest.started)}</span>
            </a>
            <a class="link" href={findingLink(earlier.id, earlier.ref)}>
              Earlier · {readings[earlier.status]}
              <span class="sr-only"> · {title} · {widthLabel(width)} · {displayDate(earlier.started)}</span>
            </a>
          </div>
        </div>
      ))}
      {items.length > 4 && (
        <button class="link" onClick={() => show(!all)}>
          {all ? "Show fewer checks" : "Show all " + items.length + " checks"}
        </button>
      )}
    </section>
  )
}

function Summary({ data, path }: { data: Stats; path: string }) {
  const [all, more] = useState(false)
  const flags = data.signals
  return (
    <div class="trend-body">
      <div class="trend-facts">
        <div>
          <small>Complete coverage</small>
          <strong>
            {data.fullCoverage} of {data.samples} runs
          </strong>
        </div>
        <div>
          <small>Median time</small>
          <strong>{duration(data.durationMs.p50 ?? 0)}</strong>
        </div>
        <div>
          <small>{count(data.usage.calls, "model call")}</small>
          <strong>{usageLabel(data.usage)}</strong>
        </div>
      </div>
      <FollowUp items={data.followUp} />
      {flags.length > 0 && (
        <section>
          <h3>Seen more than once</h3>
          <p class="helper">
            Historical matches by environment and title or request path. Each run counts once.
            Some may already be resolved.
          </p>
          {flags.slice(0, all ? undefined : 4).map(({ title, target, kind, sources }) => (
            <a
              class="trend-signal"
              key={JSON.stringify([title, target, kind])}
              href={findingLink(sources[0]!.id, sources[0]!.refs[0]!)}
            >
              <div>
                <strong>{title}</strong>
                <small>
                  {targetLabel(target)} · {kinds[kind]} · Last seen {displayDate(sources[0]!.started)}
                </small>
              </div>
              <span class="row">
                {count(sources.length, "run")} <Icon name="right" size={14} />
              </span>
            </a>
          ))}
          {flags.length > 4 && (
            <button class="link" onClick={() => more(!all)}>
              {all ? "Show fewer" : "Show all " + flags.length}
            </button>
          )}
        </section>
      )}
      <section>
        <h3>Timing and usage</h3>
        {data.byMode.map((row) => (
          <div key={row.mode} class="trend-mode">
            <div>
              <strong>{modes[row.mode]}</strong>
              <small>
                {count(row.samples, "run")} · {duration(row.durationMs.p50 ?? 0)} median
              </small>
            </div>
            <span>{usageLabel(row.usage)}</span>
          </div>
        ))}
        {(!!data.withNetworkBlocks || !!data.withToolErrors || !!data.withRetries) && (
          <p class="helper">
            {[
              data.withNetworkBlocks && count(data.withNetworkBlocks, "run") + " with blocked requests",
              data.withToolErrors && count(data.withToolErrors, "run") + " with tool errors",
              data.withRetries && count(data.withRetries, "run") + " with retries",
            ]
              .filter(Boolean)
              .join(" · ")}
            . Some recovered during the test.
          </p>
        )}
      </section>
      <div class="row spread wrap">
        <small>
          Based on the last {count(data.samples, "completed run")} in this collection. Includes planning
          attached to these runs.
        </small>
        <a class="link" href={"/api/" + path} download="metrics.json">
          <Icon name="export" size={14} /> Download metrics
        </a>
      </div>
    </div>
  )
}

export function Trends({ id, runs, open }: { id: string; runs: Listing[]; open: Open }) {
  const [expanded, show] = useState(false)
  const [stats, set] = useState<Stats>()
  const [error, setError] = useState("")
  const recent = runs.filter((r) => r.ended).slice(0, 30)
  const hash = recent.map((r) => r.id + (r.mark?.correction ? "-withdrawn" : "")).join(",")
  const path = "collections/" + id + "/metrics.json"
  useEffect(() => {
    set(undefined)
    setError("")
    if (!expanded || !hash) return
    const c = new AbortController()
    void api<Stats>(path, undefined, c.signal)
      .then((result) => {
        if (!c.signal.aborted) set(result)
      })
      .catch((e) => {
        if (!c.signal.aborted) setError(message(e))
      })
    return () => c.abort()
  }, [expanded, hash, path])
  if (!recent.length) return null
  const summary = (
    [
      ["fail", "failed"],
      ["inconclusive", "incomplete"],
      ["review", "for review"],
      ["pass", "passed"],
      ["cancelled", "cancelled"],
    ] as const
  )
    .flatMap(([v, label]) => {
      const n = recent.filter((r) => r.verdict === v).length
      return n ? [n + " " + label] : []
    })
    .join(" · ")
  return (
    <details class="group-panel trends" onToggle={(e) => show(e.currentTarget.open)}>
      <summary>
        <span>Run insights</span> <small>{summary}</small>
      </summary>
      {expanded &&
        (error ? (
          <Notice kind="error">{error}</Notice>
        ) : stats ? (
          <>
            <Summary data={stats} path={path} />
            <ReviewStats collection={id} runs={runs} open={open} />
          </>
        ) : (
          <p role="status">Reading recent runs…</p>
        ))}
    </details>
  )
}
