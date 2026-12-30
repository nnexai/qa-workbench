import { useEffect, useRef, useState } from "preact/hooks"
import type { androidList } from "../src/android/registry.ts"
import type { Catalog, Environment } from "../src/model.ts"
import { DuplicateField, parseJson } from "../src/request-json.ts"
import type { DeploymentEntry } from "../src/verify/deployments.ts"
import type { Preview, Subject } from "../src/verify/plan.ts"
import type { Progress } from "../src/verify/run.ts"
import { newRelease, ReleaseFields, releaseInput, type ReleaseChoice } from "./release-fields.tsx"
import { WindowPlan } from "./release-window.tsx"
import { api, Icon, message, Notice } from "./ui.tsx"
import { count, errorBox, Inspect, Layout, runnable, runReport } from "./verify-shared.tsx"
import { sidebar } from "./sidebar.ts"

const maxSites = 10
export const maxPhones = 4
const fileName = "qa-suite.json"

// tests is undefined when the whole environment is selected, which also
// covers tests saved later. A list always means exactly those tests.
type Settings = { tests?: string[]; pin: boolean; release: ReleaseChoice }
type Draft = { title: string; window: boolean; phones: string[]; sites: string[]; settings: Record<string, Settings> }
type Input = { format: "qa.verify/v1"; title?: string; deployments: DeploymentEntry[]; releaseWindow?: true }
const empty: Draft = { title: "", window: false, phones: [], sites: [], settings: {} }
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
function missing(draft: Draft) {
  const { phones, sites, settings, window } = draft
  if (!phones.length && !sites.length) return "Select an Android app or a website to begin."
  for (const site of sites) {
    const { tests, pin, release } = settings[site]!
    if (tests && !tests.length) return "Select at least one test for " + site + "."
    if (pin && (!release.expected.trim() || !release.path)) return "Enter the expected release ID for " + site + "."
  }
  // Never drop a requested guarantee because its last release check was removed.
  if (window && !guardedSites(draft).length) return "Check the release ID on at least one site, or turn off the suite-wide check."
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
  const choose = (tests: string[]) =>
    set({ tests: tests.length === all.length && tests.every((t) => known.has(t)) ? undefined : tests })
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
        <summary>{chosen.length} of {count(names.length, "test")} selected</summary>
        <div class="row wrap">
          <button class="link small" disabled={busy || !settings.tests} onClick={() => set({ tests: undefined })}>Select all</button>
          <button class="link small" disabled={busy || !chosen.length} onClick={() => set({ tests: [] })}>Clear</button>
        </div>
        {names.map((test) => {
          const current = known.get(test)
          return (
            <label class="verify-option" key={test}>
              <input type="checkbox" checked={chosen.includes(test)} disabled={busy}
                onChange={(e) => choose(names.filter((n) => n === test ? e.currentTarget.checked : chosen.includes(n)))} />
              <span>
                <b>{test}</b>
                <small>{current ? current.request.goal : "Not a saved test for this environment."}</small>
              </span>
            </label>
          )
        })}
      </details>
      <p class="muted small">
        {settings.tests ? "Only these tests count for this site." : "Covers every saved test for this site. A downloaded selection also includes tests saved later."}
      </p>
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
  const [draft, setDraft] = useState<Draft>(empty)
  const [review, setReview] = useState<{ input: Input; plan: Preview; file?: string }>()
  const [apps, setApps] = useState<ReturnType<typeof androidList>>()
  const [appError, setAppError] = useState("")
  const [error, setError] = useState("")
  const [busy, setBusy] = useState(false)
  const [opening, setOpening] = useState(!!preset)
  const heading = useRef<HTMLHeadingElement>(null)
  const file = useRef<HTMLInputElement>(null)
  useEffect(() => {
    const ctrl = new AbortController()
    api<ReturnType<typeof androidList>>("android", undefined, ctrl.signal)
      .then(setApps)
      .catch((e) => { if (!ctrl.signal.aborted) setAppError(message(e)) })
    return () => ctrl.abort()
  }, [])
  useEffect(() => {
    if (preset) void preview({ format: "qa.verify/v1", deployments: preset }).finally(() => setOpening(false))
  }, [])
  // Move to the review when it opens or changes, and back to the page title
  // when it closes. Skip the first render.
  const opened = useRef(false)
  useEffect(() => {
    if (review || opened.current) heading.current?.focus()
    opened.current = !!review
  }, [review])

  const configured = data.environments.filter((e) => !e.localOnly && !e.builtin)
  const names = [...configured.map((e) => e.name), ...draft.sites.filter((s) => !configured.some((e) => e.name === s))]
  const journeys = apps?.journeys ?? []
  const unregistered = apps || appError ? draft.phones.filter((name) => !journeys.some((j) => j.name === name)) : []
  const gap = missing(draft)
  const guarded = guardedSites(draft)

  function toggle(name: string, on: boolean) {
    setDraft({
      ...draft,
      sites: on ? [...draft.sites, name] : draft.sites.filter((s) => s !== name),
      settings: { ...draft.settings, [name]: draft.settings[name] ?? initial() },
    })
  }
  function togglePhone(name: string, on: boolean) {
    setDraft({ ...draft, phones: on ? [...draft.phones, name] : draft.phones.filter((p) => p !== name) })
  }
  async function preview(input: Input, file?: string) {
    setBusy(true)
    setError("")
    try {
      const plan = await api<Preview>("verify/plan", input)
      setDraft(draftFrom(input))
      setReview({ input, plan, file })
    } catch (e) {
      setError(message(e))
    } finally {
      setBusy(false)
    }
  }
  async function load(f?: File) {
    if (file.current) file.current.value = ""
    if (!f) return
    if (f.size > 256 * 1024) return setError("Choose a JSON selection smaller than 256 KiB.")
    let input: Input
    try {
      input = parseJson(await f.text())
    } catch (e) {
      return setError(e instanceof DuplicateField ? e.message : "Choose a release suite saved as JSON.")
    }
    if (!Array.isArray(input?.deployments))
      return setError("This file has no deployments list. Open project requests under Projects, Combined reports.")
    await preview(input, f.name)
  }
  async function run() {
    if (!review || busy) return
    setBusy(true)
    setError("")
    try {
      const job = await api<Progress>("verify/start", { input: review.input, expect: review.plan.stamp })
      location.hash = runReport(job.id)
    } catch (e) {
      setError(message(e))
    } finally {
      setBusy(false)
    }
  }
  function keepReady(id: string, tests: string[]) {
    const settings = { ...draft.settings, [id]: { ...draft.settings[id]!, tests } }
    void preview(request({ ...draft, settings }), review?.file)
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
    const gaps = subjects.filter(incomplete).length
    const held = !!review.plan.releaseWindow?.checks.some((c) => c.blocked)
    return (
      <Layout>
        <h1 tabIndex={-1} ref={heading}>Review release suite</h1>
        <p class="lede">
          <b>{title}</b>{review.file && " · " + review.file}. Nothing has run yet.
        </p>
        <div class="verify-columns">
          <div class="work-surface verify-main suite-review">
            <WindowPlan plan={review.plan} />
            <ol class="suite-plan" aria-label="Targets in order">
              {subjects.map((s, i) => {
                const ready = readyTests(s)
                return (
                  <li key={s.kind + "/" + s.id}>
                    <p class="verify-kicker">{i + 1} · {s.kind === "android" ? "Android" : "Website or API"} · {s.id}</p>
                    <Inspect s={s} window={!!review.plan.releaseWindow} />
                    {!!ready.length && incomplete(s) && (
                      <button class="link small" disabled={busy} onClick={() => keepReady(s.id, ready)}>
                        Use only the {count(ready.length, "ready test")} on {s.id}
                      </button>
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
            {gaps > 0 && (
              <Notice kind="warn">
                {count(gaps, "target")} cannot pass as selected. {held ? "Nothing can run until every release check is available." : "The rest can still run, but the suite will not pass."}
              </Notice>
            )}
            {shared(subjects, host).map(([host, names]) => (
              <Notice kind="warn" key={host}>{names.join(" and ")} use the same host, {host}. Check that this is intended.</Notice>
            ))}
            {shared(subjects, journey).map(([id, names]) => (
              <Notice kind="warn" key={id}>{names.join(" and ")} run the same Android steps. Check that this is intended.</Notice>
            ))}
            {errorBox(error)}
            {!!error && (
              <button class="btn" disabled={busy} onClick={() => preview(review.input, review.file)}>Refresh preview</button>
            )}
            <button class="btn primary" disabled={busy || !runnable(review.plan)} onClick={run}>
              <Icon name="play" />{busy ? "Working…" : "Run in background"}
            </button>
            <button class="btn" onClick={download}><Icon name="export" />Download selection</button>
            <button class="link" disabled={busy} onClick={() => { setReview(undefined); setError("") }}>
              <Icon name="back" size={15} />Change selection
            </button>
            <details>
              <summary>Use from a terminal</summary>
              <p>Preview the downloaded file, then run it with the stamp from that preview. This is the stamp for the scope shown here.</p>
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
          <a class="link" href="#runs/deployment">Test one deployment</a>
          <button class="btn" disabled={busy} onClick={() => file.current?.click()}><Icon name="file" />Load selection</button>
          <input type="file" accept=".json,application/json" hidden ref={file} aria-label="Selection JSON file"
            onChange={(e) => void load(e.currentTarget.files?.[0])} />
        </div>
      </div>
      <p class="lede">Check several sites and Android journeys together and get a single report. Only what you select here will run.</p>
      <div class="verify-columns">
        <div class="work-surface verify-main">
          <fieldset class="suite-choices">
            <legend>Websites and APIs</legend>
            <p class="muted small">Select up to {maxSites}. They run in the order you select them.</p>
            {!names.length && <p><a class="link" href="#environments">Add a website environment</a> to include it here.</p>}
            {names.map((name) => {
              const site = configured.find((e) => e.name === name)
              const tests = data.cases.filter((t) => t.request.target === name)
              const on = draft.sites.includes(name)
              const full = !on && draft.sites.length >= maxSites
              return (
                <div class="suite-site" key={name}>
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
                  {on && <SiteOptions name={name} site={site} tests={tests} draft={draft} busy={busy} change={setDraft} />}
                </div>
              )
            })}
          </fieldset>
          <fieldset class="suite-choices">
            <legend>Android journeys</legend>
            <p class="muted small">
              Select up to {maxPhones}. They run before the sites in the order you select them, each on a fresh emulator.
              Journeys for the same app must use the same APK.
            </p>
            {appError && <Notice kind="error">{appError}</Notice>}
            {!apps && !appError && <p role="status">Reading Android journeys…</p>}
            {apps && !journeys.length && (
              <p><a class="link" href="#runs/deployment">Register an Android journey</a> to include it here.</p>
            )}
            {journeys.map((app) => {
              const on = draft.phones.includes(app.name)
              return (
                <label class="verify-option" key={app.name}>
                  <input type="checkbox" checked={on} disabled={busy || (!on && draft.phones.length >= maxPhones)}
                    onChange={(e) => togglePhone(app.name, e.currentTarget.checked)} />
                  <span>
                    <b>{app.title}</b>
                    <small>{app.name} · {app.package} · {app.version} · {count(app.steps.length, "step")} · APK {app.sha256.slice(0, 10)}</small>
                  </span>
                </label>
              )
            })}
            {unregistered.map((name) => (
              <label class="verify-option" key={name}>
                <input type="checkbox" checked disabled={busy} onChange={() => togglePhone(name, false)} />
                <span><b>{name}</b><small>No readable registration on this machine.</small></span>
              </label>
            ))}
          </fieldset>
          <fieldset class="suite-choices">
            <legend>Suite-wide release check</legend>
            <label class="verify-option">
              <input type="checkbox" checked={draft.window} disabled={busy || (!draft.window && !guarded.length)}
                onChange={(e) => setDraft({ ...draft, window: e.currentTarget.checked })} />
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
          <h2>Selected</h2>
          {gap ? <p role="status">{gap}</p> : null}
          {!!(draft.phones.length + draft.sites.length) && (
            <ol class="suite-order">
              {draft.phones.map((p) => <li key={"android/" + p}>{p} <span class="muted">Android</span></li>)}
              {draft.sites.map((s) => <li key={s}>{s}</li>)}
            </ol>
          )}
          <label>Report title <span class="muted">(optional)</span>
            <input maxLength={240} value={draft.title} disabled={busy} placeholder="Release or build name"
              onInput={(e) => setDraft({ ...draft, title: e.currentTarget.value })} />
          </label>
          {errorBox(error)}
          <button class="btn primary" disabled={busy || !!gap} onClick={() => preview(request(draft))}>
            {busy ? "Checking…" : "Review suite"}<Icon name="right" />
          </button>
          <p class="muted small">The review does not contact any site or start the emulator.</p>
        </aside>
      </div>
    </Layout>
  )
}
