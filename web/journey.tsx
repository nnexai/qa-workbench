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
import { align, causeOf, changesFrom, closest, replacements, type Cause, type Changes } from "../src/journey-repair.ts"
import type { PageReading } from "../src/journey-run.ts"
import type { Catalog, Environment, Plan, Run } from "../src/model.ts"
import { EnvironmentEditor } from "./environment.tsx"
import { atWidths, newStep, PageList, ranOutcome, StepEditor, verdictOf, type Past, type Row } from "./journey-steps.tsx"
import { api, displayDate, Icon, Mark, message, Notice, type Refresh } from "./ui.tsx"
import { revealPanel, sidebar } from "./sidebar.ts"

type Saved = Catalog["cases"][number]
type Props = { data: Catalog; name: string; test?: string; refresh: Refresh }
const route = (site: string, test?: string, run?: string) =>
  "#runs/journey/" + site + (test || run ? "/" + (test ?? "") : "") + (run ? "/" + run : "")
const screen = (width: number) => (width < 600 ? "Phone" : width < 1000 ? "Tablet" : "Desktop")
const plural = (n: number, word: string) => n + " " + word + (n === 1 ? "" : "s")

// A one-off run leaves this page. Keep the draft for this browser tab only.
type Unsaved = {
  /** The saved version these steps started from. */
  base?: string
  journey: Journey
  /** When these steps were last edited. */
  at?: string
}
type Draft = Partial<Unsaved> & {
  /** The latest one-off run of this draft. */
  run?: string
  /** Older unsaved steps that nobody has opened or discarded yet. */
  aside?: Unsaved[]
}
// Storage can be full or disabled. Drafts then last until the page is reloaded.
const memory = new Map<string, string>()
function recall(key: string) {
  try {
    return memory.get(key) ?? sessionStorage.getItem(key) ?? undefined
  } catch {
    return
  }
}
/** False if the value won't survive a reload. */
function store(key: string, value?: string) {
  memory.delete(key)
  try {
    if (value === undefined) sessionStorage.removeItem(key)
    else sessionStorage.setItem(key, value)
    return true
  } catch {
    if (value !== undefined) memory.set(key, value)
    return value === undefined
  }
}
const usable = (value?: Partial<Unsaved>): value is Unsaved => Array.isArray(value?.journey?.steps)
function stored(key: string): Draft | undefined {
  try {
    const draft: Draft | null = JSON.parse(recall(key) ?? "null")
    if (!draft) return
    const aside = Array.isArray(draft.aside) ? draft.aside.filter(usable) : []
    if (usable(draft) || aside.length) return { ...draft, aside }
  } catch {
    /* A draft is a convenience. Start with the saved test or a blank one. */
  }
}
// An unsaved run that isn't from the current draft gets its own slot, so that
// opening an older result never replaces newer unsaved steps.
function draftKey(site: string, test?: string, run?: string) {
  const main = "qa-journey/" + site + "/" + (test ?? "")
  if (test || !run) return main
  const draft = stored(main)
  return !draft || draft.run === run ? main : main + "/" + run
}
// A one-off run of an edited saved test isn't that saved test. Remember where
// it came from, so that the correction can still update the right one.
const originKey = (run: string) => "qa-journey-run/" + run

/** Return from a result to the steps behind it, saved or not. */
export function EditRunJourney({ run, data }: { run: Run; data: Catalog }) {
  const cause = causeOf(run)
  if (!cause || !data.environments.some((e) => e.name === cause.journey.site && !e.builtin)) return null
  const { site } = cause.journey
  const name = run.saved ?? recall(originKey(run.id))
  const saved = data.cases.find((c) => c.name === name && c.request.target === site && fromRequest(c.request))
  const at = cause.issues.find((i) => i.step !== undefined)?.step
  return (
    <p>
      <a class="link" href={route(site, saved?.name, run.id)}>
        <Icon name="edit" size={15} /> Edit journey{at === undefined ? "" : " at step " + (at + 1)}
      </a>
    </p>
  )
}

type Evidence = Cause & { run: Run; /** Opened from this result, not looked up. */ chosen: boolean }
export function JourneyBuilder({ data, name, test, refresh }: Props) {
  const site = data.environments.find((e) => e.name === name && !e.builtin && !e.localOnly)
  // Hold the version that was opened. A background refresh must not replace
  // the steps being edited, or make a later save look up to date.
  const [saved] = useState(() => data.cases.find((c) => c.name === test && c.request.target === name))
  const original = saved && fromRequest(saved.request)
  const chosen = location.hash.split("/")[4]
  // Coming from the list, explain the last result of this exact definition.
  const [latest] = useState(() => (saved?.latest && saved.latest.verdict !== "pass" ? saved.latest.id : undefined))
  const wanted = chosen || latest
  const [loaded, setLoaded] = useState<{ id: string; evidence?: Evidence }>()
  useEffect(() => {
    if (!wanted) return
    let left = false
    const done = (evidence?: Evidence) => !left && setLoaded({ id: wanted, evidence })
    api<Run>("runs/" + encodeURIComponent(wanted)).then(
      (run) => {
        const cause = causeOf(run)
        done(cause?.journey.site === name ? { ...cause, run, chosen: !!chosen } : undefined)
      },
      () => done(),
    )
    return () => {
      left = true
    }
  }, [wanted])
  const ready = !wanted || loaded?.id === wanted
  return (
    <section class="page verification journey">
      <a class="link verification-back" href={"#runs/deployment" + (site ? "/" + name : "")}>
        <Icon name="back" size={15} /> Back to app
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
      ) : !ready ? (
        <p class="muted">Loading the result…</p>
      ) : (
        <>
          {chosen && !loaded?.evidence && (
            <Notice kind="warn">That result is no longer available. You can still edit the steps.</Notice>
          )}
          <Builder
            key={wanted}
            site={site}
            saved={saved}
            original={original}
            evidence={loaded?.evidence}
            cases={data.cases}
            refresh={refresh}
          />
        </>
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
  evidence,
  cases,
  refresh,
}: {
  site: Environment
  saved?: Saved
  original?: Journey
  evidence?: Evidence
  /** The latest saved tests, which can be newer than the opened one. */
  cases: Saved[]
  refresh: Refresh
}) {
  const phone = site.widths.find((w) => w < 600) ?? 390
  const desktop = site.widths.findLast((w) => w >= 600) ?? 1280
  // The version an update replaces. It moves on once this page saves.
  const [base, setBase] = useState(() => saved && original && { name: saved.name, updated: saved.updated, journey: original })
  const [key, setKey] = useState(() => draftKey(site.name, saved?.name, evidence?.run.id))
  const [kept] = useState(() => {
    const draft = stored(key)
    return draft && [draft, ...draft.aside!].every((d) => !d.journey || d.journey.site === site.name) ? draft : undefined
  })
  // A run without a saved test behind it has steps of its own. Edit what was measured.
  const measured = evidence?.chosen && (!saved || !evidence.run.saved) ? evidence.journey : undefined
  const fresh: Journey =
    base?.journey ?? measured ?? { site: site.name, goal: "", widths: [phone], screenshots: true, steps: [] }
  const differs = (d: Partial<Unsaved>) => usable(d) && JSON.stringify(d.journey) !== JSON.stringify(fresh)
  const [restored, setRestored] = useState(() => {
    if (kept?.journey && kept.base === saved?.updated && differs(kept)) return { journey: kept.journey, from: "draft" as const }
    if (!kept?.journey && measured && JSON.stringify(measured) !== JSON.stringify(fresh))
      return { journey: measured, from: "run" as const }
  })
  // Somebody saved the test after this draft began. Offer the draft instead of
  // dropping it, and compare it with the version it would now replace. It stays
  // available while the saved version is edited.
  const [aside, setAside] = useState<Unsaved[]>(() => [
    ...(kept?.aside ?? []).filter(differs),
    ...(kept && usable(kept) && kept.base !== saved?.updated && differs(kept)
      ? [{ base: kept.base, journey: kept.journey, at: kept.at }]
      : []),
  ])
  const [discarded, setDiscarded] = useState<Unsaved>()
  const [volatile, setVolatile] = useState(false)
  const first = restored?.journey ?? fresh
  const next = useRef(0)
  const rowsFor = (steps: Step[]): Row[] => steps.map((step) => ({ id: next.current++, step }))
  const [meta, setMeta] = useState({ ...first, steps: undefined })
  const [rows, setRows] = useState<Row[]>(() => rowsFor(first.steps))
  const [tried, setTried] = useState(false)
  const [review, setReview] = useState<Review>()
  const [name, setName] = useState<string>()
  const [page, setPage] = useState<{ reading: PageReading; steps: string[]; before?: number }>()
  // Read the page at the size that failed.
  const [readWidth, setReadWidth] = useState(evidence?.issues[0]?.widths[0] ?? first.widths[0] ?? phone)
  const [filter, setFilter] = useState("")
  const [busy, setBusy] = useState("")
  const [error, setError] = useState("")
  const [status, setStatus] = useState("")
  const [permissions, setPermissions] = useState(false)
  const editor = useRef<HTMLDivElement>(null)
  const panel = useRef<HTMLElement>(null)
  const request = useRef<AbortController>()
  const written = useRef<string>()
  const lastRun = useRef(kept?.run ?? (measured && evidence!.run.id))

  const steps = rows.map((r) => r.step)
  const journey: Journey = { ...meta, steps }
  const text = JSON.stringify(journey)
  const unsaved = text !== JSON.stringify(fresh)
  // Another window can save while this one is open. Never adopt that silently.
  const now = base && cases.find((c) => c.name === base.name && c.request.target === site.name)
  const newer = now && now.updated > base.updated ? fromRequest(now.request) : undefined
  const mine = unsaved && JSON.stringify(newer) !== text
  const found = tried ? problems(journey) : []
  const problem = (field: string) => found.find((p) => p.step === undefined && p.field === field)
  const general = found.find((p) => p.step === undefined && !p.field)
  const notes = cautions(steps)
  const width = meta.widths.includes(readWidth) ? readWidth : (meta.widths[0] ?? phone)
  const sizes = [...new Set([...fresh.widths, ...first.widths, phone, desktop])].sort((a, b) => a - b)
  const preview = review?.journey === text ? review : undefined
  const saveName = name ?? base?.name ?? setupKey(meta.goal, "journey")
  const updating = !!base && saveName === base.name
  const before = base?.journey ?? evidence?.journey
  const changes = preview && before ? changesFrom(before, journey) : undefined
  // A result describes a step only while it and every step before it are unchanged.
  const current = page?.steps.findIndex((s, i) => s !== JSON.stringify(steps[i])) ?? 0
  const valid = !page || page.reading.width !== width ? 0 : current < 0 ? page.steps.length : current
  // Follow each measured step to where it is now, so that its cause stays
  // beside it while steps are added, moved or corrected.
  const places = evidence ? align(evidence.journey.steps, steps) : []
  const past = new Map<number, Past>()
  for (const issue of evidence?.issues ?? []) {
    const at = issue.step === undefined ? -1 : places[issue.step]!
    if (at < 0) continue
    const was = evidence!.journey.steps[issue.step!]!
    const entry = past.get(at) ?? {
      run: evidence!.run.id,
      issues: [],
      was: JSON.stringify(was) === JSON.stringify(steps[at]) ? undefined : was,
    }
    entry.issues.push(issue)
    past.set(at, entry)
  }
  // Names from this reading describe a step only if no later action ran.
  const describes = (index: number) =>
    index < Math.min(valid, page?.reading.steps.length ?? 0) &&
    page!.steps.slice(index + 1, page!.reading.steps.length).every((s) => isCheck(JSON.parse(s)))
  const stopAt = page?.before === undefined ? -1 : rows.findIndex((r) => r.id === page.before)
  const stale = !!page && (valid < page.steps.length || steps.length > page.steps.length)

  const draftNow = (): Unsaved => ({ base: base?.updated, journey, at: new Date().toISOString() })
  function keep(always = false) {
    const own = unsaved || always
    const draft: Draft = { ...(own && draftNow()), run: lastRun.current, aside }
    return store(key, own || aside.length ? JSON.stringify(draft) : undefined)
  }
  // Keep each edit in the same task as the input event. An ordinary effect waits
  // for a frame, and a reload or Back on a busy computer can come first.
  useLayoutEffect(() => setVolatile(!keep(!!measured && !base)), [text, key, base, aside])
  const atRisk = volatile && (unsaved || aside.length > 0)
  useEffect(() => {
    if (!atRisk) return
    const warn = (e: BeforeUnloadEvent) => e.preventDefault()
    addEventListener("beforeunload", warn)
    return () => removeEventListener("beforeunload", warn)
  }, [atRisk])
  // Move focus with the edit. Waiting for a later animation frame can steal
  // the next keystroke from a control the user has already moved to.
  const afterEdit = useRef<() => void>()
  useLayoutEffect(() => {
    const focus = afterEdit.current
    afterEdit.current = undefined
    focus?.()
  })
  // The link promised this step. Show it once, before anything is edited.
  useLayoutEffect(() => {
    const at = evidence?.chosen ? [...past.keys()].sort((a, b) => a - b)[0] : undefined
    if (at !== undefined) showStep(at)
  }, [])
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
    afterEdit.current = () => {
      const box = editor.current?.querySelector<HTMLElement>(`[data-step="${index}"]`)
      const control =
        box?.querySelector<HTMLElement>(`[data-field="${field}"]`) ??
        editor.current?.querySelector<HTMLElement>(".journey-add")
      control?.focus()
    }
  }
  function showStep(index: number) {
    const box = editor.current?.querySelector<HTMLElement>(`[data-step="${index}"]`)
    box?.focus({ preventScroll: true })
    box?.scrollIntoView({ block: "start" })
  }
  function use(index: number, step: Step) {
    setSteps(rows.map((r, i) => (i === index ? { ...r, step } : r)))
    setStatus("Changed step " + (index + 1) + ". " + sentence(step) + ".")
    afterEdit.current = () => showStep(index)
  }
  function insert(index: number, step: Step) {
    setSteps([...rows.slice(0, index), ...rowsFor([step]), ...rows.slice(index)])
  }
  function add(step: Step) {
    setSteps([...rows, ...rowsFor([step])])
    focusStep(rows.length)
  }
  function pick(step: Step) {
    // A stopped draft lists the page as it was before the step that stopped.
    const at = stopAt < 0 ? rows.length : stopAt
    insert(at, step)
    setStatus("Added step " + (at + 1) + ". " + sentence(step) + ".")
  }
  function move(index: number, by: number) {
    const list = rows.slice()
    const [row] = list.splice(index, 1)
    list.splice(index + by, 0, row!)
    setSteps(list)
    setStatus("Moved to step " + (index + by + 1) + ".")
    // Follow the step, so that a keyboard user can keep moving it.
    afterEdit.current = () => {
      const box = editor.current?.querySelector(`[data-step="${index + by}"]`)
      const buttons = Array.from(box?.querySelectorAll<HTMLButtonElement>(".journey-tools button") ?? [])
      const same = buttons[by < 0 ? 0 : 1]
      ;(same?.disabled ? buttons[by < 0 ? 1 : 0] : same)?.focus()
    }
  }
  function remove(index: number) {
    setSteps(rows.filter((_, i) => i !== index))
    setStatus("Removed step " + (index + 1) + ".")
    focusStep(Math.min(index, rows.length - 2))
  }
  function load(value: Journey) {
    setMeta({ ...value, steps: undefined })
    setRows(rowsFor(value.steps))
    setRestored(undefined)
    setPage(undefined)
    setTried(false)
    edited()
    // The control that was used is gone. Continue at the top of the steps.
    afterEdit.current = () => editor.current?.querySelector<HTMLElement>("input")?.focus()
  }
  /** Open other unsaved steps. Edits already on screen are set aside, not lost. */
  function open(draft: Unsaved) {
    setAside([...aside.filter((d) => d !== draft), ...(unsaved ? [draftNow()] : [])])
    setDiscarded(undefined)
    load(draft.journey)
    setStatus("Your draft is open.")
  }
  function discard(value: Journey) {
    setDiscarded(unsaved ? draftNow() : undefined)
    load(value)
    if (unsaved) setStatus("Draft discarded.")
  }
  /** Continue from the version saved elsewhere, with these steps or without them. */
  function rebase(keepMine: boolean) {
    if (!now || !newer) return
    setBase({ name: now.name, updated: now.updated, journey: newer })
    if (keepMine) {
      edited()
      setStatus("Preview the journey to compare your steps with the saved version.")
      afterEdit.current = focusPreview
    } else discard(newer)
  }
  function focusPreview() {
    panel.current?.querySelector<HTMLElement>(".journey-review > .btn.primary")?.focus()
  }
  // A disabled button loses focus. Give it back unless the user moved on.
  function returnFocus(from: Element | null) {
    afterEdit.current = () => {
      if (document.activeElement && document.activeElement !== document.body) return
      if (from instanceof HTMLElement && from.isConnected) from.focus()
      else focusPreview()
    }
  }
  function reveal(list: ReturnType<typeof problems>) {
    setTried(true)
    const [p] = list
    if (!p) return false
    if (p.step !== undefined) focusStep(p.step, p.field)
    else
      afterEdit.current = () => {
        const control = p.field
          ? editor.current?.querySelector<HTMLElement>(`[name="${p.field}"]`)
          : editor.current?.querySelector<HTMLElement>(".journey-problem.general")
        control?.focus()
      }
    // A second preview of the same invalid draft need not render again.
    if (tried) {
      afterEdit.current?.()
      afterEdit.current = undefined
    }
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
    const from = document.activeElement
    request.current = controller
    setBusy("read")
    setError("")
    setStatus("Reading the page…")
    try {
      const input = { ...journey, widths: [width] }
      const reading = await api<PageReading>("journey/read", { journey: input, width }, controller.signal)
      if (controller.signal.aborted) return
      const stopped = reading.steps.findIndex((s) => s.status === "stopped")
      setPage({ reading, steps: steps.map((s) => JSON.stringify(s)), before: rows[stopped]?.id })
      setFilter("")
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
      returnFocus(from)
      setBusy("")
    }
  }
  async function submit(action: "plan" | "save" | "run" | "once") {
    if (busy) return
    if (action === "plan" && reveal(problems(journey))) return
    setBusy(action)
    setError("")
    setStatus("")
    let here = location.hash
    const from = document.activeElement
    try {
      if (action === "plan") {
        const result = await api<{ plan: Plan; token: string }>("journey/plan", {
          journey,
          edit: base && { name: base.name, updated: base.updated },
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
        if (written.current !== token + saveName) {
          if (!updating && cases.some((c) => c.name === saveName))
            throw new Error("That test name already exists. Choose another.")
          const { updated } = await api<{ updated: string }>("save", { token, name: saveName, overwrite: updating || undefined })
          written.current = token + saveName
          // An older draft of another test stays with that test.
          if (!updating) {
            store(key, aside.length ? JSON.stringify({ aside } satisfies Draft) : undefined)
            setAside([])
          }
          // If the run can't start, further edits belong to this version.
          setKey(draftKey(site.name, saveName))
          setBase({ name: saveName, updated, journey })
          setRestored(undefined)
          setDiscarded(undefined)
          if (action === "run" && location.hash === here) {
            here = route(site.name, saveName, evidence?.run.id)
            history.replaceState(history.state, "", here)
          }
          await refresh()
        }
      }
      if (action === "save") {
        if (location.hash === here) location.hash = "#runs/deployment/" + site.name
        return
      }
      try {
        const run = await api<{ id: string }>("start", { token })
        if (action === "once") {
          lastRun.current = run.id
          if (base) store(originKey(run.id), base.name)
          keep(!base)
        }
        if (location.hash === here) location.hash = "#runs/" + run.id
      } catch (e) {
        if (action === "once") throw e
        // The definition is safe. Another run may hold the browser for now.
        throw new Error("Saved as " + saveName + ", but the run didn't start. " + message(e))
      }
    } catch (e) {
      const problem = message(e)
      const conflict = /^The saved test changed/.test(problem)
      setError(conflict ? "The saved test changed since you opened it. Nothing was replaced and your steps are still here." : problem)
      if (/expired|changed|already used/i.test(problem)) setReview(undefined)
      returnFocus(from)
      // Fetch the other version, so that the choice below can be made now.
      if (conflict) void refresh()
    } finally {
      setBusy("")
    }
  }

  const listed = page?.reading
  // An unchanged journey that now works needs another run, not an edit.
  const failing = evidence?.issues.flatMap((i) => (i.step === undefined ? [] : [places[i.step]!])) ?? []
  const worksNow =
    !!page && !!evidence && failing.length > 0 && JSON.stringify(evidence.journey.steps) === JSON.stringify(steps) &&
    valid > Math.max(...failing) &&
    evidence.issues.every((i) => i.widths.every((w) => w === page.reading.width)) &&
    page.reading.steps.every((s) => s.status === "done" || s.status === "pass")
  const matches = (s: string) => s.toLowerCase().includes(filter.trim().toLowerCase())
  return (
    <>
      <p class="lede">
        <strong>{site.name}</strong> · {site.host}
      </p>
      {evidence && (
        <RunCause
          evidence={evidence}
          places={places}
          steps={steps}
          changed={!!saved && !!original && !!evidence.run.saved && JSON.stringify(evidence.journey.steps) !== JSON.stringify(original.steps)}
          works={worksNow}
          show={showStep}
          permissions={() => setPermissions(true)}
        />
      )}
      {restored && (
        <Notice>
          {restored.from === "draft"
            ? "Your unsaved draft is back."
            : "These are the steps from the run. They differ from the saved test."}{" "}
          <button type="button" class="link" disabled={!!busy} onClick={() => discard(fresh)}>
            {base ? (restored.from === "draft" ? "Discard changes" : "Use the saved steps") : measured ? "Use the steps from the run" : "Start over"}
          </button>
        </Notice>
      )}
      {aside.map((draft, i) => (
        <Notice key={i} kind="warn">
          <span id={"journey-aside-" + i}>
            {draft.base === base?.updated
              ? "Another unsaved draft is set aside."
              : "This test was saved again after you started a draft."}
            {!unsaved && base && " You see the saved version."}
            {draft.at && " The draft was last edited " + displayDate(draft.at) + "."}
          </span>{" "}
          <button type="button" class="link" aria-describedby={"journey-aside-" + i} disabled={!!busy} onClick={() => open(draft)}>
            Open your draft
          </button>{" "}
          <button
            type="button"
            class="link"
            aria-describedby={"journey-aside-" + i}
            disabled={!!busy}
            onClick={() => {
              setAside(aside.filter((d) => d !== draft))
              setDiscarded(draft)
              setStatus("Draft discarded.")
              afterEdit.current = () => document.querySelector<HTMLElement>(".journey-undo")?.focus()
            }}
          >
            Discard it
          </button>
        </Notice>
      ))}
      {discarded && (
        <Notice>
          Draft discarded.{" "}
          <button type="button" class="link journey-undo" disabled={!!busy} onClick={() => open(discarded)}>Bring it back</button>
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
                    past={past.get(index)}
                    fixes={
                      describes(index) && page!.reading.steps[index]!.status === "stopped"
                        ? replacements(row.step, page!.reading.items)
                        : []
                    }
                    near={
                      describes(index) && !["done", "pass"].includes(page!.reading.steps[index]!.status)
                        ? closest(row.step, page!.reading)
                        : undefined
                    }
                    use={(step) => use(index, step)}
                    insert={
                      rows.length < stepLimit
                        ? () => {
                            insert(index, newStep("click"))
                            focusStep(index)
                          }
                        : undefined
                    }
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
                  {stopAt >= 0 && (
                    <p class="muted small">New steps go before step {stopAt + 1}, where the journey stopped.{" "}
                      <button type="button" class="link" onClick={() => showStep(stopAt)}>Show step {stopAt + 1}</button>
                    </p>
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
                      {changes?.was.has(i) && (
                        <small class="was">{changes.was.get(i) ? "Was: " + sentence(changes.was.get(i)!) : "New step"}</small>
                      )}
                      {notes.filter((n) => n.step === i).map((n) => <small key={n.text}>{n.text}</small>)}
                    </li>
                  ))}
                </ol>
                {changes && <ReviewChanges changes={changes} saved={!!base} />}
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
                  {base
                    ? updating
                      ? "Replaces the saved steps. Earlier results stay in Results. Change the name to keep both."
                      : "Saves a new test and keeps " + base.name + "."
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
            {/* Below the buttons, so that a background refresh never moves them. */}
            <div class="journey-draft" role="status">
              {newer && (
                <Notice kind="warn">
                  {base!.name} was saved again outside this page on {displayDate(now!.updated)}.{" "}
                  {mine ? "Your edits are not in that version. " : unsaved ? "It has the same steps. " : "You see the earlier version. "}
                  {mine && (
                    <>
                      <button type="button" class="link" disabled={!!busy} onClick={() => rebase(true)}>
                        Keep my steps and compare
                      </button>{" "}
                    </>
                  )}
                  <button type="button" class="link" disabled={!!busy} onClick={() => rebase(unsaved && !mine)}>
                    Use the saved version
                  </button>
                </Notice>
              )}
              {atRisk && (
                <Notice kind="warn">
                  This browser can't store your draft. Save the journey before you reload or close this page.
                </Notice>
              )}
            </div>
          </section>
        </aside>
      </div>
      <p class="sr-only" role="status">{status}</p>
      {permissions && (
        <EnvironmentEditor
          setup={{ kind: "access", env: site }}
          blocked={[...new Set([...(listed?.blocked ?? []), ...(evidence?.blocked ?? [])])]}
          refresh={refresh}
          close={() => setPermissions(false)}
        />
      )}
    </>
  )
}

/** Name what the run measured and the step to open. The verdict stays with the run. */
function RunCause({
  evidence,
  places,
  steps,
  changed,
  works,
  show,
  permissions,
}: {
  evidence: Evidence
  places: number[]
  steps: Step[]
  changed: boolean
  works: boolean
  show: (index: number) => void
  permissions: () => void
}) {
  const { run, journey, issues, blocked } = evidence
  if (!issues.length && !blocked.length) return null
  const stopped = issues.some((i) => i.status === "stopped")
  const failed = issues.some((i) => i.status === "fail")
  const shown = issues.slice(0, 3)
  return (
    <section class="work-surface journey-cause" aria-labelledby="journey-cause">
      <div class="row wrap spread">
        <h2 id="journey-cause">What the run found</h2>
        <a class="link small" href={"#runs/" + run.id}>View result · {displayDate(run.started)}</a>
      </div>
      {issues.length > 0 && (
        <ul>
          {shown.map((issue) => {
            const at = issue.step === undefined ? -1 : places[issue.step]!
            const was = issue.step === undefined ? undefined : journey.steps[issue.step]!
            const value = verdictOf(issue.status)
            const edited = was && at >= 0 && JSON.stringify(was) !== JSON.stringify(steps[at])
            return (
              <li key={issue.step + issue.status + issue.note}>
                <Mark value={value} decorative />
                <div>
                  <b>{ranOutcome(issue.status)}</b>
                  {atWidths(issue.widths)}
                  {was && " · " + sentence(was)}
                  <br />
                  <span class="muted">{issue.note}</span>
                  {was && (
                    <div>
                      {at < 0 ? (
                        <span class="muted">This step is no longer in the journey.</span>
                      ) : (
                        <button type="button" class="link" onClick={() => show(at)}>
                          Go to step {at + 1}{edited ? " · Changed" : ""}
                        </button>
                      )}
                    </div>
                  )}
                </div>
              </li>
            )
          })}
        </ul>
      )}
      {issues.length > shown.length && (
        <p class="muted small">{plural(issues.length - shown.length, "more problem")} marked beside the steps.</p>
      )}
      {works ? (
        <p class="small"><b>These steps work now without a change.</b> Run the journey again before you edit it.</p>
      ) : (
        <p class="muted small">
          {stopped && "Steps after a stop have no result. "}
          {failed
            ? "If the site is wrong, keep the check and fix the site. Change the check only if visitors should see something else."
            : stopped && "Try the steps to see what the page offers there now."}
        </p>
      )}
      {changed && <p class="muted small">The saved test changed after this run.</p>}
      {blocked.length > 0 && (
        <p class="small">
          The run also blocked {plural(blocked.length, "request")}, which can leave parts of a page missing.{" "}
          <button type="button" class="link" onClick={permissions}>Review requests</button>
        </p>
      )}
    </section>
  )
}

/** Say plainly whether an edit moved the goalposts. */
function ReviewChanges({ changes, saved }: { changes: Changes; saved: boolean }) {
  if (!changes.any) return saved ? <p class="muted small">No changes to the saved steps.</p> : null
  const { removed, widths, goal, expectation, was } = changes
  return (
    <>
      {(removed.length > 0 || widths.length > 0 || goal !== undefined) && (
        <ul class="journey-dropped">
          {removed.map((step, i) => <li key={i}>Removed: {isCheck(step) && "Check "}{sentence(step)}</li>)}
          {widths.length > 0 && <li>No longer runs{atWidths(widths)}</li>}
          {goal !== undefined && <li>The goal was: {goal}</li>}
        </ul>
      )}
      {expectation ? (
        <Notice kind="warn">
          <strong>This changes what the test expects.</strong> A pass won't mean the earlier expectation was met.
        </Notice>
      ) : (
        (was.size > 0 || removed.length > 0) && (
          <p class="muted small">Every earlier check is unchanged.</p>
        )
      )}
    </>
  )
}
