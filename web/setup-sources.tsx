import { useState } from "preact/hooks"
import type { Environment } from "../src/model.ts"
import type { removeSource } from "../src/source-setup.ts"
import { sourceLabels } from "../src/scopes.ts"
import { api, Icon, message, Modal, Notice, type Refresh } from "./ui.tsx"
import type { EntryProps } from "./setup-values.tsx"

export function SourceList({ env, add, refresh }: { env: Environment; add: () => void; refresh: Refresh }) {
  const entries = env.sources?.filter((s) => s.name !== "entry") ?? []
  const [confirm, review] = useState<ReturnType<typeof removeSource>>()
  const [error, setError] = useState("")
  const [busy, setBusy] = useState(false)
  async function remove(name: string, revision?: string) {
    if (busy) return
    setBusy(true)
    setError("")
    try {
      const answer = await api<ReturnType<typeof removeSource>>("sources/remove", {
        target: env.name,
        name,
        revision,
      })
      if (answer.removed) {
        review(undefined)
        await refresh()
      } else review(answer)
    } catch (e) {
      setError(message(e))
      review(undefined)
    } finally {
      setBusy(false)
    }
  }
  return (
    <details class="setup-advanced" open={env.localOnly || !!entries.length}>
      <summary data-setup="source">Evidence sources{entries.length ? " (" + entries.length + ")" : ""}</summary>
      <p class="setup-hint">
        {env.localOnly
          ? "Describe what these sources should contain. The runner reads each selected source once."
          : "Check what a site stored, or compare the page with a separate record. Sources are read only when a test uses them."}
      </p>
      {!!entries.length && (
        <div class="saved-choices">
          {entries.map((s) => (
            <div key={s.name} class="saved-choice">
              <div class="entry-label">
                <Icon name={s.kind === "http" ? "globe" : "file"} size={16} />
                <span class="entry-text">
                  <b>{s.title}</b>
                  {s.note && <span class="entry-hint">{s.note}</span>}
                  <small>
                    {sourceLabels[s.kind]}
                    {s.format ? " · " + s.format.toUpperCase() : ""} ·{" "}
                    {s.showValues ? "Values in results" : "Values hidden"}
                  </small>
                </span>
              </div>
              {s.kind === "http" && (
                <button
                  type="button"
                  class="link"
                  disabled={busy}
                  aria-label={"Remove " + s.title}
                  onClick={() => void remove(s.name)}
                >
                  Remove
                </button>
              )}
            </div>
          ))}
        </div>
      )}
      {confirm && (
        <Notice>
          Remove “{confirm.title}” from this environment?{" "}
          {confirm.uses
            ? confirm.uses + " saved " + (confirm.uses === 1 ? "test uses" : "tests use") + " this source. "
            : ""}
          Existing results will stay in your history.
          <span class="row wrap setup-conflict">
            <button type="button" class="btn" disabled={busy} onClick={() => review(undefined)}>
              Cancel
            </button>
            <button
              type="button"
              class="btn danger"
              disabled={busy}
              onClick={() => void remove(confirm.name, confirm.revision)}
            >
              Remove source
            </button>
          </span>
        </Notice>
      )}
      {error && <Notice kind="error">{error}</Notice>}
      {!env.localOnly && (
        <button type="button" class="link" onClick={add}>
          <Icon name="plus" size={15} />
          Add a read-only endpoint
        </button>
      )}
      <p class="setup-hint">
        Manage local files and adapters on the host with <code>qa source --help</code>.
      </p>
    </details>
  )
}

export function NewSource({ env, back, saved }: EntryProps) {
  const [error, setError] = useState("")
  const [busy, setBusy] = useState(false)
  return (
    <Modal title="Add a read-only endpoint" onClose={back}>
      <form
        class="modal-body"
        onSubmit={async (e) => {
          e.preventDefault()
          if (busy) return
          const form = new FormData(e.currentTarget)
          setBusy(true)
          setError("")
          try {
            const answer = await api<{ name: string }>("sources", {
              target: env.name,
              source: {
                kind: "http",
                title: form.get("title"),
                path: form.get("path"),
                note: form.get("note") || undefined,
                format: form.get("format") || undefined,
                showValues: form.has("showValues"),
              },
            })
            await saved(answer.name)
          } catch (e) {
            setError(message(e))
          } finally {
            setBusy(false)
          }
        }}
      >
        <p class="setup-hint">
          Add a path on <strong>{env.host}</strong> that is safe to read. Workbench makes one separate GET
          request without sign-in or redirects.
        </p>
        <label>
          Name
          <input name="title" placeholder="Saved preferences" required maxLength={100} />
        </label>
        <label>
          Path on this site
          <input name="path" placeholder="/api/preferences" required maxLength={1024} autoComplete="off" />
          <span class="helper">Use a path without a query string, token or personal data.</span>
        </label>
        <label>
          Response format
          <select name="format">
            <option value="">From the response header</option>
            <option value="json">JSON</option>
            <option value="csv">CSV</option>
            <option value="text">Text</option>
          </select>
        </label>
        <label>
          What can it verify?
          <textarea
            name="note"
            rows={2}
            maxLength={800}
            placeholder="The field /view stores the selected layout."
          />
          <span class="helper">
            Agents see this description when planning a test. Keep it free of private values.
          </span>
        </label>
        <label class="checkbox">
          <input type="checkbox" name="showValues" />
          Include measured values in results and AI reviews
        </label>
        <p class="setup-hint">
          Leave this off to share only whether the comparison matched. Counts and HTTP statuses are always
          visible.
        </p>
        {error && <Notice kind="error">{error}</Notice>}
        <div class="footer">
          <button type="button" class="btn ghost" onClick={back} disabled={busy}>
            Cancel
          </button>
          <button type="submit" class="btn primary" disabled={busy}>
            {busy ? "Adding…" : "Add source"}
          </button>
        </div>
      </form>
    </Modal>
  )
}
