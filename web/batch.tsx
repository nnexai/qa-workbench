import { useEffect, useState } from "preact/hooks"
import type { Catalog, Collection } from "../src/model.ts"
import { requirementTitle } from "../src/overview.ts"
import { count } from "./agent-work.tsx"
import { api, Badge, displayDate, Icon, message, Modal, Notice, targetLabel, type Refresh } from "./ui.tsx"

type Props = { data: Catalog; group: Collection; refresh: Refresh }
export function StartBatch({ data, group, refresh, close }: Props & { close: () => void }) {
  // Freeze the list shown for approval. The server verifies both membership
  // and saved test revisions again before opening the first page.
  const [revision] = useState(group.revision)
  const [choices] = useState(() =>
    group.tests.flatMap((name) => {
      const t = data.cases.find((c) => c.name === name)
      if (!t) return []
      const { request: req } = t
      const site = data.environments.find((e) => e.name === req.target)
      return [
        {
          ...t,
          models: !!(req.agentPlan || req.usePi || req.checks?.includes("agent")),
          separate:
            t.requiresCommit || site?.checks.some((c) => req.checks?.includes(c.id) && c.effect === "commit"),
        },
      ]
    }),
  )
  const [ids, set] = useState(() => choices.filter((t) => !t.separate && !t.models).map((t) => t.name))
  const [busy, waiting] = useState(false)
  const [error, setError] = useState("")
  const selected = choices.filter((t) => ids.includes(t.name))
  const allowModels = selected.some((t) => t.models)
  async function begin() {
    waiting(true)
    try {
      const tests = selected.map(({ name, updated }) => ({ name, updated }))
      await api("batch", { id: group.id, revision, tests, allowModels })
      await refresh()
      close()
    } catch (e) {
      setError(message(e))
    } finally {
      waiting(false)
    }
  }
  return (
    <Modal title="Run saved tests" onClose={close}>
      <div class="modal-body">
        <p>
          Run the selected tests in order. A failure keeps the remaining tests in the queue. Stopping a run
          also stops the queue.
        </p>
        <div class="pick-list">
          {choices.map((t) => (
            <label key={t.name}>
              <input
                type="checkbox"
                checked={ids.includes(t.name)}
                disabled={busy || t.separate}
                onChange={(e) =>
                  set(e.currentTarget.checked ? [...ids, t.name] : ids.filter((id) => id !== t.name))
                }
              />
              <span>
                {t.name} · {targetLabel(t.request.target)}
                <small>{requirementTitle(t.request.goal)}</small>
                <small>
                  {t.separate
                    ? "Run separately with submission approval"
                    : t.models
                      ? "Agent test · may incur charges"
                      : "No model calls"}
                  {t.request.account && " · Account " + t.request.account}
                </small>
              </span>
            </label>
          ))}
        </div>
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
          <button class="btn primary" disabled={!selected.length || busy || !!data.active} onClick={begin}>
            <Icon name="play" size={15} />
            {busy ? "Starting…" : "Start " + count(selected.length, "test")}
          </button>
        </div>
      </div>
    </Modal>
  )
}

export function BatchProgress({ group, refresh }: Props) {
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
  const passed = b.items.filter((t) => t.verdict === "pass").length
  const summary = live
    ? `${done} of ${b.items.length} complete`
    : b.cancelled
      ? "Batch stopped"
      : b.error
        ? "Batch interrupted"
        : `${passed} of ${b.items.length} passed`
  async function stop() {
    try {
      await api("stop-batch", { id: b!.id })
      await refresh()
    } catch (e) {
      setErr(message(e))
    }
  }
  return (
    <section class="group-panel batch-progress">
      <div class="row wrap spread">
        <h2>{live ? "Running tests" : "Latest batch"}</h2>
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
      <div class="batch-links">
        {b.items.map((t) => {
          const linked = !!t.run && group.runs.includes(t.run)
          const content = (
            <>
              {t.verdict ? (
                <Badge value={t.verdict} />
              ) : (
                <span class="muted">{live ? "Waiting" : "Not run"}</span>
              )}{" "}
              {t.test}
            </>
          )
          return linked ? (
            <a key={t.test} href={"#runs/" + t.run}>
              {content}
              <Icon name="right" size={13} />
            </a>
          ) : (
            <span key={t.test}>{content}</span>
          )
        })}
      </div>
      {b.skipped.map((t) => (
        <p key={t.name}>
          {t.name} skipped. {t.reason}
        </p>
      ))}
    </section>
  )
}
