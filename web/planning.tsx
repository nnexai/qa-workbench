import { useEffect, useState } from "preact/hooks"
import type { Preparation } from "../src/preparation.ts"
import { requirementTitle } from "../src/overview.ts"
import { api, Icon, Mark, message, Notice, duration, targetLabel, type Open, type Refresh } from "./ui.tsx"
import { usageLabel } from "./agent-work.tsx"

export function Planning({
  id,
  open,
  refresh,
  select,
}: {
  id: string
  open: Open
  refresh: Refresh
  select: (id: string) => void
}) {
  const [job, setJob] = useState<Preparation>()
  const [error, setError] = useState("")
  const [clock, now] = useState(Date.now())
  const [stopping, stop] = useState(false)
  useEffect(() => {
    const controller = new AbortController()
    let timer: number | undefined
    async function check() {
      try {
        const result = await api<Preparation>("preparations/" + id, undefined, controller.signal)
        if (controller.signal.aborted) return
        setJob(result)
        now(Date.now())
        if (result.run) {
          location.replace("#runs/" + result.run)
          void refresh()
          return
        }
        if (result.ended) {
          void refresh()
          return
        }
        timer = window.setTimeout(check, 900)
      } catch (e) {
        if (!controller.signal.aborted) setError(message(e))
      }
    }
    void check()
    return () => {
      controller.abort()
      clearTimeout(timer)
    }
  }, [id])
  const stage = job?.stage
  async function cancel() {
    stop(true)
    try {
      await api("stop-planning", { id })
      const result = await api<Preparation>("preparations/" + id)
      setJob(result)
      void refresh()
    } catch (e) {
      setError(message(e))
    } finally {
      stop(false)
    }
  }
  const elapsed = job ? duration((job.ended ?? clock) - job.started) : ""
  return (
    <section class="page preparation">
      <a class="link" href="#runs">
        <Icon name="back" size={15} />
        All results
      </a>
      {!!error && <Notice kind="error">{error}</Notice>}
      {job && (
        <div class="card">
          <div class="row wrap spread">
            <div class="row wrap">
              <Mark
                value={
                  stage === "failed"
                    ? "inconclusive"
                    : stage === "cancelled"
                      ? "cancelled"
                      : stage === "review" || stage === "setup"
                        ? "review"
                        : "running"
                }
              />
              <strong>
                {stage === "setup"
                  ? "Test setup needed"
                  : stage === "review"
                    ? "Plan ready"
                    : stage === "cancelled"
                      ? "Planning cancelled"
                      : stage === "failed"
                        ? "Couldn’t prepare this test"
                        : "Preparing test"}
              </strong>
              <span class="muted">{elapsed}</span>
            </div>
            {!!job.usage?.calls && <span class="muted">{usageLabel(job.usage)}</span>}
          </div>
          <h1>{requirementTitle(job.request.goal)}</h1>
          <p class="row wrap">
            <Icon name="globe" size={15} />
            {targetLabel(job.request.target)}
            {!!job.request.widths?.length && " · " + job.request.widths.join(" / ") + " px"}
          </p>
          {job.verifyAs && !job.run && stage !== "cancelled" && (
            <p>
              Save and verify is on. A finished run is saved as <b>{job.verifyAs}</b> and replayed once.
            </p>
          )}
          {!job.ended && (
            <div class="prep-now" role="status">
              <b>{stage === "inspecting" ? "Inspecting the starting page" : "Planning acceptance checks"}</b>
              <p>
                You can browse other results or refresh this page. The test starts automatically once the plan
                covers the requirement.
              </p>
            </div>
          )}
          {job.error && <Notice kind={stage === "setup" ? "warn" : "error"}>{job.error}</Notice>}
          {stage === "review" && (
            <Notice>
              {job.preview?.plan.pendingSimulation
                ? "This plan proposes a simulated setup. Review what it would supply before running."
                : job.preview?.plan.coverageGaps.length
                  ? "Some requirements need review before the test can start."
                  : "Another test is running. Start this plan when it finishes."}
            </Notice>
          )}
          {!!job.activity.length && (
            <ul class="prep-events">
              {job.activity.map((a, i) => (
                <li key={i}>
                  <time>+{duration(Math.max(0, a.at - job.started))}</time>
                  <span>{a.description}</span>
                </li>
              ))}
            </ul>
          )}
          <div class="row wrap">
            {job.preview && (
              <button
                class="btn primary"
                onClick={() =>
                  open({
                    input: job.request,
                    preview: job.preview,
                    verifyAs: job.verifyAs,
                    collections: job.collections,
                    inputKeys: job.inputKeys,
                  })
                }
              >
                Review plan
              </button>
            )}
            {(!job.ended || job.preview) && (
              <button class="btn" disabled={stopping} onClick={cancel}>
                <Icon name="stop" size={14} />
                {stopping ? "Stopping…" : job.preview ? "Discard plan" : "Stop planning"}
              </button>
            )}
            {job.ended && !job.run && (
              <button
                class={stage === "setup" ? "btn primary" : "btn"}
                onClick={() =>
                  open({
                    input: job.request,
                    describe: true,
                    configureSetup: stage === "setup",
                    verifyAs: job.verifyAs,
                    collections: job.collections,
                    inputKeys: job.inputKeys,
                  })
                }
              >
                <Icon name="edit" size={14} />
                {stage === "setup" ? "Open test setup" : "Edit request"}
              </button>
            )}
            {job.run && (
              <button class="btn" onClick={() => select(job.run!)}>
                View run
              </button>
            )}
          </div>
        </div>
      )}
    </section>
  )
}
