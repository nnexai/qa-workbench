import { useEffect, useState } from "preact/hooks"
import type { sweep } from "../src/work/sweep.ts"
import { ChangedFiles } from "./changes.tsx"
import { api, Badge, message, Modal, Notice } from "./ui.tsx"

type Sweep = Awaited<ReturnType<typeof sweep>>
const link = (work: string) => "#projects/" + work

export function Updates({ close }: { close: (notice?: string) => void }) {
  const [preview, setPreview] = useState<Sweep>()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState("")
  async function review(expect?: string) {
    setError("")
    setBusy(true)
    try {
      const result = await api<Sweep>("work/sweep", { mode: "updates", plan: !expect, expect })
      if (!expect) setPreview(result)
      else {
        const n = result.items.length
        const open = result.blocked.length + (result.held?.length ?? 0)
        close(
          "Queued " +
            n +
            (n === 1 ? " update." : " updates.") +
            (open ? " Still need attention · " + open : ""),
        )
      }
    } catch (e) {
      setPreview(undefined)
      setError(message(e))
    } finally {
      setBusy(false)
    }
  }
  useEffect(() => {
    void review()
  }, [])
  const count = preview?.plans.length ?? 0
  const attention = (preview?.blocked.length ?? 0) + (preview?.held?.length ?? 0)
  const repairs = preview?.plans.filter((p) => p.repair).length ?? 0
  const cancel = () => {
    if (!busy || !preview) close()
  }
  return (
    <Modal title="Review updates" onClose={cancel}>
      <div class="modal-body project-updates">
        {error && <Notice kind="error">{error}</Notice>}
        {!preview && busy && <p role="status">Checking revisions and earlier evidence…</p>}
        {preview && (
          <>
            <strong>
              {count ? count + (count === 1 ? " run" : " runs") : "No new runs to queue."}
              {" · "}
              {attention}
              {attention === 1 ? " needs attention" : " need attention"}
              {" · "}
              {preview.skipped.length} already measured
            </strong>
            {!!count && (
              <p>
                Each project runs defaults, affected checks and unresolved issues. Requests keep their own
                checks and budget.
              </p>
            )}
            {!!repairs && (
              <p>
                {repairs === 1
                  ? "One earlier fix will be checked again."
                  : repairs + " earlier fixes will be checked again."}{" "}
                If a problem returns, its request reopens.
              </p>
            )}
            {preview.plans.map((p) => (
              <div class="update-scope" key={p.previous ?? p.project}>
                <strong>{p.title}</strong>
                <span>
                  {p.previous ? (
                    <a class="link" href={link(p.previous)}>
                      {p.repair ? "Fixed" : "Request"} · {p.from?.slice(0, 9)}
                    </a>
                  ) : p.anchor ? (
                    <a class="link" href={link(p.anchor.work)}>
                      {p.origin === "baseline" ? "First measurement" : "Verified"} ·{" "}
                      {p.anchor.commit.slice(0, 9)}
                    </a>
                  ) : (
                    "First measurement"
                  )}
                  {" → "}
                  <code>{p.commit.slice(0, 9)}</code>
                  {p.against && " · Reference " + p.against.slice(0, 9)}
                </span>
                {p.origin === "baseline" && (
                  <small>
                    {p.anchor
                      ? "Repeat the original checks with the update."
                      : "Only this initial range is in scope."}
                  </small>
                )}
                <span>
                  {p.project} · {p.checks.join(", ")} · {p.budget}s budget
                </span>
                {p.rechecks && <span>Unresolved checks · {p.rechecks.join(", ")}</span>}
                {p.repair && (
                  <span>
                    <a class="link" href={link(p.repair.failure)}>
                      Earlier failure · {p.repair.commit.slice(0, 9)}
                    </a>
                    {" · "}
                    {p.repair.checks.join(", ")}
                  </span>
                )}
                <ChangedFiles changes={p.changes} />
              </div>
            ))}
            {!!preview.held?.length && <strong>Needs attention on this revision</strong>}
            {preview.held?.map((h) => (
              <div class="update-scope" key={h.work}>
                <span class="row wrap">
                  <Badge value={h.verdict} />
                  <a class="link" href={link(h.work)}>
                    {h.id}
                    {h.origin === "request" ? " request" : ""} · {h.commit.slice(0, 9)}
                  </a>
                </span>
                <span>{h.reason}</span>
                <ChangedFiles changes={h.changes} />
              </div>
            ))}
            {preview.blocked.map((b) => (
              <Notice kind="warn" key={b.previous ?? b.id}>
                {b.previous ? (
                  <a class="link" href={link(b.previous)}>
                    {b.id} request
                  </a>
                ) : (
                  b.id
                )}{" "}
                · {b.reason}
              </Notice>
            ))}
            {!!preview.skipped.length && (
              <details>
                <summary>Already measured · {preview.skipped.length}</summary>
                {preview.skipped.map((s) => (
                  <p key={s.previous ?? s.id}>
                    <a class="link" href={link((s.previous ?? s.work)!)}>
                      {s.id}
                      {s.repair ? " fix" : s.previous ? " request" : " · " + s.anchor?.commit.slice(0, 9)}
                    </a>{" "}
                    · {s.reason}
                  </p>
                ))}
              </details>
            )}
          </>
        )}
        <div class="row footer">
          <button class="btn ghost" onClick={cancel} disabled={busy && !!preview}>
            Cancel
          </button>
          {error && (
            <button class="btn" onClick={() => review()}>
              Refresh preview
            </button>
          )}
          {preview && count > 0 && (
            <button class="btn primary" disabled={busy} onClick={() => review(preview.stamp)}>
              {busy ? "Queuing…" : "Queue " + count + (count === 1 ? " update" : " updates")}
            </button>
          )}
        </div>
      </div>
    </Modal>
  )
}
