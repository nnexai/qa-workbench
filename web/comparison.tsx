import { widthLabel } from "../src/scopes.ts"
import { useEffect, useState } from "preact/hooks"
import type { changeSummary } from "../src/insights.ts"
import type { Run } from "../src/model.ts"
import { recheckLabels, recheckSummary, sampleExplanation } from "../src/recheck.ts"
import { wordingLabels } from "../src/results.ts"
import { count } from "./agent-work.tsx"
import { api, Icon, findingLink, statuses } from "./ui.tsx"

type ComparisonData = NonNullable<ReturnType<typeof changeSummary>>
type Reading = NonNullable<ComparisonData["evidence"]>[number]["before"]

function reading(side: "Before" | "Now", runId: string, ref: string | undefined, data: Reading) {
  if (!data || !ref)
    return (
      <div>
        <b>{side}</b> · No matching measurement
      </div>
    )
  return (
    <div>
      <a class="link" href={findingLink(runId, ref)}>
        {side} · {statuses[data.status]}
      </a>
      {data.review && <span> · {wordingLabels[data.review]}</span>}
      <p>{data.actual}</p>
    </div>
  )
}

export function Comparison({
  r,
  select,
  visual,
}: {
  r: Run
  select: (id: string) => void
  visual?: () => void
}) {
  const [comparison, set] = useState<ComparisonData>()
  useEffect(() => {
    set(undefined)
    if (!r.ended || !r.baseline) return
    let stale = false
    api("runs/" + r.id + "/comparison")
      .then((result) => {
        if (!stale) set(result)
      })
      .catch(() => {})
    return () => {
      stale = true
    }
  }, [r.id, r.ended, r.baseline])
  if (!comparison?.recheck) return null
  const { previous, id, durationDeltaMs, tokenDelta, usdDelta, estimated, recheck, evidence } = comparison
  const { items, unmatched: moved, dataChanged } = recheck
  const summary =
    recheckSummary(items) || (dataChanged ? "Different data" : moved ? "Different checks" : "Same outcomes")
  return (
    <details class={"comparison" + (items.length ? " recheck" : "")}>
      <summary>
        {r.previous === id ? "Recheck" : "Previous run"} · {summary}
      </summary>
      {dataChanged && (
        <p>
          The browser used different saved data. Earlier failures still need verification with the original
          inputs.
        </p>
      )}
      {items.length > 0 && (
        <ul class="recheck-items">
          {items.map((item, index) => {
            const pair = evidence?.[index]
            return (
              <li key={item.change + "-" + index}>
                <div class="row wrap spread">
                  <strong class={"delta " + item.change}>{recheckLabels[item.change]}</strong>
                  <span>{widthLabel(item.width)}</span>
                </div>
                <b>{item.title}</b>
                <div class="recheck-readings">
                  {!item.beforeRef && sampleExplanation(item.change) ? (
                    <div>
                      <b>Before</b>
                      <p>{sampleExplanation(item.change)}</p>
                    </div>
                  ) : (
                    reading("Before", id, item.beforeRef, pair?.before)
                  )}
                  {!item.afterRef && sampleExplanation(item.change) ? (
                    <div>
                      <b>Now</b>
                      <p>{sampleExplanation(item.change)}</p>
                    </div>
                  ) : (
                    reading("Now", r.id, item.afterRef, pair?.after)
                  )}
                </div>
              </li>
            )
          })}
        </ul>
      )}
      <div>
        Earlier result · {statuses[previous]} ·{" "}
        {Math.abs(durationDeltaMs) < 50
          ? "Same duration"
          : (Math.abs(durationDeltaMs) / 1000).toFixed(1) +
            " seconds " +
            (durationDeltaMs < 0 ? "faster" : "slower")}
        {!!tokenDelta &&
          " · " +
            Math.abs(tokenDelta).toLocaleString("en-US") +
            (tokenDelta < 0 ? " fewer tokens" : " more tokens")}
        {!!usdDelta &&
          " · " +
            (estimated ? "Est. " : "") +
            "$" +
            Math.abs(usdDelta).toFixed(3) +
            (usdDelta < 0 ? " less" : " more")}
        {moved > 0 && (
          <p>{count(moved, "observation")} could not be matched by check, expectation and screen width.</p>
        )}
      </div>
      <div class="row wrap">
        {visual && (
          <button class="link" onClick={visual}>
            <Icon name="image" size={14} />
            Compare screenshots
          </button>
        )}
        <button class="link" onClick={() => select(id)}>
          Open previous run <Icon name="arrow" size={14} />
        </button>
      </div>
    </details>
  )
}
