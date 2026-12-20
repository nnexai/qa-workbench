import { useState } from "preact/hooks"
import type { Environment } from "../src/model.ts"
import { available, selectedTitle } from "../src/data-selection.ts"
import { api, Icon, message, Modal, Notice } from "./ui.tsx"

export type EntryProps = {
  env: Environment
  id?: string
  back: () => void
  saved: (id: string) => Promise<void>
  remove: () => void
}

export function DataEntry({ env, id, back, saved, remove }: EntryProps) {
  const info = id ? env.dataInfo?.[id] : undefined
  const [title, setTitle] = useState(id ? selectedTitle(env, id) : "")
  const [note, setNote] = useState(info?.note ?? "")
  const [restricted, restrict] = useState(!!id && !available(info, env.defaultFixture === id))
  const [values, setValues] = useState<Record<string, string>>({})
  const [discard, setDiscard] = useState<string[]>([])
  const [err, setErr] = useState("")
  const [busy, setBusy] = useState(false)
  const existing = (id && env.fixtureFields[id]) || []
  const fields = existing.length ? existing : [""]
  async function submit() {
    if (busy) return
    setErr("")
    const changed = Object.fromEntries(
      existing.filter((k) => values[k]?.trim() && !discard.includes(k)).map((k) => [k, values[k]]),
    )
    const keep = existing.filter((k) => !Object.hasOwn(changed, k) && !discard.includes(k))
    const value = values[""]?.trim() ? values[""] : undefined
    if (!value && !Object.keys(changed).length && !keep.length && !note.trim()) {
      setErr("Add a value or a note so the test has something to work with.")
      return
    }
    setBusy(true)
    try {
      const item = await api<{ name: string }>("test-data", {
        target: env.name,
        name: id,
        replace: !!id,
        info: {
          title,
          note: note.trim() || undefined,
          access: restricted ? "restricted" : "available",
        },
        ...(value !== undefined ? { value } : { values: changed }),
        keep,
      })
      await saved(item.name)
    } catch (e) {
      setErr(message(e))
    } finally {
      setBusy(false)
    }
  }
  return (
    <Modal title={id ? "Edit data" : "Add data"} onClose={back}>
      <form
        class="modal-body setup-editor"
        onSubmit={(e) => {
          e.preventDefault()
          void submit()
        }}
      >
        <label>
          Name
          <input
            required
            value={title}
            onInput={(e) => setTitle(e.currentTarget.value)}
            maxLength={80}
            autoComplete="off"
            placeholder="What is this useful for?"
          />
        </label>
        {fields.map((field) => {
          const removed = discard.includes(field)
          const label = !field || field === id ? "Value" : field.replaceAll("-", " ")
          return (
            <div key={field} class="setup-field">
              <label>
                {label}
                <textarea
                  autoComplete="off"
                  spellcheck={false}
                  rows={fields.length === 1 ? 2 : 1}
                  maxLength={4096}
                  value={values[field] ?? ""}
                  disabled={removed}
                  aria-label={label}
                  placeholder={
                    removed
                      ? "Will be removed"
                      : field
                        ? "Saved · leave blank to keep"
                        : "Text the browser can enter, choose or check"
                  }
                  onInput={(e) => setValues({ ...values, [field]: e.currentTarget.value })}
                />
              </label>
              {field && (
                <button
                  class="icon"
                  type="button"
                  aria-label={(removed ? "Keep " : "Remove ") + label}
                  onClick={() =>
                    setDiscard(removed ? discard.filter((k) => k !== field) : [...discard, field])
                  }
                >
                  <Icon name={removed ? "refresh" : "trash"} size={16} />
                </button>
              )}
            </div>
          )
        })}
        <label>
          Note for agents
          <textarea
            value={note}
            rows={2}
            maxLength={1200}
            onInput={(e) => setNote(e.currentTarget.value)}
            placeholder="Optional context, or when to use this value"
          />
        </label>
        <p class="setup-hint">
          Agents read the name and note. The browser uses the value. You can save just a note. Use Sign-in for
          passwords.
        </p>
        <label class="checkbox restrict-data">
          <input type="checkbox" checked={restricted} onChange={(e) => restrict(e.currentTarget.checked)} />
          <span>
            <b>Only for tests I choose</b>
            <small>
              {restricted
                ? "Hidden from other tests. Screenshots are off when included."
                : "Otherwise, tests on " + env.name + " can use it when relevant."}
            </small>
          </span>
        </label>
        {err && <Notice kind="error">{err}</Notice>}
        {id && (
          <button type="button" class="link danger" onClick={remove} disabled={busy}>
            <Icon name="trash" size={15} /> Remove saved data
          </button>
        )}
        <div class="footer">
          <button type="button" class="btn ghost" onClick={back} disabled={busy}>
            Cancel
          </button>
          <button type="submit" class="btn primary" disabled={busy}>
            {id ? "Save changes" : "Save data"}
          </button>
        </div>
      </form>
    </Modal>
  )
}

export function StartingLink({ env, id, back, saved, remove }: EntryProps) {
  const [title, setTitle] = useState(id ? selectedTitle(env, id) : "")
  const [url, setUrl] = useState("")
  const [before, setBefore] = useState(id ? (env.startLinks?.[id]?.useBefore ?? "") : "")
  const [note, setNote] = useState(id ? (env.dataInfo?.[id]?.note ?? "") : "")
  const [err, setErr] = useState("")
  const [busy, setBusy] = useState(false)
  const submit = async () => {
    if (busy) return
    setBusy(true)
    setErr("")
    try {
      const item = await api<{ name: string }>("test-data", {
        target: env.name,
        name: id,
        replace: !!id,
        info: { title, note: note.trim() || undefined },
        link: { url: url.trim() || undefined, useBefore: before || undefined },
      })
      await saved(item.name)
    } catch (e) {
      setErr(message(e))
    } finally {
      setBusy(false)
    }
  }
  return (
    <Modal title={id ? "Edit starting link" : "Add starting link"} onClose={back}>
      <form
        class="modal-body setup-editor"
        onSubmit={(e) => {
          e.preventDefault()
          void submit()
        }}
      >
        <label>
          Name
          <input
            required
            autoComplete="off"
            maxLength={80}
            value={title}
            placeholder="Order ready to review"
            onInput={(e) => setTitle(e.currentTarget.value)}
          />
        </label>
        <label>
          Starting URL
          <textarea
            required={!id}
            rows={3}
            maxLength={16384}
            autoComplete="off"
            spellcheck={false}
            value={url}
            placeholder={id ? "Saved · leave blank to keep" : "Paste a link to " + env.host}
            onInput={(e) => setUrl(e.currentTarget.value)}
          />
        </label>
        <p class="setup-hint">
          Use a link from this site without passwords or sign-in tokens. Saved tests follow changes to query
          values. The link stays local and screenshots are off.
        </p>
        <label>
          Use before (optional)
          <input type="date" value={before} onInput={(e) => setBefore(e.currentTarget.value)} />
        </label>
        <p class="setup-hint">Tests stop using the link at the start of this date in {env.timezone}.</p>
        <label>
          Note for agents
          <textarea
            rows={2}
            maxLength={1200}
            value={note}
            onInput={(e) => setNote(e.currentTarget.value)}
            placeholder="What should be open at the beginning?"
          />
        </label>
        {err && <Notice kind="error">{err}</Notice>}
        {id && (
          <button class="link danger" type="button" onClick={remove} disabled={busy}>
            <Icon name="trash" size={15} /> Remove starting link
          </button>
        )}
        <div class="footer">
          <button class="btn ghost" type="button" onClick={back} disabled={busy}>
            Cancel
          </button>
          <button class="btn primary" type="submit" disabled={busy}>
            {id ? "Save changes" : "Save link"}
          </button>
        </div>
      </form>
    </Modal>
  )
}
