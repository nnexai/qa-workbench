import { useEffect, useState } from "preact/hooks"
import type { Catalog } from "../src/model.ts"
import type { BatchReadiness } from "../src/batch.ts"
import { requirementExcerpt, testOutcomes } from "../src/overview.ts"
import { count, usageLabel } from "./agent-work.tsx"
import {
  api,
  Badge,
  displayDate,
  duration,
  statuses,
  Icon,
  message,
  Modal,
  Notice,
  targetLabel,
  type Refresh,
} from "./ui.tsx"

type Props = { data: Catalog; group: Catalog["collections"][number]; refresh: Refresh }
export function StartBatch({
  data,
  group,
  refresh,
  close,
  mode,
  review,
}: Props & { close: () => void; mode: "batch" | "recheck" | "remaining"; review: (name: string) => void }) {
  const recheck = mode === "recheck"
  const remaining = mode === "remaining"
  // Freeze the list shown for approval. The server verifies both membership
  // and saved test revisions again before opening the first page.
  const [revision] = useState(group.revision)
  const [choices] = useState(() =>
    group.status.tests.flatMap(({ name, latest, needsAttention }) => {
      if ((recheck && !needsAttention) || (remaining && latest?.verdict === "pass")) return []
      const t = data.cases.find((c) => c.name === name)
      if (!t) return []
      const { request: req } = t
      const site = data.environments.find((e) => e.name === req.target)
      return [
        {
          ...t,
          latest,
          models: !!(req.agentPlan || req.usePi || req.checks?.includes("agent")),
          separate:
            t.requiresCommit || site?.checks.some((c) => req.checks?.includes(c.id) && c.effect === "commit"),
        },
      ]
    }),
  )
  const [ids, set] = useState(() => choices.filter((t) => !t.separate && !t.models).map((t) => t.name))
  const [checked, check] = useState<Map<string, BatchReadiness>>()
  const [busy, waiting] = useState(false)
  const [error, setError] = useState("")
  useEffect(() => {
    const controller = new AbortController()
    const input = { id: group.id, revision, remaining }
    void api<{ tests: BatchReadiness[] }>("batch/preview", input, controller.signal)
      .then(({ tests }) => {
        if (controller.signal.aborted) return
        const byName = new Map(tests.map((t) => [t.name, t]))
        const changed = choices.some((t) => {
          const current = byName.get(t.name)
          return t.updated !== current?.updated || (remaining && current?.before?.run !== t.latest?.id)
        })
        if (changed) throw new Error("A test or prior result changed. Reopen the collection to review it.")
        set(choices.filter((t) => byName.get(t.name)?.status === "ready").map((t) => t.name))
        check(byName)
      })
      .catch((e) => {
        if (!controller.signal.aborted) setError(message(e))
      })
    return () => controller.abort()
  }, [])
  const reviewable = choices.filter((t) => {
    const status = checked?.get(t.name)?.status
    return status === "review" || status === "withdrawn"
  })
  const unavailable = [...(checked?.values() ?? [])].filter((t) => t.status === "unavailable")
  const selected = choices.filter((t) => ids.includes(t.name))
  const eligible = choices.some((t) => {
    const status = checked?.get(t.name)?.status
    return status === "ready" || status === "agent"
  })
  const allowModels = selected.some((t) => t.models)
  async function begin() {
    waiting(true)
    try {
      const tests = selected.map(({ name, updated, latest }) => ({
        name,
        updated,
        previous: recheck || remaining ? latest?.id : undefined,
      }))
      await api("batch", { id: group.id, revision, tests, allowModels, recheck, remaining })
      await refresh()
      close()
    } catch (e) {
      setError(message(e))
    } finally {
      waiting(false)
    }
  }
  const title = remaining ? "Run remaining tests" : recheck ? "Recheck saved tests" : "Run saved tests"
  return (
    <Modal title={title} onClose={close}>
      <div class="modal-body">
        <p>
          {remaining
            ? "Run untested plans and recheck unresolved results. Current passes in this collection stay untouched."
            : recheck
              ? "Only tests that failed, need review or were inconclusive appear here. Each new result will link to its previous run in this collection."
              : "Run the selected tests in order. A failure keeps the remaining tests in the queue. Stopping a run also stops the queue."}
        </p>
        <div class="pick-list">
          {choices
            .filter((t) => !reviewable.includes(t))
            .map((t) => (
              <label key={t.name}>
                <input
                  type="checkbox"
                  checked={ids.includes(t.name)}
                  disabled={busy || !checked || t.separate || checked.get(t.name)?.status === "separate"}
                  onChange={(e) =>
                    set(e.currentTarget.checked ? [...ids, t.name] : ids.filter((id) => id !== t.name))
                  }
                />
                <span>
                  {t.name} · {targetLabel(t.request.target)}
                  <small>{requirementExcerpt(t.request.goal)}</small>
                  <small>
                    {t.latest ? <>{statuses[t.latest.verdict]} · </> : remaining && "Untested · "}
                    {t.separate || checked?.get(t.name)?.status === "separate"
                      ? "Run separately with submission approval"
                      : t.models
                        ? "Agent test · may incur charges"
                        : "No model calls"}
                    {t.request.account && " · Account " + t.request.account}
                  </small>
                  {checked?.get(t.name)?.simulated && <small class="simulated-batch">Simulated setup</small>}
                </span>
              </label>
            ))}
        </div>
        {!checked && !error && <p role="status">Checking saved plans…</p>}
        {unavailable.length > 0 && (
          <Notice kind="warn">Unavailable tests are excluded. {unavailable.map((t) => t.name).join(", ")}</Notice>
        )}
        {!!reviewable.length && (
          <div class="needs-review">
            <strong>Review before running</strong>
            <p>These tests are excluded from this run.</p>
            {reviewable.map((t) => (
              <div key={t.name}>
                <b>
                  {t.name} · {targetLabel(t.request.target)}
                </b>
                <small>{checked?.get(t.name)?.reason}</small>
                {checked?.get(t.name)?.withdrawn ? (
                  <a class="link" href={"#runs/" + checked.get(t.name)?.withdrawn}>
                    View withdrawn result<span class="sr-only"> for {t.name}</span>
                  </a>
                ) : (
                  <button type="button" class="link" disabled={busy} onClick={() => review(t.name)}>
                    Review plan<span class="sr-only"> for {t.name}</span>
                  </button>
                )}
              </div>
            ))}
          </div>
        )}
        {allowModels && (
          <Notice>
            Selected agent tests can send the request and visible page content to your configured provider.
          </Notice>
        )}
        {error && <Notice kind="error">{error}</Notice>}
        <div class="footer">
          <button class="btn" onClick={close}>
            Cancel
          </button>
          <button
            class="btn primary"
            disabled={!checked || !selected.length || busy || !!data.active}
            onClick={begin}
          >
            <Icon name="play" size={15} />
            {busy
              ? "Starting…"
              : checked && !eligible
                ? "No eligible tests"
                : selected.length
                  ? "Start " + count(selected.length, "test")
                  : "Select tests"}
          </button>
        </div>
      </div>
    </Modal>
  )
}

export function BatchProgress({ group, refresh, data }: Props) {
  const b = group.batch
  const [err, setErr] = useState("")
  const live = !!b && !b.ended && !b.error
  useEffect(() => {
    if (!live) return
    const timer = setInterval(() => {
      if (!document.hidden) void refresh()
    }, 900)
    return () => clearInterval(timer)
  }, [live, refresh])
  if (!b) return null
  const done = b.items.filter((t) => t.verdict && t.verdict !== "running").length
  const results = b.items.map((t) => {
    const run = data.runs.find((r) => r.id === t.run)
    const withdrawn = !!run?.mark?.correction
    const stale = !!t.run && group.status.tests.some((s) => s.name === t.test && s.stale?.id === t.run)
    return { ...t, behavior: t.behavior ?? run?.behavior, withdrawn, stale }
  })
  const eligible = results.filter((t) => !t.withdrawn && !t.stale)
  const passed = eligible.filter((t) => t.verdict === "pass").length
  const withdrawn = results.filter((t) => t.withdrawn).length
  const stale = results.filter((t) => t.stale).length
  const outcomes = [testOutcomes(eligible), withdrawn && withdrawn + " withdrawn", stale && stale + " outdated"]
    .filter(Boolean)
    .join(" · ")
  const summary = live
    ? `${done} of ${b.items.length} complete`
    : b.cancelled
      ? "Batch stopped"
      : b.error
        ? "Batch interrupted"
        : passed === b.items.length
          ? `${passed} of ${b.items.length} passed`
          : (outcomes || `${done} of ${b.items.length} complete`)
  async function stop() {
    try {
      await api("stop-batch", { id: b!.id })
      await refresh()
    } catch (e) {
      setErr(message(e))
    }
  }
  const heading = b.remaining
    ? ["Running remaining tests", "Last run of remaining tests"]
    : b.recheck
      ? ["Rechecking tests", "Latest recheck"]
      : ["Running tests", "Latest batch"]
  return (
    <section class="batch-progress">
      <div class="row wrap spread">
        <h3>{heading[live ? 0 : 1]}</h3>
        <div class="row wrap">
          <span role="status">{summary}</span>
          {live ? (
            <button class="btn small" onClick={stop}>
              <Icon name="stop" size={14} />
              Stop batch
            </button>
          ) : (
            <time class="muted">{displayDate(b.started)}</time>
          )}
        </div>
      </div>
      {err && <Notice kind="error">{err}</Notice>}
      {b.error && <Notice kind="error">{b.error}</Notice>}
      {b.ended && b.usage && (
        <p class="batch-usage">
          {duration(Date.parse(b.ended) - Date.parse(b.started))} ·{" "}
          {b.usageIncomplete && !b.usage.calls
            ? "Usage incomplete"
            : usageLabel(b.usage) + (b.usageIncomplete ? " · Partial" : "")}
        </p>
      )}
      <details
        class="batch-results"
        key={b.id}
        open={live || b.items.length <= 2 || !!b.error || !!b.cancelled}
      >
        <summary>Results by test</summary>
        <div class="batch-links">
          {results.map((t) => {
            const linked = !!t.run && group.runs.includes(t.run)
            const content = (
              <>
                {t.withdrawn || t.stale ? (
                  <span>{t.withdrawn ? "Withdrawn" : "Earlier setup"}</span>
                ) : t.verdict ? (
                  <Badge value={t.verdict} />
                ) : (
                  <span class="muted">{live ? "Waiting" : "Not run"}</span>
                )}{" "}
                {t.test}
                {!t.withdrawn && !t.stale && t.verdict === "review" && t.behavior === "pass" && " · Quality only"}
              </>
            )
            const now = linked ? (
              <a key={t.test} href={"#runs/" + t.run}>
                {content}
                <Icon name="right" size={13} />
              </a>
            ) : (
              <span key={t.test}>{content}</span>
            )
            if (!t.before || !group.runs.includes(t.before.run)) return now
            return (
              <div key={t.test} class="batch-pair">
                <a
                  class="link"
                  href={"#runs/" + t.before.run}
                  aria-label={t.test + " before · " + statuses[t.before.verdict]}
                >
                  Before · {statuses[t.before.verdict]}
                </a>
                <Icon name="right" size={14} />
                {now}
              </div>
            )
          })}
        </div>
      </details>
      {b.skipped.map((t) => (
        <p key={t.name}>
          {t.name} skipped. {t.reason}
        </p>
      ))}
    </section>
  )
}
