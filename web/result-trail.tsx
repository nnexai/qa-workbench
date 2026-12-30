import { useEffect, useState } from "preact/hooks"
import type { Listing } from "../src/model.ts"
import type { RunReport } from "../src/verify/records.ts"
import { recorded, state, tone } from "./project-runs.tsx"
import { api, Icon, Mark } from "./ui.tsx"
import { runReport } from "./verify-shared.tsx"

// Say where an open run belongs. A run inside a report leads back to that
// report, because the run alone cannot answer for the whole selection.
export function ResultTrail({ id, run }: { id: string; run?: Listing }) {
  const [found, setFound] = useState<{ id: string; report?: RunReport }>()
  useEffect(() => {
    const request = new AbortController()
    api<RunReport[]>("work/run-reports", undefined, request.signal)
      .then((all) => setFound({ id, report: all.find((r) => r.targets.some((t) => t.runs.includes(id))) }))
      .catch(() => {
        // The run is still readable. Say nothing about a report we could not find.
        if (!request.signal.aborted) setFound(undefined)
      })
    return () => request.abort()
  }, [id, run?.ended])
  const report = found?.id === id ? found.report : undefined
  const target = report?.targets.find((t) => t.runs.includes(id))
  return (
    <div class="result-trail">
      <a class="link" href="#runs"><Icon name="back" size={15} />All results</a>
      {report ? (
        <span class="result-parent">
          <span>One run in</span>
          <a class="link" href={runReport(report.id, report.targets.length > 1 ? target : undefined)}>{report.title}</a>
          <span class={"result-verdict " + tone(report.status)}>
            <Mark value={tone(report.status)} decorative />
            {state(report.status)}{recorded(report.status) && " when recorded"}
          </span>
        </span>
      ) : found?.id === id && (
        <span class="result-parent">Single run. It covers only this check.</span>
      )}
    </div>
  )
}
