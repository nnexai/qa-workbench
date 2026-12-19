import { useState } from "preact/hooks"
import type { Listing } from "../src/model.ts"
import { api, displayDate, Icon, message, Modal, Notice, type Refresh } from "./ui.tsx"
import { requirementTitle } from "../src/overview.ts"

type Props = { run: Listing; runs: Listing[]; refresh: Refresh }
export function RunMark({ run, runs, refresh }: Props) {
  const [opened, show] = useState(false)
  const { mark } = run
  return (
    <>
      <button class="link" onClick={() => show(true)}>
        <Icon name={mark?.pinned ? "pin" : "edit"} size={14} />
        {mark?.pinned ? "Pinned · Edit" : mark ? "Edit run details" : "Name, note & pin"}
      </button>
      {opened && <Editor run={run} runs={runs} refresh={refresh} close={() => show(false)} />}
    </>
  )
}

function Editor({ run, runs, refresh, close }: Props & { close: () => void }) {
  const [initial] = useState(run.mark)
  const [title, name] = useState(initial?.title ?? "")
  const [note, update] = useState(initial?.note ?? "")
  const [pinned, pin] = useState(!!initial?.pinned)
  const [withdrawn, withdraw] = useState(!!initial?.correction)
  const [replacement, link] = useState(initial?.correction?.correctedBy ?? "")
  const later = runs.filter(
    (r) =>
      r.target === run.target &&
      r.started > run.started &&
      r.ended &&
      r.verdict !== "cancelled" &&
      r.verdict !== "running" &&
      !r.mark?.correction,
  )
  const [error, setError] = useState("")
  const [busy, wait] = useState(false)
  async function save() {
    wait(true)
    try {
      await api("mark", {
        id: run.id,
        title,
        note,
        pinned,
        revision: initial?.revision ?? null,
        correction: withdrawn ? { reason: "wrong-expectation", correctedBy: replacement || undefined } : null,
      })
      await refresh()
      close()
    } catch (e) {
      setError(message(e))
    } finally {
      wait(false)
    }
  }
  return (
    <Modal title="Run details" onClose={close}>
      <form
        class="modal-body"
        onSubmit={(e) => {
          e.preventDefault()
          void save()
        }}
      >
        <label>
          Display name
          <input
            value={title}
            onInput={(e) => name(e.currentTarget.value)}
            maxLength={96}
            placeholder="Keyboard navigation on mobile"
          />
        </label>
        <label>
          Local note
          <textarea
            value={note}
            onInput={(e) => update(e.currentTarget.value)}
            maxLength={1600}
            rows={4}
            placeholder="What changed, what to investigate or what to try next"
          />
        </label>
        <label class="checkbox">
          <input type="checkbox" checked={pinned} onChange={(e) => pin(e.currentTarget.checked)} />
          Pin to the top of run history
        </label>
        <p class="helper">
          Names, notes and pins stay in this workspace. They never enter exports or model prompts.
        </p>
        <label class="checkbox">
          <input type="checkbox" checked={withdrawn} onChange={(e) => withdraw(e.currentTarget.checked)} />
          This test used the wrong expectation
        </label>
        {withdrawn && (
          <>
            <label>
              Corrected run (optional)
              <select value={replacement} onChange={(e) => link(e.currentTarget.value)}>
                <option value="">No linked run</option>
                {replacement && !later.some((r) => r.id === replacement) && (
                  <option value={replacement}>Previously linked run unavailable</option>
                )}
                {later.map((r) => (
                  <option key={r.id} value={r.id}>
                    {displayDate(r.started)} · {r.mark?.title || requirementTitle(r.goal)} ·{" "}
                    {r.id.slice(0, 8)}
                  </option>
                ))}
              </select>
            </label>
            <p class="helper">
              This adds a warning and any linked run ID to new exports. The measured result stays on record.
              Choose a later completed run for this target.
            </p>
          </>
        )}
        {error && <Notice kind="error">{error}</Notice>}
        <div class="footer">
          {initial && (
            <button
              type="button"
              class="link"
              disabled={busy}
              onClick={() => {
                name("")
                update("")
                pin(false)
                withdraw(false)
                link("")
              }}
            >
              Clear fields
            </button>
          )}
          <span class="grow" />
          <button type="button" class="btn" onClick={close}>
            Cancel
          </button>
          <button class="btn primary" disabled={busy}>
            Save details
          </button>
        </div>
      </form>
    </Modal>
  )
}
