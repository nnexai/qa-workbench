import { useState } from "preact/hooks"
import type { Listing } from "../src/model.ts"
import { api, Icon, message, Modal, Notice, type Refresh } from "./ui.tsx"

export function RunMark({ run, refresh }: { run: Listing; refresh: Refresh }) {
  const [opened, show] = useState(false)
  const { mark } = run
  return (
    <>
      <button class="link" onClick={() => show(true)}>
        <Icon name={mark?.pinned ? "pin" : "edit"} size={14} />
        {mark?.pinned ? "Pinned · Edit" : mark ? "Edit run details" : "Name, note & pin"}
      </button>
      {opened && <Editor run={run} refresh={refresh} close={() => show(false)} />}
    </>
  )
}

function Editor({ run, refresh, close }: { run: Listing; refresh: Refresh; close: () => void }) {
  const [initial] = useState(run.mark)
  const [title, name] = useState(initial?.title ?? "")
  const [note, update] = useState(initial?.note ?? "")
  const [pinned, pin] = useState(!!initial?.pinned)
  const [error, setError] = useState("")
  const [busy, wait] = useState(false)
  async function save() {
    wait(true)
    try {
      await api("mark", { id: run.id, title, note, pinned, revision: initial?.revision ?? null })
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
          Searchable in this workspace. The original requirement, verdict and exported evidence stay
          unchanged. These notes are kept out of model prompts.
        </p>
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
