import { useEffect, useLayoutEffect, useRef, useState } from "preact/hooks"
import type { androidList } from "../src/android/registry.ts"
import type { Catalog, Environment } from "../src/model.ts"
import { DuplicateField, parseJson } from "../src/request-json.ts"
import type { DeploymentEntry } from "../src/verify/deployments.ts"
import type { Preview, Subject } from "../src/verify/plan.ts"
import type { Progress } from "../src/verify/run.ts"
import { newRelease, ReleaseFields, releaseInput, type ReleaseChoice } from "./release-fields.tsx"
import { WindowPlan } from "./release-window.tsx"
import { api, Icon, jumpTo, message, Notice } from "./ui.tsx"
import { count, errorBox, Inspect, Layout, runnable, runReport } from "./verify-shared.tsx"
import { sidebar } from "./sidebar.ts"
import { networkLabel, StagingApproval, useStagingApproval } from "./staging.tsx"

const maxSites = 10
export const maxPhones = 4
const fileName = "qa-suite.json"

// tests is undefined when the whole environment is selected, which also
// covers tests saved later. A list always means exactly those tests.
type Settings = { tests?: string[]; pin: boolean; release: ReleaseChoice }
type Draft = { title: string; window: boolean; phones: string[]; sites: string[]; settings: Record<string, Settings> }
type Input = { format: "qa.verify/v1"; title?: string; deployments: DeploymentEntry[]; releaseWindow?: true }
const empty: Draft = { title: "", window: false, phones: [], sites: [], settings: {} }
const size = ({ phones, sites }: Draft) => phones.length + sites.length
const initial = (): Settings => ({ pin: false, release: newRelease() })

function request({ title, window, phones, sites, settings }: Draft): Input {
  return {
    format: "qa.verify/v1",
    title: title.trim() || undefined,
    deployments: [
      ...phones.map((android) => ({ android })),
      ...sites.map((environment) => {
        const { tests, pin, release } = settings[environment]!
        return { environment, tests, ...(pin && releaseInput(release)) }
      }),
    ],
    ...(window && { releaseWindow: true as const }),
  }
}
// Only used for a request that the local API has already accepted.
function draftFrom({ title = "", deployments, releaseWindow }: Input): Draft {
  const draft: Draft = { title, window: !!releaseWindow, phones: [], sites: [], settings: {} }
  for (const entry of deployments) {
    if ("android" in entry) draft.phones.push(entry.android)
    else {
      const { environment, tests, release, waitSeconds: wait = 0 } = entry
      draft.sites.push(environment)
      draft.settings[environment] = {
        tests, pin: !!release, release: release ? { ...release, wait } : newRelease(),
      }
    }
  }
  return draft
}
const same = (a: Draft, b: Draft) => JSON.stringify(request(a)) === JSON.stringify(request(b))

// Keep the selection while this tab is open, so a visit to a site or a report
// does not lose it. A new shape needs a new key.
const draftKey = "qa-suite-draft-1"
function recall(): Draft {
  try {
    const draft: Draft | null = JSON.parse(sessionStorage.getItem(draftKey) ?? "null")
    const strings = (list: unknown) => Array.isArray(list) && list.every((s) => typeof s === "string")
    if (!draft || typeof draft.title !== "string" || typeof draft.window !== "boolean" ||
        !strings(draft.phones) || !strings(draft.sites) || !draft.settings ||
        typeof draft.settings !== "object" || Array.isArray(draft.settings) ||
        draft.sites.some((site) => !Object.hasOwn(draft.settings, site))) return empty
    for (const setting of Object.values(draft.settings)) {
      if (typeof setting?.pin !== "boolean" || (setting.tests !== undefined && !strings(setting.tests))) return empty
      const release = setting.release
      if (typeof release?.expected !== "string" || typeof release.source !== "string" ||
          typeof release.path !== "string" || !Number.isFinite(release.wait)) return empty
    }
    return draft
  } catch {
    return empty
  }
}
function remember(draft: Draft) {
  try {
    sessionStorage.setItem(draftKey, JSON.stringify(draft))
  } catch {} // The page still works without storage.
}
// A link can open one exact selection at its review. Nothing runs from a link.
export const suiteLink = (sites: { environment: string; tests: string[] }[]) =>
  "#runs/suite/" + sites.map((s) => s.environment + ":" + s.tests.join(",")).join("/")
// "=" cannot occur in an environment name, so this never hides a website.
export const phoneSuiteLink = (journeys: string[]) => "#runs/suite/android=" + journeys.join(",")
export function suitePreset(...parts: (string | undefined)[]): DeploymentEntry[] | undefined {
  const sites = parts.flatMap((part): DeploymentEntry[] => {
    if (part?.startsWith("android=")) return part.slice(8).split(",").map((android) => ({ android }))
    const [environment, tests] = part?.split(":") ?? []
    return environment ? [{ environment, tests: tests?.split(",") ?? [] }] : []
  })
  return sites.length ? sites : undefined
}
const guardedSites = ({ sites, settings }: Draft) => sites.filter((s) => settings[s]!.pin)
type Gap = { text: string; site?: string }
function missing(draft: Draft): Gap | undefined {
  const { phones, sites, settings, window } = draft
  if (!size(draft)) return { text: "Select an Android app or a website to begin." }
  const extra = phones.length - maxPhones
  if (extra > 0) return { text: "Remove " + count(extra, "Android journey") + " to continue." }
  for (const site of sites) {
    const { tests, pin, release } = settings[site]!
    if (tests && !tests.length) return { text: "Select at least one test for " + site + ".", site }
    if (pin && !release.expected.trim()) return { text: "Enter the expected release ID for " + site + ".", site }
    if (pin && !release.path) return { text: "Enter the JSON pointer for " + site + ".", site }
  }
  // Never drop a requested guarantee because its last release check was removed.
  if (window && !guardedSites(draft).length)
    return { text: "Check the release ID on at least one site, or turn off the suite-wide check." }
}
// Name what a selection covers now and whether it can grow. "All" alone would
// hide the difference between a fixed list and one that follows the site.
function scopeOf(tests: string[] | undefined, saved: string[]) {
  if (!tests) return count(saved.length, "test") + " + later"
  const found = tests.filter((t) => saved.includes(t)).length
  const lost = tests.length - found
  return found + " of " + count(saved.length, "test") + (lost ? ", " + lost + " missing" : "")
}
const siteId = (name: string) => "suite-site-" + name
const phoneId = (name: string) => "suite-phone-" + name
/** Go to the first field that still needs a value, or to the choice itself. */
function show(id: string) {
  const row = document.getElementById(id)
  if (!row) return
  const empty = [...row.querySelectorAll<HTMLInputElement>(".release-choice input:not([type=checkbox])")].find((i) => !i.value.trim())
  const target = empty ?? row.querySelector("input")!
  target.focus({ preventScroll: true })
  target.scrollIntoView({ block: "center" })
}

function SiteOptions({ name, site, tests: saved, draft, busy, change }: {
  name: string
  site?: Environment
  tests: Catalog["cases"]
  draft: Draft
  busy: boolean
  change: (draft: Draft) => void
}) {
  const settings = draft.settings[name]!
  const known = new Map(saved.map((t) => [t.name, t]))
  const all = [...known.keys()].sort()
  const names = [...all, ...(settings.tests ?? []).filter((t) => !known.has(t))]
  const chosen = settings.tests ?? all
  const set = (part: Partial<Settings>) =>
    change({ ...draft, settings: { ...draft.settings, [name]: { ...settings, ...part } } })
  const pinned = draft.sites.filter((s) => s !== name && draft.settings[s]!.pin)
  const { expected } = settings.release
  const differs = expected && pinned.some((s) => draft.settings[s]!.release.expected !== expected)
  function copyRelease() {
    const settings = { ...draft.settings }
    for (const s of pinned) settings[s] = { ...settings[s]!, release: { ...settings[s]!.release, expected } }
    change({ ...draft, settings })
  }
  return (
    <div class="suite-options" role="group" aria-label={"Options for " + name}>
      <details>
        <summary>
          {settings.tests ? scopeOf(settings.tests, all).replace(/tests?/, "$& selected") : count(all.length, "saved test") + ", and any saved later"}
        </summary>
        {/* Only this choice makes a selection grow. Selecting each test does not. */}
        <label class="verify-option suite-follow">
          <input type="checkbox" checked={!settings.tests} disabled={busy}
            onChange={(e) => set({ tests: e.currentTarget.checked ? undefined : all })} />
          <span>
            <b>Every saved test, including later ones</b>
            <small>When off, only the tests selected below count.</small>
          </span>
        </label>
        <div class="row wrap">
          <button class="link small" disabled={busy || all.every((t) => chosen.includes(t))} onClick={() => set({ tests: names })}>Select all</button>
          <button class="link small" disabled={busy || !chosen.length} onClick={() => set({ tests: [] })}>Clear</button>
        </div>
        {names.map((test) => {
          const current = known.get(test)
          return (
            <label class="verify-option" key={test}>
              <input type="checkbox" checked={chosen.includes(test)} disabled={busy}
                onChange={(e) => set({ tests: names.filter((n) => n === test ? e.currentTarget.checked : chosen.includes(n)) })} />
              <span>
                <b>{test}</b>
                <small>{current ? current.request.goal : "Not a saved test for this environment."}</small>
              </span>
            </label>
          )
        })}
      </details>
      <div class="release-choice">
        <label class="verify-option">
          <input type="checkbox" checked={settings.pin} disabled={busy}
            onChange={(e) => {
              const pin = e.currentTarget.checked
              const shared = pinned.map((s) => draft.settings[s]!.release.expected).find(Boolean)
              set({ pin, release: { ...settings.release, expected: expected || shared || "" } })
            }} />
          <span>Check the release ID on {name}</span>
        </label>
        {settings.pin && (
          <>
            <ReleaseFields sources={site?.sources} value={settings.release} disabled={busy} onChange={(release) => set({ release })} />
            {differs && (
              <button class="link small" disabled={busy} onClick={copyRelease}>
                Use {expected} for every release check
              </button>
            )}
          </>
        )}
      </div>
    </div>
  )
}

function SelectedRow({ name, at, scope, lost, busy, remove }: {
  name: string
  at: string
  scope: string
  lost: boolean
  busy: boolean
  remove: (button: HTMLElement) => void
}) {
  return (
    <li>
      <div>
        <span>
          <button class="suite-name" title={"Show " + name + " in the list"} onClick={() => show(at)}>{name}</button>
          <small class={lost || scope.includes(" missing") ? "suite-lost" : ""}>{lost ? "Not on this machine" : scope}</small>
        </span>
        <button class="suite-remove" aria-label={"Remove " + name} disabled={busy} onClick={(e) => remove(e.currentTarget)}>
          <Icon name="cross" size={14} />
        </button>
      </div>
    </li>
  )
}

const readyTests = (s: Subject) =>
  s.kind === "environment" && !("blocked" in s) ? s.plan.tests.filter((t) => t.status === "ready").map((t) => t.name) : []
const incomplete = (s: Subject) =>
  "blocked" in s || (s.kind === "environment" && (!s.plan.tests.length || readyTests(s).length < s.plan.tests.length))
// Two names can point at one host or repeat one journey. That may be
// deliberate, but it is an easy way to believe something else was covered.
function shared(subjects: Subject[], key: (s: Subject) => string | undefined) {
  const found = new Map<string, string[]>()
  for (const s of subjects) {
    const value = key(s)
    if (value) found.set(value, [...(found.get(value) ?? []), s.id])
  }
  return [...found].filter(([, names]) => names.length > 1)
}
const host = (s: Subject) => (s.kind === "environment" && !("blocked" in s) ? s.plan.host : undefined)
const journey = (s: Subject) => (s.kind === "android" && !("blocked" in s) ? s.plan.identity : undefined)

export function Suite({ data, preset }: { data: Catalog; preset?: DeploymentEntry[] }) {
  // A link opens its own selection and leaves the remembered one alone until
  // the user starts to change it.
  const [linked, setLinked] = useState(!!preset)
  const [draft, setDraft] = useState<Draft>(() => preset ? empty : recall())
  const [earlier, setEarlier] = useState<Draft>()
  const [review, setReview] = useState<{ input: Input; plan: Preview; file?: string }>()
  const approval = useStagingApproval(review?.plan)
  const [apps, setApps] = useState<ReturnType<typeof androidList>>()
  const [appError, setAppError] = useState("")
  const [error, setError] = useState("")
  const [loadError, setLoadError] = useState("")
  const [busy, setBusy] = useState(false)
  const [opening, setOpening] = useState(!!preset)
  const heading = useRef<HTMLHeadingElement>(null)
  const selected = useRef<HTMLHeadingElement>(null)
  const file = useRef<HTMLInputElement>(null)
  // The review has its own history entry, so Back returns to the selection.
  const pushed = useRef(false)
  // Read again after each review, since a build can move in the meantime.
  useEffect(() => {
    if (review) return
    const ctrl = new AbortController()
    api<ReturnType<typeof androidList>>("android", undefined, ctrl.signal)
      .then((list) => { setApps(list); setAppError("") })
      .catch((e) => { if (!ctrl.signal.aborted) setAppError(message(e)) })
    return () => ctrl.abort()
  }, [!!review])
  useEffect(() => {
    if (preset) void open({ format: "qa.verify/v1", deployments: preset }).finally(() => setOpening(false))
    const back = () => {
      if (!pushed.current) return
      pushed.current = false
      setReview(undefined)
      setError("")
    }
    addEventListener("popstate", back)
    return () => removeEventListener("popstate", back)
  }, [])
  // Before paint. A delayed effect is dropped if the user leaves at once.
  useLayoutEffect(() => {
    if (!linked) remember(draft)
  }, [draft, linked])
  // Move to the review when it opens or changes, and back to the page title
  // when it closes. Skip the first render.
  const opened = useRef(false)
  useLayoutEffect(() => {
    if (review || opened.current) heading.current?.focus()
    opened.current = !!review
  }, [review])

  const configured = data.environments.filter((e) => !e.localOnly && !e.builtin)
  const names = [...configured.map((e) => e.name), ...draft.sites.filter((s) => !configured.some((e) => e.name === s))]
  const journeys = apps?.journeys ?? []
  const unregistered = apps || appError ? draft.phones.filter((name) => !journeys.some((j) => j.name === name)) : []
  const savedFor = (name: string) => data.cases.filter((t) => t.request.target === name).map((t) => t.name)
  const picked = journeys.filter((j) => draft.phones.includes(j.name))
  const mixed = [...new Set(picked.map((j) => j.package))]
    .map((id) => ({ id, group: picked.filter((j) => j.package === id) }))
    .filter(({ group }) => group.some((j) => j.sha256 !== group[0]!.sha256))
  const gap = missing(draft)
  const guarded = guardedSites(draft)

  function edit(next: Draft) {
    setDraft(next)
    setError("")
    setLoadError("")
  }
  /** Swap the whole selection and offer the one it replaced. */
  function replace(next: Draft) {
    const before = linked ? recall() : draft
    setEarlier(size(before) && !same(before, next) ? before : undefined)
    edit(next)
  }
  function toggle(name: string, on: boolean) {
    edit({
      ...draft,
      sites: on ? [...draft.sites, name] : draft.sites.filter((s) => s !== name),
      settings: { ...draft.settings, [name]: draft.settings[name] ?? initial() },
    })
  }
  function togglePhone(name: string, on: boolean) {
    edit({ ...draft, phones: on ? [...draft.phones, name] : draft.phones.filter((p) => p !== name) })
  }
  /** Remove from the summary and keep the keyboard next to the removed row. */
  function drop(button: HTMLElement, remove: () => void) {
    const row = button.closest("li")!
    const next = (row.nextElementSibling ?? row.previousElementSibling)?.querySelector<HTMLElement>(".suite-remove")
    ;(next ?? selected.current)?.focus()
    remove()
  }
  // The address stops naming the link once its selection can be changed.
  function detach() {
    if (!linked) return
    setLinked(false)
    window.history.replaceState(null, "", "#runs/suite")
  }
  function change(next = draft) {
    if (linked) replace(next)
    else setDraft(next)
    if (pushed.current) return window.history.back()
    detach()
    setReview(undefined)
    setError("")
  }
  async function preview(next: Draft, input = request(next)) {
    approval.clear()
    setBusy(true)
    setError("")
    try {
      const plan = await api<Preview>("verify/plan", input)
      setDraft(next)
      if (!review) {
        window.history.pushState(null, "", location.href)
        pushed.current = true
      }
      setReview({ input, plan })
    } catch (e) {
      setError(message(e))
    } finally {
      setBusy(false)
    }
  }
  /** Open a file or link. Until the local API accepts it, nothing changes. */
  async function open(input: Input, file?: string) {
    const phones = input.deployments.flatMap((s) => (typeof s === "object" && s && "android" in s ? [s] : []))
    // Too many journeys can be corrected here. Check everything else first.
    const extra = phones.every((p) => typeof p.android === "string" && Object.keys(p).length === 1) &&
      new Set(phones.map((p) => p.android)).size === phones.length ? phones.slice(maxPhones) : []
    setBusy(true)
    setLoadError("")
    setError("")
    try {
      const deployments = input.deployments.filter((s) => !extra.some((p) => p === s))
      const plan = await api<Preview>("verify/plan", extra.length ? { ...input, deployments } : input)
      const next = draftFrom(input)
      if (preset && linked && !extra.length) setDraft(next)
      else replace(next)
      if (extra.length) {
        detach()
        return setLoadError("A suite can run up to " + maxPhones + " Android journeys and this selection has " + phones.length +
          ". Remove " + extra.length + ", or run the rest in a second suite.")
      }
      if (!linked) {
        window.history.pushState(null, "", location.href)
        pushed.current = true
      }
      setReview({ input, plan, file })
    } catch (e) {
      if (linked) {
        setDraft(recall())
        detach()
      }
      setLoadError((linked ? "This link could not be opened. " : "") + message(e))
    } finally {
      setBusy(false)
    }
  }
  async function load(f?: File) {
    if (file.current) file.current.value = ""
    if (!f) return
    if (f.size > 256 * 1024) return setLoadError("Choose a JSON selection smaller than 256 KiB.")
    let input: Input
    try {
      input = parseJson(await f.text())
    } catch (e) {
      return setLoadError(e instanceof DuplicateField ? e.message : "Choose a release suite saved as JSON.")
    }
    if (!Array.isArray(input?.deployments))
      return setLoadError("This file has no deployments list. Open project requests under Projects, Combined reports.")
    await open(input, f.name)
  }
  async function run() {
    if (!review || busy || !approval.ready) return
    setBusy(true)
    setError("")
    try {
      const job = await api<Progress>("verify/start", { input: review.input, expect: review.plan.stamp, ...approval.take() })
      // Back from the report returns to the selection, not to a used review.
      if (pushed.current) location.replace(runReport(job.id))
      else location.hash = runReport(job.id)
    } catch (e) {
      setError(message(e))
    } finally {
      setBusy(false)
    }
  }
  function keepReady(id: string, tests: string[]) {
    const settings = { ...draft.settings, [id]: { ...draft.settings[id]!, tests } }
    void preview({ ...draft, settings })
  }
  function leaveOut({ kind, id }: Subject) {
    const next = kind === "android" ? { ...draft, phones: draft.phones.filter((p) => p !== id) }
      : { ...draft, sites: draft.sites.filter((s) => s !== id) }
    if (!missing(next)) return void preview(next)
    // What is left needs another choice before it can be reviewed.
    change(next)
  }
  function download() {
    if (!review) return
    const url = URL.createObjectURL(new Blob([JSON.stringify(review.input, null, 2) + "\n"], { type: "application/json" }))
    const a = document.createElement("a")
    a.href = url
    a.download = fileName
    a.click()
    setTimeout(() => URL.revokeObjectURL(url), 60000)
  }

  if (review) {
    const { subjects, stamp, title } = review.plan
    const gaps = subjects.filter(incomplete)
    const targetId = (s: Subject) => "suite-target-" + s.kind + "-" + s.id
    const fixed = draft.sites.filter((s) => draft.settings[s]!.tests)
    const held = !!review.plan.releaseWindow?.checks.some((c) => c.blocked)
    return (
      <Layout>
        <h1 tabIndex={-1} ref={heading}>Review release suite</h1>
        <p class="lede">
          <b>{title}</b>{review.file && " · " + review.file}. Nothing has run yet.
        </p>
        {/* Above the plan, so a long suite or a phone cannot hide a mistake. */}
        {gaps.length > 0 && (
          <Notice kind="warn">
            {count(gaps.length, "target")} cannot pass as selected. {held ? "Nothing can run until every release check is available." : runnable(review.plan) ? "The rest can still run, but the suite will not pass." : "Nothing here can run."}
            <span class="suite-gaps">
              {gaps.map((s) => <button class="link small" key={targetId(s)} onClick={() => jumpTo(targetId(s))}>{s.id}</button>)}
            </span>
          </Notice>
        )}
        {shared(subjects, host).map(([host, names]) => (
          <Notice kind="warn" key={host}>{names.join(" and ")} use the same host, {host}. Check that this is intended.</Notice>
        ))}
        {shared(subjects, journey).map(([id, names]) => (
          <Notice kind="warn" key={id}>{names.join(" and ")} run the same Android steps. Check that this is intended.</Notice>
        ))}
        <div class="verify-columns">
          <div class="work-surface verify-main suite-review">
            <WindowPlan plan={review.plan} />
            <ol class="suite-plan" aria-label="Targets in order">
              {subjects.map((s, i) => {
                const ready = readyTests(s)
                return (
                  <li key={targetId(s)} id={targetId(s)} tabIndex={-1}>
                    <p class="verify-kicker">{i + 1} · {s.kind === "android" ? "Android" : "Website or API"} · {s.id}</p>
                    <Inspect s={s} window={!!review.plan.releaseWindow} />
                    {incomplete(s) && (
                      <div class="row wrap suite-fix">
                        {!!ready.length && (
                          <button class="link small" disabled={busy} onClick={() => keepReady(s.id, ready)}>
                            Use only the {count(ready.length, "ready test")} on {s.id}
                          </button>
                        )}
                        {subjects.length > 1 && (
                          <button class="link small" disabled={busy} onClick={() => leaveOut(s)}>Leave out {s.id}</button>
                        )}
                      </div>
                    )}
                  </li>
                )
              })}
            </ol>
          </div>
          <aside class="work-surface verify-pad deploy-summary" ref={sidebar}>
            <h2>{count(subjects.length, "target")}</h2>
            <p>Targets run one at a time in this order. {review.plan.releaseWindow ? "Nothing starts until every release check matches. After that, a" : "A"} failed or blocked target does not stop the rest. Every target must pass for the suite to pass.</p>
            {subjects.some((s) => s.kind === "android") && (
              <p>Android journeys run first. Each one starts a fresh emulator and can take up to ten minutes.</p>
            )}
            {errorBox(error)}
            {!!error && (
              <button class="btn" disabled={busy} onClick={() => preview(draft, review.input)}>Refresh preview</button>
            )}
            {runnable(review.plan) && <StagingApproval plan={review.plan} approval={approval} disabled={busy} />}
            <button class="btn primary" disabled={busy || !runnable(review.plan) || !approval.ready} onClick={run}>
              <Icon name="play" />{busy ? "Working…" : "Run in background"}
            </button>
            <button class="btn" onClick={download}><Icon name="export" />Download selection</button>
            {approval.needed && <p class="muted small">The file never includes an approval for staging changes.</p>}
            {!!draft.sites.length && (
              <p class="muted small">
                {fixed.length === draft.sites.length ? "The file always covers exactly these tests."
                  : "This run covers the tests listed here. The file also covers tests saved later" + (fixed.length ? ", except on " + fixed.join(", ") : "") + "."}
              </p>
            )}
            <button class="link" disabled={busy} onClick={() => change()}>
              <Icon name="back" size={15} />Change selection
            </button>
            <details>
              <summary>Use from a terminal</summary>
              <p>Preview the downloaded file, then run it with the stamp from that preview. This is the stamp for the scope shown here.{approval.needed && <> Add <b>--allow-commit</b> to that run only if you approve its staging changes.</>}</p>
              <code>qa verify --file {fileName} --plan</code>
              <code>qa verify --file {fileName} --expect {stamp} --background</code>
              <code>qa verify --result ID --wait --out suite.zip</code>
            </details>
          </aside>
        </div>
      </Layout>
    )
  }
  if (opening) return <Layout><p role="status">Preparing the selection…</p></Layout>
  return (
    <Layout>
      <div class="row wrap spread">
        <h1 tabIndex={-1} ref={heading}>Release suite</h1>
        <div class="row wrap">
          <button class="btn" disabled={busy} onClick={() => file.current?.click()}><Icon name="file" />Load selection</button>
          <input type="file" accept=".json,application/json" hidden ref={file} aria-label="Selection JSON file"
            onChange={(e) => void load(e.currentTarget.files?.[0])} />
        </div>
      </div>
      {errorBox(loadError)}
      <p class="lede">Check several sites and Android journeys together and get a single report. Only what you select here will run.</p>
      <div class="verify-columns">
        <div class="work-surface verify-main">
          <fieldset class="suite-choices">
            <legend>Websites and APIs</legend>
            <p class="muted small">Select up to {maxSites} · {draft.sites.length} selected. They run in the order you select them.</p>
            {!names.length && <p><a class="link" href="#apps">Add a website or API</a> and save a test to include it here.</p>}
            {names.map((name) => {
              const site = configured.find((e) => e.name === name)
              const tests = data.cases.filter((t) => t.request.target === name)
              const on = draft.sites.includes(name)
              const full = !on && draft.sites.length >= maxSites
              return (
                <div class="suite-site" key={name} id={siteId(name)}>
                  <label class="verify-option">
                    <input type="checkbox" checked={on} disabled={busy || full || (!on && !tests.length)}
                      onChange={(e) => toggle(name, e.currentTarget.checked)} />
                    <span>
                      <b>{name}</b>
                      <small>{site ? site.host + " · " + count(tests.length, "saved test") : "Not configured on this machine."}</small>
                    </span>
                  </label>
                  {!tests.length && site && (
                    <p class="small suite-note">Save a test for this site first. <a class="link small" href={"#runs/deployment/" + name}>Open {name}</a></p>
                  )}
                  {on && <SiteOptions name={name} site={site} tests={tests} draft={draft} busy={busy} change={edit} />}
                </div>
              )
            })}
          </fieldset>
          <fieldset class="suite-choices">
            <legend>Android journeys</legend>
            <p class="muted small">
              Select up to {maxPhones} · {draft.phones.length} selected. They run before the sites in the order you select them, each on a fresh emulator.
            </p>
            {mixed.map(({ id, group }) => (
              <Notice kind="warn" key={id}>
                {group.map((j) => j.name + " " + j.version).join(", ")} use different builds of {id}. Journeys for one app must use the same APK.
              </Notice>
            ))}
            {appError && <Notice kind="error">{appError}</Notice>}
            {!apps && !appError && <p role="status">Reading Android journeys…</p>}
            {apps && !journeys.length && (
              <p><a class="link" href="#runs/android">Add an Android app</a> to include its journeys here.</p>
            )}
            {journeys.map((app) => {
              const on = draft.phones.includes(app.name)
              return (
                <label class="verify-option" key={app.name} id={phoneId(app.name)}>
                  <input type="checkbox" checked={on} disabled={busy || (!on && draft.phones.length >= maxPhones)}
                    onChange={(e) => togglePhone(app.name, e.currentTarget.checked)} />
                  <span>
                    <b>{app.title}</b>
                    <small>{app.name} · {app.package} · {app.version} · {count(app.steps.length, "step")} · APK {app.sha256.slice(0, 10)}{networkLabel(app) && " · " + networkLabel(app)}</small>
                  </span>
                </label>
              )
            })}
            {unregistered.map((name) => (
              <label class="verify-option" key={name} id={phoneId(name)}>
                <input type="checkbox" checked disabled={busy} onChange={() => togglePhone(name, false)} />
                <span><b>{name}</b><small>No readable registration on this machine.</small></span>
              </label>
            ))}
          </fieldset>
          <fieldset class="suite-choices">
            <legend>Suite-wide release check</legend>
            <label class="verify-option">
              <input type="checkbox" checked={draft.window} disabled={busy || (!draft.window && !guarded.length)}
                onChange={(e) => edit({ ...draft, window: e.currentTarget.checked })} />
              <span>
                <b>Confirm every release before and after the whole suite</b>
                <small>
                  Nothing starts, including Android, until all selected release IDs match together. All are read again at the end.
                </small>
              </span>
            </label>
            <p class="muted small">
              {guarded.length ? "Covers " + guarded.join(", ") + "." : "Select a release check on a website or API first."}
            </p>
          </fieldset>
        </div>
        <aside class="work-surface verify-pad deploy-summary" ref={sidebar}>
          <div class="row spread">
            <h2 tabIndex={-1} ref={selected}>{size(draft) ? count(size(draft), "target") + " selected" : "Selected"}</h2>
            {!!size(draft) && (
              <button class="link small" disabled={busy} onClick={() => { selected.current?.focus(); replace(empty) }}>Clear all</button>
            )}
          </div>
          {earlier && (
            <p class="muted small" role="status">
              Your earlier selection had {count(size(earlier), "target")}.{" "}
              <button class="link small" disabled={busy} onClick={() => { selected.current?.focus(); replace(earlier) }}>Restore it</button>
            </p>
          )}
          {!!size(draft) && (
            <ol class="suite-order">
              {draft.phones.map((p) => (
                <SelectedRow key={"android/" + p} name={p} at={phoneId(p)} busy={busy} lost={unregistered.includes(p)}
                  scope="Android" remove={(button) => drop(button, () => togglePhone(p, false))} />
              ))}
              {draft.sites.map((s) => {
                const { tests, pin, release } = draft.settings[s]!
                return (
                  <SelectedRow key={s} name={s} at={siteId(s)} busy={busy} lost={!configured.some((e) => e.name === s)}
                    scope={scopeOf(tests, savedFor(s)) + (pin && release.expected ? " · " + release.expected : "")}
                    remove={(button) => drop(button, () => toggle(s, false))} />
                )
              })}
            </ol>
          )}
          <div role="status">
            {gap && <p>{gap.text}{" "}
              {gap.site && <button class="link small" onClick={() => show(siteId(gap.site!))}>Show {gap.site}</button>}</p>}
          </div>
          <label>Report title <span class="muted">(optional)</span>
            <input maxLength={240} value={draft.title} disabled={busy} placeholder="Release or build name"
              onInput={(e) => edit({ ...draft, title: e.currentTarget.value })} />
          </label>
          {errorBox(error)}
          <button class="btn primary" disabled={busy || !!gap} onClick={() => preview(draft)}>
            {busy ? "Checking…" : "Review suite"}<Icon name="right" />
          </button>
          <p class="muted small">The review does not contact any site or start the emulator.</p>
        </aside>
      </div>
    </Layout>
  )
}
