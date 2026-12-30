import { useEffect, useState } from "preact/hooks"
import type { Environment } from "../src/model.ts"
import { availableNames, selectedTitle } from "../src/data-selection.ts"
import { skillLabels } from "../src/run-context.ts"
import type { EntryProps } from "./setup-values.tsx"
import { api, Icon, message, Modal, Notice } from "./ui.tsx"

export function SkillList({
  env,
  edit,
  draft,
  allow,
  selected,
  simulate,
  setSimulate,
}: {
  env: Environment
  edit: (id?: string) => void
  /** Choosing for one test, rather than managing the environment. */
  draft: boolean
  allow: boolean
  selected: string[]
  simulate: boolean
  setSimulate: (value: boolean) => void
}) {
  const entries = env.skills ?? []
  const available = new Set([...availableNames(env), ...selected])
  return (
    <section class="setup-saved-items">
      <div class="row spread wrap setup-section">
        <h3>Skills</h3>
        <button type="button" class="btn small" data-setup="skill" onClick={() => edit()}>
          <Icon name="plus" size={15} /> Add skill
        </button>
      </div>
      <p class="setup-hint">
        Explain how this application works. The planner picks relevant skills for each request.
      </p>
      {entries.length > 0 && (
        <div class="saved-choices">
          {entries.map((s) => {
            const missing = (s.data ?? []).filter((id) => !available.has(id))
            const needsApproval = s.kind === "simulated" && !simulate
            const inputs = Object.entries(s.inputs ?? {})
            return (
              <div class="saved-choice skill-choice" key={s.name}>
                <div class="entry-label">
                  <Icon name="file" size={16} />
                  <div class="entry-text">
                    <b>{s.title ?? s.name.replaceAll("-", " ")}</b>
                    <span class="entry-hint skill-description">{s.description}</span>
                    <small>
                      {s.unavailable ? "Unavailable" : skillLabels[s.kind]}
                      {!s.editable && " · installed locally"}
                      {s.hasNote && " · has notes"}
                      {!s.unavailable &&
                        (!allow ? " · off for this test" : needsApproval ? " · requires permission" : "")}
                    </small>
                    {allow && missing.length > 0 && (
                      <small class="skill-needs">
                        {draft ? "Include " : "Needs "}
                        {missing.map((id) => selectedTitle(env, id)).join(", ")}
                        {draft ? " to use this skill." : ". Choose it when you start a test."}
                      </small>
                    )}
                    {!!(inputs.length || s.data?.length) && (
                      <details class="skill-inputs">
                        <summary>What it uses</summary>
                        {!!s.data?.length && (
                          <p>Environment data · {s.data.map((id) => selectedTitle(env, id)).join(", ")}</p>
                        )}
                        {inputs.map(([field, hint]) => (
                          <p key={field}>
                            <strong>{field.replaceAll("-", " ")}</strong>
                            {s.references?.includes(field) && " · saved field"}
                            {!s.required?.includes(field) && " · optional"}
                            <br />
                            {hint}
                          </p>
                        ))}
                      </details>
                    )}
                  </div>
                </div>
                {!s.unavailable && (
                  <button
                    type="button"
                    class="icon"
                    data-setup={"skill:" + s.name}
                    aria-label={(s.editable ? "Edit " : "Notes for ") + (s.title ?? s.name)}
                    title={s.editable ? "Edit skill" : "Read instructions and add notes"}
                    onClick={() => edit(s.name)}
                  >
                    <Icon name="edit" size={16} />
                  </button>
                )}
              </div>
            )
          })}
        </div>
      )}
      {draft && entries.some((s) => s.kind === "simulated") && (
        <label class="checkbox setup-allow">
          <input
            type="checkbox"
            checked={allow && simulate}
            disabled={!allow}
            onChange={(e) => setSimulate(e.currentTarget.checked)}
          />
          Allow simulated setup for this test
        </label>
      )}
    </section>
  )
}

type Edit = {
  revision: string
  value: { title?: string; description: string; instructions: string }
  note?: string
}
export function SkillEditor({ env, id, back, saved }: EntryProps) {
  const installed = !!id && !env.skills?.find((s) => s.name === id)?.editable
  const [note, setNote] = useState("")
  const [title, setTitle] = useState("")
  const [description, describe] = useState("")
  const [instructions, explain] = useState("")
  const [revision, setRevision] = useState("")
  const [error, setError] = useState("")
  const [busy, setBusy] = useState(false)
  const [confirm, ask] = useState(false)
  useEffect(() => {
    if (!id) return
    let ended = false
    void api<Edit>("skill", { op: "get", target: env.name, name: id })
      .then(({ value, revision, note }) => {
        if (ended) return
        setTitle(value.title ?? id)
        describe(value.description)
        explain(value.instructions)
        setNote(note ?? "")
        setRevision(revision)
      })
      .catch((e) => {
        if (!ended) setError(message(e))
      })
    return () => {
      ended = true
    }
  }, [id, env.name])
  const disabled = busy || (!!id && !revision)
  async function write(remove = false) {
    if (disabled) return
    setBusy(true)
    setError("")
    try {
      const result = await api<{ name: string }>("skill", {
        op: installed ? "note" : remove ? "remove" : "save",
        target: env.name,
        name: id,
        revision: revision || undefined,
        value: remove || installed ? undefined : { title, description, instructions },
        note: installed ? note : undefined,
      })
      await saved(remove ? "" : result.name)
    } catch (e) {
      setError(message(e))
    } finally {
      setBusy(false)
    }
  }
  return (
    <Modal title={installed ? "Skill notes" : id ? "Edit skill" : "Add skill"} onClose={back}>
      <form
        class="modal-body setup-editor"
        onSubmit={(e) => {
          e.preventDefault()
          void write()
        }}
      >
        {installed ? (
          <>
            <div class="skill-about">
              <h3>{id!.replaceAll("-", " ")}</h3>
              <p>{description}</p>
              <details class="skill-inputs">
                <summary>Read installed instructions</summary>
                <p class="skill-instructions">{instructions}</p>
              </details>
            </div>
            <label>
              Notes for {env.name}
              <textarea
                rows={6}
                maxLength={4000}
                value={note}
                disabled={disabled}
                onInput={(e) => setNote(e.currentTarget.value)}
                placeholder="What works differently here? Explain any prerequisites or limits the tester should know."
              />
            </label>
            <p class="setup-hint">
              Only this environment gets these notes. Leave the field empty to clear them. Changes to the
              installed instructions or scripts are made on disk.
            </p>
          </>
        ) : (
          <>
            <label>
              Name
              <input
                required
                disabled={disabled}
                maxLength={80}
                value={title}
                onInput={(e) => setTitle(e.currentTarget.value)}
                placeholder="Find a draft"
              />
            </label>
            <label>
              When to use it
              <textarea
                required
                disabled={disabled}
                rows={2}
                maxLength={640}
                value={description}
                onInput={(e) => describe(e.currentTarget.value)}
                placeholder="When a request needs an unpublished item."
              />
            </label>
            <label>
              How it works
              <textarea
                required
                disabled={disabled}
                rows={6}
                maxLength={12000}
                value={instructions}
                onInput={(e) => explain(e.currentTarget.value)}
                placeholder="Open the library and filter by Drafts. Choose an item that matches the request. Leave the item unpublished."
              />
            </label>
          </>
        )}
        <p class="setup-hint">
          These instructions are shared with the model. Keep private values in Environment data. Instructions
          do not change permissions or run code.
        </p>
        {error && <Notice kind="error">{error}</Notice>}
        {id &&
          !installed &&
          (confirm ? (
            <Notice>
              Saved tests that need this skill will require an update. Remove it?
              <span class="row wrap">
                <button type="button" class="btn small" onClick={() => ask(false)}>
                  Keep skill
                </button>
                <button
                  type="button"
                  class="btn small danger"
                  onClick={() => void write(true)}
                  disabled={disabled}
                >
                  Remove skill
                </button>
              </span>
            </Notice>
          ) : (
            <button type="button" class="link danger" disabled={disabled} onClick={() => ask(true)}>
              <Icon name="trash" size={15} /> Remove skill
            </button>
          ))}
        <div class="footer">
          <button type="button" class="btn ghost" onClick={back} disabled={busy}>
            Cancel
          </button>
          <button type="submit" class="btn primary" disabled={disabled}>
            {installed ? "Save notes" : id ? "Save changes" : "Save skill"}
          </button>
        </div>
      </form>
    </Modal>
  )
}
