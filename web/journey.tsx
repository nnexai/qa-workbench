import { useEffect, useLayoutEffect, useRef, useState } from "preact/hooks"
import { setupKey } from "../src/data-selection.ts"
import {
  cautions,
  fromRequest,
  isCheck,
  problems,
  sentence,
  stepLimit,
  stepProblem,
  textLimit,
  type Journey,
  type Step,
} from "../src/journey.ts"
import type { PageReading } from "../src/journey-run.ts"
import type { Catalog, Environment, Plan, Run } from "../src/model.ts"
import { EnvironmentEditor } from "./environment.tsx"
import { newStep, PageList, StepEditor, type Row } from "./journey-steps.tsx"
import { api, Icon, message, Notice, type Refresh } from "./ui.tsx"
import { revealPanel, sidebar } from "./sidebar.ts"

type Saved = Catalog["cases"][number]
type Props = { data: Catalog; name: string; test?: string; refresh: Refresh }
const route = (site: string, test?: string) => "#runs/journey/" + site + (test ? "/" + test : "")
const screen = (width: number) => (width < 600 ? "Phone" : width < 1000 ? "Tablet" : "Desktop")
const plural = (n: number, word: string) => n + " " + word + (n === 1 ? "" : "s")

// A one-off run leaves this page. Keep the draft for this browser tab only.
type Draft = { base?: string; journey: Journey }
const draftKey = (site: string, test?: string) => "qa-journey/" + site + "/" + (test ?? "")
function readDraft(site: string, saved?: Saved): Journey | undefined {
  try {
    const draft: Draft = JSON.parse(sessionStorage.getItem(draftKey(site, saved?.name)) ?? "null")
    if (draft && draft.base === saved?.updated && draft.journey.site === site) return draft.journey
  } catch {
    /* A draft is a convenience. Start with the saved test or a blank one. */
  }
}
function keepDraft(site: string, journey?: Journey, saved?: Saved) {
  try {
    const key = draftKey(site, saved?.name)
    if (journey) sessionStorage.setItem(key, JSON.stringify({ base: saved?.updated, journey } satisfies Draft))
    else sessionStorage.removeItem(key)
  } catch {
    /* Storage can be full or disabled. */
  }
}

export function EditJourney({ test }: { test: Saved }) {
  return fromRequest(test.request) ? (
    <a class="link small" href={route(test.request.target, test.name)} aria-label={"Edit journey " + test.name}>
      <Icon name="edit" size={14} /> Edit journey
    </a>
  ) : null
}
/** Return from a result to the steps behind it, saved or not. */
export function EditRunJourney({ run, data }: { run: Run; data: Catalog }) {
  const journey = fromRequest(run.plan.request)
  if (!journey || !data.environments.some((e) => e.name === journey.site && !e.builtin)) return null
  const saved = data.cases.find((c) => c.name === run.saved && fromRequest(c.request))
  return (
    <p>
      <a
        class="link"
        href={route(journey.site, saved?.name)}
        onClick={() => {
          if (!saved) keepDraft(journey.site, journey)
        }}
      >
        <Icon name="edit" size={15} /> Edit journey
      </a>
    </p>
  )
}

export function JourneyBuilder({ data, name, test, refresh }: Props) {
  const site = data.environments.find((e) => e.name === name && !e.builtin && !e.localOnly)
  // Hold the version that was opened. A background refresh must not replace
  // the steps being edited, or make a later save look up to date.
  const [saved] = useState(() => data.cases.find((c) => c.name === test && c.request.target === name))
  const original = saved && fromRequest(saved.request)
  return (
    <section class="page verification journey">
      <a class="link verification-back" href={"#runs/deployment" + (site ? "/" + name : "")}>
        <Icon name="back" size={15} /> Back to deployment
      </a>
      <h1>{test ? "Edit journey" : "Build a journey"}</h1>
      {!site ? (
        <Notice kind="error">Choose a saved website environment to build a journey.</Notice>
      ) : test && !original ? (
        <Notice kind="error">
          {saved
            ? "This test was made another way and can't be edited here. Use Review test in the deployment list."
            : "This saved test is no longer available for this site."}
        </Notice>
      ) : (
        <Builder site={site} saved={saved} original={original} names={data.cases.map((c) => c.name)} refresh={refresh} />
      )}
    </section>
  )
}

const starters: [string, string, Step[]][] = [
  ["Open a menu", "Visitors can open the menu", [
    { do: "click", kind: "button", name: "Menu" },
    { do: "item", kind: "link", name: "", state: "visible" },
  ]],
  ["Search", "Visitors can search the site", [
    { do: "fill", name: "Search", text: "" },
    { do: "focus", kind: "field", name: "Search" },
    { do: "press", key: "Enter", times: 1 },
    { do: "see", text: "" },
  ]],
  ["Switch tabs", "Visitors can switch tabs", [
    { do: "click", kind: "tab", name: "" },
    { do: "item", kind: "tab", name: "", state: "active" },
    { do: "see", text: "" },
  ]],
]

type Review = { plan: Plan; token: string; journey: string }
function Builder({
  site,
  saved,
  original,
  names,
  refresh,
}: {
  site: Environment
  saved?: Saved
  original?: Journey
  names: string[]
  refresh: Refresh
}) {
  const phone = site.widths.find((w) => w < 600) ?? 390
  const desktop = site.widths.findLast((w) => w >= 600) ?? 1280
  const fresh: Journey = original ?? { site: site.name, goal: "", widths: [phone], screenshots: true, steps: [] }
  const [restored, setRestored] = useState(() => readDraft(site.name, saved))
  const first = restored ?? fresh
  const next = useRef(0)
  const rowsFor = (steps: Step[]): Row[] => steps.map((step) => ({ id: next.current++, step }))
  const [meta, setMeta] = useState({ ...first, steps: undefined })
  const [rows, setRows] = useState<Row[]>(() => rowsFor(first.steps))
  const [tried, setTried] = useState(false)
  const [review, setReview] = useState<Review>()
  const [name, setName] = useState<string>()
  const [page, setPage] = useState<{ reading: PageReading; steps: string[] }>()
  const [readWidth, setReadWidth] = useState(first.widths[0] ?? phone)
  const [filter, setFilter] = useState("")
  const [busy, setBusy] = useState("")
  const [error, setError] = useState("")
  const [status, setStatus] = useState("")
  const [permissions, setPermissions] = useState(false)
  const editor = useRef<HTMLDivElement>(null)
  const panel = useRef<HTMLElement>(null)
  const request = useRef<AbortController>()
  const stored = useRef<string>()

  const steps = rows.map((r) => r.step)
  const journey: Journey = { ...meta, steps }
  const text = JSON.stringify(journey)
  const found = tried ? problems(journey) : []
  const problem = (field: string) => found.find((p) => p.step === undefined && p.field === field)
  const general = found.find((p) => p.step === undefined && !p.field)
  const notes = cautions(steps)
  const width = meta.widths.includes(readWidth) ? readWidth : (meta.widths[0] ?? phone)
  const sizes = [...new Set([...(original?.widths ?? []), phone, desktop])].sort((a, b) => a - b)
  const preview = review?.journey === text ? review : undefined
  const saveName = name ?? saved?.name ?? setupKey(meta.goal, "journey")
  const updating = !!saved && saveName === saved.name
  // A result describes a step only while it and every step before it are unchanged.
  const current = page?.steps.findIndex((s, i) => s !== JSON.stringify(steps[i])) ?? 0
  const valid = !page || page.reading.width !== width ? 0 : current < 0 ? page.steps.length : current
  const stale = !!page && (valid < page.steps.length || steps.length > page.steps.length)

  useEffect(() => {
    if (text !== JSON.stringify(fresh)) keepDraft(site.name, journey, saved)
    else keepDraft(site.name, undefined, saved)
  }, [text])
  useEffect(() => () => request.current?.abort(), [])
  useEffect(() => sidebar(panel.current), [])
  useLayoutEffect(() => {
    if (!preview || !panel.current) return
    revealPanel(panel.current)
  }, [preview])

  function edited() {
    setError("")
    setStatus("")
    setReview(undefined)
  }
  function update(value: Partial<Omit<Journey, "steps">>) {
    edited()
    setMeta({ ...meta, ...value })
  }
  function setSteps(value: Row[]) {
    edited()
    setRows(value)
  }
  function focusStep(index: number, field = "do") {
    requestAnimationFrame(() => {
      const box = editor.current?.querySelector<HTMLElement>(`[data-step="${index}"]`)
      const control =
        box?.querySelector<HTMLElement>(`[data-field="${field}"]`) ??
        editor.current?.querySelector<HTMLElement>(".journey-add")
      control?.focus()
    })
  }
  function add(step: Step) {
    setSteps([...rows, ...rowsFor([step])])
    focusStep(rows.length)
  }
  function pick(step: Step) {
    setSteps([...rows, ...rowsFor([step])])
    setStatus("Added step " + (rows.length + 1) + ". " + sentence(step) + ".")
  }
  function move(index: number, by: number) {
    const list = rows.slice()
    const [row] = list.splice(index, 1)
    list.splice(index + by, 0, row!)
    setSteps(list)
    setStatus("Moved to step " + (index + by + 1) + ".")
    // Follow the step, so that a keyboard user can keep moving it.
    requestAnimationFrame(() => {
      const box = editor.current?.querySelector(`[data-step="${index + by}"]`)
      const buttons = Array.from(box?.querySelectorAll<HTMLButtonElement>(".journey-tools button") ?? [])
      const same = buttons[by < 0 ? 0 : 1]
      ;(same?.disabled ? buttons[by < 0 ? 1 : 0] : same)?.focus()
    })
  }
  function remove(index: number) {
    setSteps(rows.filter((_, i) => i !== index))
    setStatus("Removed step " + (index + 1) + ".")
    focusStep(Math.min(index, rows.length - 2))
  }
  function reset() {
    setMeta({ ...fresh, steps: undefined })
    setRows(rowsFor(fresh.steps))
    setRestored(undefined)
    setPage(undefined)
    setTried(false)
    edited()
  }
  function reveal(list: ReturnType<typeof problems>) {
    setTried(true)
    const [p] = list
    if (!p) return false
    if (p.step !== undefined) focusStep(p.step, p.field)
    else
      requestAnimationFrame(() => {
        const control = p.field
          ? editor.current?.querySelector<HTMLElement>(`[name="${p.field}"]`)
          : editor.current?.querySelector<HTMLElement>(".journey-problem.general")
        control?.focus()
      })
    return true
  }
  async function read() {
    if (busy) return
    const list = steps.flatMap((step, index) => {
      const p = stepProblem(step)
      return p ? [{ step: index, ...p }] : []
    })
    if (reveal(list)) return
    const controller = new AbortController()
    request.current = controller
    setBusy("read")
    setError("")
    setStatus("Reading the page…")
    try {
      const input = { ...journey, widths: [width] }
      const reading = await api<PageReading>("journey/read", { journey: input, width }, controller.signal)
      if (controller.signal.aborted) return
      setPage({ reading, steps: steps.map((s) => JSON.stringify(s)) })
      setFilter("")
      const stopped = reading.steps.findIndex((s) => s.status === "stopped")
      setStatus(
        (stopped >= 0 ? "Stopped at step " + (stopped + 1) + ". " : "") +
          "Found " + plural(reading.items.length, "name") + " on the page.",
      )
    } catch (e) {
      if (controller.signal.aborted) setStatus("Stopped reading the page.")
      else {
        setStatus("")
        setError(message(e))
      }
    } finally {
      setBusy("")
    }
  }
  async function submit(action: "plan" | "save" | "run" | "once") {
    if (busy) return
    if (action === "plan" && reveal(problems(journey))) return
    setBusy(action)
    setError("")
    setStatus("")
    const here = location.hash
    try {
      if (action === "plan") {
        const result = await api<{ plan: Plan; token: string }>("journey/plan", {
          journey,
          edit: saved && { name: saved.name, updated: saved.updated },
        })
        setReview({ ...result, journey: text })
        return
      }
      if (!preview) return
      const { token } = preview
      if (action !== "once") {
        if (!/^[a-z][a-z0-9-]{0,47}$/.test(saveName))
          throw new Error("Start the test name with a lowercase letter. Use lowercase letters, digits and hyphens.")
        // Save and run can be tried again if only the run failed to start.
        if (stored.current !== token + saveName) {
          if (!updating && names.includes(saveName))
            throw new Error("That test name already exists. Choose another.")
          await api("save", { token, name: saveName, overwrite: updating || undefined })
          stored.current = token + saveName
          keepDraft(site.name, undefined, saved)
          await refresh()
        }
      }
      if (action === "save") {
        if (location.hash === here) location.hash = "#runs/deployment/" + site.name
        return
      }
      try {
        const run = await api<{ id: string }>("start", { token })
        if (location.hash === here) location.hash = "#runs/" + run.id
      } catch (e) {
        if (action === "once") throw e
        // The definition is safe. Another run may hold the browser for now.
        throw new Error("Saved as " + saveName + ", but the run didn't start. " + message(e))
      }
    } catch (e) {
      const problem = message(e)
      setError(problem)
      if (/expired|changed|already used/i.test(problem)) setReview(undefined)
    } finally {
      setBusy("")
    }
  }

  const listed = page?.reading
  const matches = (s: string) => s.toLowerCase().includes(filter.trim().toLowerCase())
  return (
    <>
      <p class="lede">
        <strong>{site.name}</strong> · {site.host}
      </p>
      {restored && (
        <Notice>
          Your unsaved draft is back.{" "}
          <button type="button" class="link" disabled={!!busy} onClick={reset}>
            {saved ? "Discard changes" : "Start over"}
          </button>
        </Notice>
      )}
      <div class="verify-columns">
        <div class="work-surface journey-editor" ref={editor}>
          <section class="verify-pad">
            <label>
              What does this journey prove?
              <input
                name="goal"
                value={meta.goal}
                maxLength={textLimit}
                disabled={!!busy}
                placeholder="Visitors can find a product by name"
                autoComplete="off"
                aria-invalid={!!problem("goal") || undefined}
                aria-describedby={problem("goal") ? "journey-goal-problem" : undefined}
                onInput={(e) => update({ goal: e.currentTarget.value })}
              />
            </label>
            {problem("goal") && <p class="journey-problem" id="journey-goal-problem">{problem("goal")!.text}</p>}
            <fieldset disabled={!!busy} aria-describedby={problem("widths") ? "journey-widths-problem" : undefined}>
              <legend>Screen size</legend>
              <div class="journey-sizes">
                {sizes.map((w) => (
                  <label key={w}>
                    <input
                      type="checkbox"
                      name="widths"
                      checked={meta.widths.includes(w)}
                      onChange={(e) =>
                        update({
                          widths: e.currentTarget.checked
                            ? [...meta.widths, w].sort((a, b) => a - b)
                            : meta.widths.filter((x) => x !== w),
                        })
                      }
                    />
                    <Icon name={w < 600 ? "phone" : "screen"} size={16} />
                    <span>{screen(w)} <small>{w} px</small></span>
                  </label>
                ))}
              </div>
            </fieldset>
            {problem("widths") && <p class="journey-problem" id="journey-widths-problem">{problem("widths")!.text}</p>}
            {meta.widths.length > 1 && (
              <p class="muted small">Every size runs the same steps. Build one journey per size if the menus differ.</p>
            )}
            {site.accounts.length > 0 && (
              <label class="journey-account">
                Visit as
                <select
                  value={meta.account ?? ""}
                  disabled={!!busy}
                  onChange={(e) => update({ account: e.currentTarget.value || undefined })}
                >
                  <option value="">Guest</option>
                  {site.accounts.map((id) => (
                    <option key={id} value={id}>{site.accountNames?.[id] ?? id}</option>
                  ))}
                </select>
              </label>
            )}
            {meta.account ? (
              <p class="muted small">Screenshots are off for signed-in tests.</p>
            ) : site.screenshots ? (
              <label class="checkbox">
                <input
                  type="checkbox"
                  checked={meta.screenshots}
                  disabled={!!busy}
                  onChange={(e) => update({ screenshots: e.currentTarget.checked })}
                />
                Keep screenshots as evidence
              </label>
            ) : (
              <p class="muted small">
                Screenshots are off for this site.{" "}
                <button type="button" class="link small" onClick={() => setPermissions(true)}>Change permissions</button>
              </p>
            )}
          </section>
          <section class="verify-pad">
            <h2>Steps</h2>
            <p class="muted small">
              Starts on the site's opening page. Use the words shown on the page and made-up values.
            </p>
            {!rows.length && (
              <div class="journey-start">
                <span class="muted small">Start from an example</span>
                <div class="row wrap">
                  {starters.map(([label, goal, steps]) => (
                    <button
                      key={label}
                      type="button"
                      class="btn"
                      disabled={!!busy}
                      onClick={() => {
                        update({ goal: meta.goal || goal })
                        setRows(rowsFor(steps))
                        focusStep(0)
                      }}
                    >
                      {label}
                    </button>
                  ))}
                </div>
              </div>
            )}
            <fieldset class="journey-list" disabled={!!busy} aria-label="Journey steps">
              <ol>
                {rows.map((row, index) => (
                  <StepEditor
                    key={row.id}
                    row={row}
                    index={index}
                    total={rows.length}
                    items={listed?.items ?? []}
                    problem={found.find((p) => p.step === index)}
                    result={index < valid ? page?.reading.steps[index] : undefined}
                    change={(step) => setSteps(rows.map((r) => (r === row ? { ...r, step } : r)))}
                    move={(by) => move(index, by)}
                    remove={() => remove(index)}
                  />
                ))}
              </ol>
              <div class="row wrap">
                <button
                  type="button"
                  class="btn journey-add"
                  disabled={rows.length >= stepLimit}
                  onClick={() => add(newStep("click"))}
                >
                  <Icon name="plus" size={15} /> Add action
                </button>
                <button
                  type="button"
                  class="btn"
                  disabled={rows.length >= stepLimit}
                  onClick={() => add(newStep("see"))}
                >
                  <Icon name="plus" size={15} /> Add check
                </button>
              </div>
            </fieldset>
            {general && <p class="journey-problem general" tabIndex={-1}>{general.text}</p>}
          </section>
        </div>
        <aside class="journey-side" aria-label={preview ? "Review" : "Page and preview"} ref={panel} tabIndex={-1}>
          {!preview && (
            <section class="work-surface verify-pad journey-page">
              <h2>What's on the page</h2>
              <p class="muted small">
                Opens the site{meta.account ? " with this account" : " as a guest"} at {width} px
                {steps.length ? ", runs " + plural(steps.length, "step") : ""} and lists the names it finds. Nothing is
                saved.
              </p>
              {meta.widths.length > 1 && (
                <label>
                  Read at
                  <select
                    value={width}
                    disabled={!!busy}
                    onChange={(e) => setReadWidth(Number(e.currentTarget.value))}
                  >
                    {meta.widths.map((w) => (
                      <option key={w} value={w}>{screen(w)} · {w} px</option>
                    ))}
                  </select>
                </label>
              )}
              <div class="row wrap">
                <button type="button" class="btn" disabled={!!busy} onClick={read}>
                  <Icon name="find" size={15} />
                  {busy === "read" ? "Reading…" : steps.length ? "Try steps and read page" : "Read the page"}
                </button>
                {busy === "read" && (
                  <button type="button" class="link" onClick={() => request.current?.abort()}>Stop</button>
                )}
              </div>
              {listed && (
                <>
                  <p class="small journey-where">
                    <b>{listed.path}</b> at {listed.width} px
                    {page!.steps.length > 0 && " after " + plural(listed.steps.filter((s) => s.status !== "stopped").length, "step")}
                    {stale && " · Your steps changed. Try them again to refresh this list."}
                  </p>
                  {!!listed.blocked.length && (
                    <Notice kind="warn">
                      The page made {plural(listed.blocked.length, "request")} outside this site's permissions. Runs
                      stay inconclusive while that happens.{" "}
                      <button type="button" class="link" onClick={() => setPermissions(true)}>Review requests</button>
                    </Notice>
                  )}
                  {listed.image && (
                    <img src={listed.image} alt={"The page at " + listed.width + " px when it was read"} />
                  )}
                  {listed.items.length + listed.text.length > 8 && (
                    <label>
                      Find a name
                      <input type="search" value={filter} onInput={(e) => setFilter(e.currentTarget.value)} />
                    </label>
                  )}
                  <PageList
                    items={listed.items.filter((i) => matches(i.name))}
                    text={listed.text.filter(matches)}
                    disabled={!!busy || rows.length >= stepLimit}
                    add={pick}
                  />
                  {listed.unnamed > 0 && (
                    <p class="muted small">
                      {plural(listed.unnamed, "control")} without a name can't be used in a journey. Screen readers can't
                      announce {listed.unnamed === 1 ? "it" : "them"} either.
                    </p>
                  )}
                  {listed.more && <p class="muted small">This page has more controls than the list can show.</p>}
                </>
              )}
            </section>
          )}
          <section class="work-surface verify-pad journey-review">
            <div class="row wrap spread">
              <h2>{preview ? "Review journey" : "Preview"}</h2>
              {preview && (
                <button
                  type="button"
                  class="link small"
                  disabled={!!busy}
                  onClick={() => {
                    edited()
                    editor.current?.querySelector<HTMLElement>("input")?.focus()
                  }}
                >
                  Edit steps
                </button>
              )}
            </div>
            {preview ? (
              <>
                <p class="journey-destination">
                  <strong>{preview.plan.destination}</strong>
                  <br />
                  {preview.plan.widths.map((w) => screen(w) + " " + w + " px").join(" · ")}
                  <br />
                  {preview.plan.account ? site.accountNames?.[preview.plan.account] ?? preview.plan.account : "Guest"} ·{" "}
                  {preview.plan.screenshots ? "Screenshots on" : "No screenshots"}
                </p>
                <p>Open the site, then</p>
                <ol>
                  {steps.map((step, i) => (
                    <li key={i} class={isCheck(step) ? "check" : ""}>
                      {isCheck(step) && <b>Check </b>}
                      {sentence(step)}
                      {notes.filter((n) => n.step === i).map((n) => <small key={n.text}>{n.text}</small>)}
                    </li>
                  ))}
                </ol>
                {notes.filter((n) => n.step === undefined).map((n) => <Notice key={n.text} kind="warn">{n.text}</Notice>)}
                <p class="muted small">
                  Stays on this site. No AI calls, purchases or scripts.{" "}
                  {site.agentWritePaths?.length
                    ? "This site allows changes at " + site.agentWritePaths.join(", ") + "."
                    : "The page can load data but can't save changes to the server."}
                </p>
                <label>
                  Test name
                  <input
                    value={saveName}
                    maxLength={48}
                    disabled={!!busy}
                    autoComplete="off"
                    autoCapitalize="none"
                    spellcheck={false}
                    onInput={(e) => {
                      setError("")
                      setName(e.currentTarget.value)
                    }}
                  />
                </label>
                <p class="muted small">
                  {saved
                    ? updating
                      ? "Replaces the saved steps. Earlier results stay in Runs. Change the name to keep both."
                      : "Saves a new test and keeps " + saved.name + "."
                    : "Use lowercase letters, digits and hyphens."}
                </p>
              </>
            ) : (
              <p class="muted small">See every step in plain words before anything runs. Doesn't contact the site.</p>
            )}
            {error && <Notice kind="error">{error}</Notice>}
            {preview ? (
              <div class="journey-buttons">
                <button type="button" class="btn primary" disabled={!!busy} onClick={() => submit("run")}>
                  <Icon name="play" />
                  {busy === "run" ? "Starting…" : updating ? "Update and run" : "Save and run"}
                </button>
                <button type="button" class="btn" disabled={!!busy} onClick={() => submit("save")}>
                  <Icon name="save" /> {busy === "save" ? "Saving…" : updating ? "Update test" : "Save test"}
                </button>
                <button type="button" class="link" disabled={!!busy} onClick={() => submit("once")}>
                  {busy === "once" ? "Starting…" : "Run once without saving"}
                </button>
              </div>
            ) : (
              <button type="button" class="btn primary" disabled={!!busy} onClick={() => submit("plan")}>
                {busy === "plan" ? "Checking…" : "Preview journey"} <Icon name="right" />
              </button>
            )}
          </section>
        </aside>
      </div>
      <p class="sr-only" role="status">{status}</p>
      {permissions && (
        <EnvironmentEditor
          setup={{ kind: "access", env: site }}
          blocked={listed?.blocked ?? []}
          refresh={refresh}
          close={() => setPermissions(false)}
        />
      )}
    </>
  )
}
