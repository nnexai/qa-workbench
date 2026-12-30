import type { ComponentChildren } from "preact"
import { useEffect, useId, useLayoutEffect, useRef, useState } from "preact/hooks"
import {
  exactAction, fieldHelp, maxSteps, problems,
  type EditorApp, type EditorReview, type EditorStart, type StartingStep,
} from "../src/android/journey-edit.ts"
import { journeySchema, scrollLimit, type NativeStep } from "../src/android/spec.ts"
import { setupKey } from "../src/data-selection.ts"
import { key as nameSchema } from "../src/keys.ts"
import { api, Icon, message, Notice } from "./ui.tsx"
import { count, Layout } from "./verify-shared.tsx"
import { revealPanel, sidebar } from "./sidebar.ts"

const actions: Record<NativeStep["action"], string> = {
  tap: "Tap a control",
  scroll: "Scroll until visible",
  visible: "Check something is visible",
  type: "Type test text",
  permission: "Answer a permission prompt",
  back: "Press Back",
  relaunch: "Restart the phone and reopen the app",
}
type Row = {
  key: number
  action: NativeStep["action"]
  by: "label" | "id"
  label: string
  id: string
  text: string
  choice: "allow" | "deny"
  optional: boolean
  title: string
  wait: string
  direction: "down" | "up"
  most: string
  within: string
  blank: StartingStep["blank"]
}
type Steps = { rows: Row[]; last: Row }
type Draft = Steps & { title: string; name?: string; touched: boolean }
type Change = Partial<Omit<Row, "key">>

let nextKey = 0
const row = (action: NativeStep["action"], start?: StartingStep): Row => ({
  key: nextKey++,
  action,
  by: start?.id !== undefined ? "id" : "label",
  label: start?.label ?? "",
  id: start?.id ?? "",
  text: "",
  choice: start?.choice ?? "allow",
  optional: start?.optional ?? false,
  title: start?.title ?? "",
  wait: start?.timeoutMs === undefined ? "" : String(start.timeoutMs / 1000),
  direction: start?.direction ?? "down",
  most: start?.maxScrolls === undefined ? "" : String(start.maxScrolls),
  within: start?.within ?? "",
  blank: start?.blank ?? [],
})
const empty = (): Draft => ({ rows: [], last: row("visible"), title: "", touched: false })
// Following a link and coming back keeps unfinished work in this tab only.
const drafts = new Map<string, Draft>()

function instruction(r: Row): unknown {
  const title = r.title.trim() || undefined
  switch (r.action) {
    case "tap":
    case "visible":
      return {
        action: r.action, title, [r.by]: r[r.by].trim(),
        timeoutMs: r.wait.trim() ? Math.round(Number(r.wait) * 1000) : undefined,
      }
    case "scroll":
      return {
        action: r.action, title, direction: r.direction, [r.by]: r[r.by].trim(),
        maxScrolls: r.most.trim() ? Number(r.most) : undefined, within: r.within.trim() || undefined,
      }
    case "type":
      return { action: r.action, title, text: r.text }
    case "permission":
      return { action: r.action, title, choice: r.choice, optional: r.optional || undefined }
    default:
      return { action: r.action, title }
  }
}

export function Field({ label, value, change, error, help, optional, disabled, inputMode }: {
  label: string
  value: string
  change: (value: string) => void
  error?: string
  help?: ComponentChildren
  optional?: boolean
  disabled?: boolean
  inputMode?: "decimal" | "numeric"
}) {
  const id = useId()
  return (
    <div class="phone-field">
      <label for={id}>{label}{optional && <span class="muted"> (optional)</span>}</label>
      <input
        id={id} value={value} disabled={disabled} inputMode={inputMode}
        autoComplete="off" autoCapitalize="none" spellcheck={false}
        aria-invalid={!!error || undefined}
        aria-describedby={[error && id + "-error", help && id + "-help"].filter(Boolean).join(" ") || undefined}
        onInput={(e) => change(e.currentTarget.value)}
      />
      {error && <p class="phone-error" id={id + "-error"}>{error}</p>}
      {help && <p class="muted small" id={id + "-help"}>{help}</p>}
    </div>
  )
}

function StepFields({ r, final, change, errors }: {
  r: Row
  final?: boolean
  change: (value: Change) => void
  errors: (field: string) => string | undefined
}) {
  const options = useRef<HTMLDetailsElement>(null)
  const scroll = r.action === "scroll"
  const find = r.action === "tap" || r.action === "visible" || scroll
  const show = !!(r.title || r.blank.includes("title") || errors("stepTitle") ||
    (scroll ? r.within || errors("within") : r.wait || errors("timeoutMs")))
  // Reveal copied options and errors. Clearing a field must not close it.
  useLayoutEffect(() => {
    if (show) options.current!.open = true
  }, [show])
  const edit = (field: "label" | "text" | "title", value: string) =>
    change({ [field]: value, blank: r.blank.filter((f) => f !== field) })
  return (
    <>
      <div class="phone-fields">
        {!final && (
          <label>
            Action
            <select value={r.action} onChange={(e) => change({ action: e.currentTarget.value as NativeStep["action"] })}>
              {Object.entries(actions).map(([id, text]) => <option key={id} value={id}>{text}</option>)}
            </select>
          </label>
        )}
        {scroll && (
          <label>
            Direction
            <select value={r.direction} onChange={(e) => change({ direction: e.currentTarget.value as Row["direction"] })}>
              <option value="down">Down, toward the end</option>
              <option value="up">Up, toward the start</option>
            </select>
          </label>
        )}
        {find && (
          <label>
            Find by
            <select value={r.by} onChange={(e) => change({ by: e.currentTarget.value as Row["by"] })}>
              <option value="label">Visible label</option>
              <option value="id">Resource ID</option>
            </select>
          </label>
        )}
        {scroll && (
          <Field label="Scroll limit" optional inputMode="numeric" value={r.most} change={(most) => change({ most })}
            error={errors("maxScrolls")} help={"In pages, up to " + scrollLimit.most + ". Uses " + scrollLimit.standard + " if blank."} />
        )}
        {r.action === "permission" && (
          <label>
            Answer
            <select value={r.choice} onChange={(e) => change({ choice: e.currentTarget.value as Row["choice"] })}>
              <option value="allow">Allow</option>
              <option value="deny">Deny</option>
            </select>
          </label>
        )}
      </div>
      {find && r.by === "label" && (
        <Field label="Exact label" value={r.label} change={(v) => edit("label", v)} error={errors("label")}
          help={r.blank.includes("label")
            ? "Left blank because the old label may repeat private typed text. Enter the label this journey should find."
            : "Copy one whole line from the screen. Capital letters matter."} />
      )}
      {find && r.by === "id" && (
        <Field label="Resource ID" value={r.id} change={(id) => change({ id })} error={errors("id")}
          help="Use the name alone, such as note_title." />
      )}
      {r.action === "type" && (
        <Field label="Invented text" value={r.text} change={(v) => edit("text", v)} error={errors("text")}
          help={(r.blank.includes("text") ? "The old text was not copied. Enter new data. " : "") +
            "It is saved and can appear in screenshots. Never use real personal data, passwords or codes."} />
      )}
      {scroll && <p class="muted small">Stops when one match is visible. It never taps, so add a tap or check next.</p>}
      {r.action === "type" && <p class="muted small">Tap an empty text field in the step before this one.</p>}
      {r.action === "permission" && (
        <label class="checkbox">
          <input type="checkbox" checked={r.optional} onChange={(e) => change({ optional: e.currentTarget.checked })} />
          Continue if Android does not ask
        </label>
      )}
      {r.action === "back" && <p class="muted small">Closes the keyboard or a dialog, or returns to the previous screen.</p>}
      {r.action === "relaunch" && <p class="muted small">Keeps the app and its data. Add a check afterward to see what was saved.</p>}
      <details ref={options}>
        <summary>Step options</summary>
        <div class="phone-fields">
          <Field label="Name in results" optional value={r.title} change={(v) => edit("title", v)} error={errors("stepTitle")}
            help={r.blank.includes("title") ? "The old name was left out because it may repeat private typed text." : undefined} />
          {scroll && (
            <Field label="Scrolling area ID" optional value={r.within} change={(within) => change({ within })}
              error={errors("within")} help="Looks only inside this area. Needed if more than one scrolls." />
          )}
          {find && !scroll && (
            <Field label="Wait up to (seconds)" optional inputMode="decimal" value={r.wait}
              change={(wait) => change({ wait })} error={errors("timeoutMs")} help="12 seconds if blank." />
          )}
        </div>
      </details>
    </>
  )
}

function Guide() {
  return (
    <details class="phone-guide">
      <summary>How to find labels and choose test data</summary>
      <ul>
        <li>Open the app and copy one whole line exactly as shown. “Save” does not match “Save note”.</li>
        <li>For a button with only an icon, use its accessibility description. TalkBack reads it aloud.</li>
        <li>A tap needs one match. If a label appears twice, ask the app team for the control’s resource ID.</li>
        <li>To reach something further down a list, scroll to it first. Then tap or check it.</li>
        <li>Add a check after each important tap. The first failed step stops the journey and keeps its screenshot.</li>
        <li>Type something easy to recognize, such as Test note 17. Use example.com for email addresses.</li>
        <li>The phone starts fresh and has no internet access. Create any data the path needs. Sign-in is not supported.</li>
      </ul>
    </details>
  )
}

export function PhoneEditor({ name }: { name?: string }) {
  return (
    <Layout>
      <div class="phone-editor">
        <div class="row wrap spread">
          <h1>New Android journey</h1>
          <a class="link" href={name ? "#runs/android-journey" : "#runs/android"}>
            {name ? "Change app" : "Android apps"}
          </a>
        </div>
        {name ? <Load name={name} /> : <Choose />}
      </div>
    </Layout>
  )
}

function Choose() {
  const [apps, setApps] = useState<EditorApp[]>()
  const [error, setError] = useState("")
  useEffect(() => {
    const ctrl = new AbortController()
    api<{ apps: EditorApp[] }>("android/editor", undefined, ctrl.signal)
      .then((data) => setApps(data.apps))
      .catch((e) => { if (!ctrl.signal.aborted) setError(message(e)) })
    return () => ctrl.abort()
  }, [])
  const builds = [...new Set(apps?.map((a) => a.source.package + " " + a.source.sha256))]
  return (
    <>
      <p class="lede">Choose an app build and the journey closest to your new path. The original stays unchanged.</p>
      {error && <Notice kind="error">{error}</Notice>}
      {!apps && !error && <p role="status">Loading registered apps…</p>}
      {apps && !apps.length && (
        <Notice>No app is ready for this editor. Ask someone with access to the Workbench host to run <code>qa android add</code>.</Notice>
      )}
      <div class="phone-builds">
        {builds.map((id) => {
          const group = apps!.filter((a) => a.source.package + " " + a.source.sha256 === id)
          const { source, version } = group[0]!
          return (
            <section class="work-surface verify-pad" key={id}>
              <h2>{source.package}</h2>
              <p class="muted small">Version {version} · APK {source.sha256.slice(0, 10)}</p>
              <ul>
                {group.map((a) => (
                  <li key={a.source.name}>
                    <a href={"#runs/android-journey/" + a.source.name}>
                      <span><b>{a.title}</b><small>{a.source.name} · {count(a.steps, "step")}</small></span>
                      <Icon name="right" />
                    </a>
                  </li>
                ))}
              </ul>
            </section>
          )
        })}
      </div>
    </>
  )
}

function Load({ name }: { name: string }) {
  const [app, setApp] = useState<EditorStart>()
  const [error, setError] = useState("")
  const load = async (signal?: AbortSignal) => {
    const next = await api<EditorStart>("android/editor/" + encodeURIComponent(name), undefined, signal)
    if (!signal?.aborted) setApp(next)
  }
  useEffect(() => {
    const ctrl = new AbortController()
    load(ctrl.signal).catch((e) => { if (!ctrl.signal.aborted) setError(message(e)) })
    return () => ctrl.abort()
  }, [])
  if (error) return <Notice kind="error">{error} <a class="link" href="#runs/android-journey">Choose another app</a></Notice>
  return app ? <Editor app={app} reload={load} /> : <p role="status">Loading the app…</p>
}

type Reviewed = { payload: string; result: EditorReview }
type Errors = Record<string, string>

function Editor({ app, reload }: { app: EditorStart; reload: () => Promise<void> }) {
  const { source } = app
  const [draft, setDraft] = useState<Draft>(() => drafts.get(source.name) ?? empty())
  const [undo, setUndo] = useState<{ text: string; steps: Steps }>()
  const [status, setStatus] = useState("")
  const [errors, setErrors] = useState<Errors>({})
  const [error, setError] = useState("")
  const [stale, setStale] = useState(false)
  const [review, setReview] = useState<Reviewed>()
  const [busy, setBusy] = useState("")
  const editor = useRef<HTMLFieldSetElement>(null)
  const panel = useRef<HTMLElement>(null)
  const focus = useRef<string[]>()
  const { rows, last, title, touched } = draft
  const name = draft.name ?? setupKey(title, "journey")
  const all = [...rows, last]
  const steps = all.map(instruction)
  const payload = JSON.stringify({ source, name, title: title.trim(), steps })
  const approved = review?.payload === payload ? review.result : undefined

  useEffect(() => {
    if (!touched) return
    const warn = (e: BeforeUnloadEvent) => e.preventDefault()
    addEventListener("beforeunload", warn)
    return () => removeEventListener("beforeunload", warn)
  }, [touched])
  // Moving a row in the document drops focus. Put it back on the control
  // that was used, or its opposite when the row reached an end.
  useLayoutEffect(() => {
    if (!focus.current) return
    const found = focus.current.map((query) => editor.current!.querySelector<HTMLElement>(query))
    focus.current = undefined
    found.find((e) => e && !e.matches(":disabled"))?.focus()
  })
  useEffect(() => sidebar(panel.current), [])
  useLayoutEffect(() => {
    if (!approved) return
    revealPanel(panel.current!)
  }, [approved])

  function store(next: Draft) {
    drafts.set(source.name, next)
    setDraft(next)
    setErrors({})
    setError("")
  }
  function update(change: Partial<Draft>) {
    setUndo(undefined)
    setStatus("")
    store({ ...draft, touched: true, ...change })
  }
  function replace(next: Steps, text: string) {
    store({ ...draft, touched: true, ...next })
    setUndo({ text, steps: { rows, last } })
    setStatus(text)
  }
  const at = (key: number) => `[data-step="${key}"] `
  function insert(index: number) {
    const added = row("tap")
    update({ rows: rows.toSpliced(index, 0, added) })
    focus.current = [at(added.key) + "select"]
  }
  function move(index: number, by: -1 | 1) {
    const moved = rows[index]!
    update({ rows: rows.toSpliced(index, 1).toSpliced(index + by, 0, moved) })
    setStatus("Moved to step " + (index + by + 1) + ".")
    focus.current = [by, -by].map((way) => at(moved.key) + `[data-move="${way}"]`)
  }
  function remove(index: number) {
    const next = rows.toSpliced(index, 1)
    replace({ rows: next, last }, "Step " + (index + 1) + " removed.")
    focus.current = [".phone-undo"]
  }
  function copy() {
    const copied = app.steps.map((step) => row(step.action, step))
    const blanks = copied.flatMap((r, i) => r.blank.some((f) => f !== "title") ? [i + 1] : [])
    replace(
      { rows: copied.slice(0, -1), last: copied.at(-1)! },
      count(copied.length, "step") + " copied." +
        (blanks.length ? " Enter new values in step" + (blanks.length > 1 ? "s " : " ") + blanks.join(", ") + "." : ""),
    )
    focus.current = [".phone-undo"]
  }
  function clear() {
    replace({ rows: [], last: row("visible") }, "Steps cleared.")
    focus.current = [".phone-undo"]
  }
  function restore() {
    if (!undo) return
    store({ ...draft, ...undo.steps })
    setUndo(undefined)
    setStatus("Steps restored.")
    focus.current = [".phone-add"]
  }
  function invalid(found: Errors) {
    setErrors(found)
    setError("Check the highlighted " + (Object.keys(found).length === 1 ? "field." : "fields."))
    focus.current = ['[aria-invalid="true"]']
  }

  async function check() {
    if (busy) return
    const found: Errors = {}
    const parsed = journeySchema.safeParse({ title, package: source.package, steps })
    if (!parsed.success)
      for (const p of problems(parsed.error)) found[p.step === undefined ? p.field : p.step + "." + p.field] ??= p.message
    if (!nameSchema.safeParse(name).success)
      found.name = "Start with a lowercase letter. Use up to 48 lowercase letters, digits and hyphens."
    if (Object.keys(found).length) return invalid(found)
    setBusy("review")
    setErrors({})
    setError("")
    try {
      setReview({ payload, result: await api<EditorReview>("android/editor/review", JSON.parse(payload)) })
    } catch (e) {
      refused(e)
    } finally {
      setBusy("")
    }
  }
  function refused(e: unknown) {
    const problem = message(e)
    setReview(undefined)
    if (/name is taken/.test(problem)) invalid({ name: problem })
    else setError(problem)
    setStale(/build or its journey changed/.test(problem))
  }
  async function save() {
    if (busy || !approved) return
    const here = location.hash
    setBusy("save")
    setError("")
    try {
      const saved = await api<{ name: string }>("android/editor/save", { ...JSON.parse(payload), expect: approved.expect })
      drafts.delete(source.name)
      if (location.hash === here) location.hash = "#runs/android/" + saved.name
    } catch (e) {
      refused(e)
    } finally {
      setBusy("")
    }
  }
  async function refresh() {
    setBusy("load")
    try {
      await reload()
      setStale(false)
      setError("")
      setStatus("Current app loaded. Your steps are unchanged.")
    } catch (e) {
      setError(message(e))
    } finally {
      setBusy("")
    }
  }
  const change = (r: Row) => (value: Change) =>
    r === last ? update({ last: { ...r, ...value } }) : update({ rows: rows.map((x) => (x === r ? { ...x, ...value } : x)) })
  const stepErrors = (index: number) => (field: string) => errors[index + "." + field]
  const full = all.length >= maxSteps

  return (
    <>
      <p class="lede">
        <b>{source.package}</b> · Version {app.version} · Based on{" "}
        <a class="link" href={"#runs/android/" + source.name}>{source.name}</a>
      </p>
      <div class="verify-columns">
        <fieldset class="work-surface phone-form" ref={editor} disabled={!!busy} aria-label="Android journey">
          <section class="verify-pad">
            <h2>Outcome</h2>
            <Field label="Journey title" value={title} change={(v) => update({ title: v })} error={errors.title}
              help="Say what should work, such as A saved note survives a restart." />
            <Field label="Short name" value={name} change={(v) => update({ name: v })} error={errors.name}
              help="Used in links and by the CLI. It cannot replace an existing journey." />
          </section>
          <section class="verify-pad">
            <div class="row wrap spread">
              <h2>Steps</h2>
              <span class="muted small">{all.length} of {maxSteps}</span>
            </div>
            <Guide />
            {!rows.length && (
              <div class="phone-start">
                <p>Add the steps that lead to your outcome, or begin with the steps from “{app.title}”.</p>
                <button type="button" class="btn" onClick={copy}><Icon name="copy" size={15} /> Copy {count(app.steps.length, "step")}</button>
                <p class="muted small">Typed text is never copied. Labels that may repeat it are left blank.</p>
              </div>
            )}
            <div class="phone-status">
              <span role="status">{status}</span>
              {undo && <button type="button" class="link phone-undo" onClick={restore}>Undo</button>}
            </div>
            {rows.map((r, i) => (
              <fieldset class="phone-step" key={r.key} data-step={r.key} aria-label={"Step " + (i + 1)}>
                <div class="row spread">
                  <h3>Step {i + 1}</h3>
                  <div class="row phone-tools">
                    <button type="button" class="icon phone-up" data-move="-1" disabled={!i} aria-label={"Move step " + (i + 1) + " up"} onClick={() => move(i, -1)}><Icon name="down" /></button>
                    <button type="button" class="icon" data-move="1" disabled={i === rows.length - 1} aria-label={"Move step " + (i + 1) + " down"} onClick={() => move(i, 1)}><Icon name="down" /></button>
                    <button type="button" class="icon" disabled={full} aria-label={"Add a step after step " + (i + 1)} onClick={() => insert(i + 1)}><Icon name="plus" /></button>
                    <button type="button" class="icon" aria-label={"Remove step " + (i + 1)} onClick={() => remove(i)}><Icon name="trash" /></button>
                  </div>
                </div>
                <StepFields r={r} change={change(r)} errors={stepErrors(i)} />
              </fieldset>
            ))}
            <div class="row wrap phone-more">
              <button type="button" class="btn phone-add" disabled={full} onClick={() => insert(rows.length)}>
                <Icon name="plus" size={15} /> Add step
              </button>
              {!!rows.length && <button type="button" class="link" onClick={clear}>Clear steps</button>}
              {full && <span class="muted small">A journey can have up to {maxSteps} steps.</span>}
            </div>
            <fieldset class="phone-step phone-final" key={last.key} data-step={last.key} aria-label={"Final check, step " + all.length}>
              <h3>Final check · Step {all.length}</h3>
              <p class="muted small">Every journey ends here. Choose something that is visible only when the outcome worked.</p>
              <StepFields r={last} final change={change(last)} errors={stepErrors(rows.length)} />
            </fieldset>
          </section>
        </fieldset>
        <aside class="work-surface verify-pad phone-review" ref={panel} tabIndex={-1} aria-label="Journey review">
          <h2>{approved ? "Review exact steps" : "Review"}</h2>
          {approved ? (
            <>
              <p><b>{approved.journey.title}</b></p>
              <p class="muted small">{approved.name}</p>
              <ol>
                {approved.journey.steps.map((step, i) => (
                  <li key={i}>
                    {exactAction(step)}
                    {step.title && <small>Shown as {step.title}</small>}
                    {"timeoutMs" in step && step.timeoutMs !== undefined && <small>Waits up to {step.timeoutMs / 1000} seconds</small>}
                  </li>
                ))}
              </ol>
              {!!approved.notes.length && (
                <Notice kind="warn">
                  <b>Worth checking</b>
                  {approved.notes.map((note) => <p key={note}>{note}</p>)}
                </Notice>
              )}
              <p class="small phone-sha">{approved.journey.package} · Version {approved.version}<br />APK SHA-256 · {approved.sha256}</p>
            </>
          ) : (
            <>
              {review && !error && <Notice kind="warn">The journey changed. Review it again.</Notice>}
              <p class="muted small">Check every action before saving. This does not start a phone.</p>
            </>
          )}
          {error && <Notice kind="error">{error}</Notice>}
          {stale && <button class="btn" disabled={!!busy} onClick={refresh}><Icon name="refresh" size={15} /> Load current app</button>}
          {approved ? (
            <>
              <button class="btn primary" disabled={!!busy} onClick={save}><Icon name="save" /> {busy === "save" ? "Saving…" : "Save journey"}</button>
              <button class="link" disabled={!!busy} onClick={() => {
                setReview(undefined)
                focus.current = ["input"]
              }}>Keep editing</button>
              <p class="muted small">Saves a private {Math.max(0.1, approved.size / 1024 ** 2).toFixed(1)} MB copy of the APK. You can preview and run it on the next page.</p>
            </>
          ) : (
            <button class="btn primary" disabled={!!busy || stale} onClick={check}>
              {busy === "review" ? "Checking…" : "Review journey"} <Icon name="right" />
            </button>
          )}
        </aside>
      </div>
    </>
  )
}
