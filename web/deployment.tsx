import type { ComponentChildren } from "preact"
import { useEffect, useRef, useState } from "preact/hooks"
import type { Deployment as Scope } from "../src/batch.ts"
import { fromRequest } from "../src/journey.ts"
import type { Catalog, Environment } from "../src/model.ts"
import type { Preview } from "../src/verify/plan.ts"
import type { Progress } from "../src/verify/run.ts"
import { api, displayDate, Icon, jumpTo, Mark, message, Notice, type Open } from "./ui.tsx"
import { evidence } from "./saved-facts.ts"
import { newRelease, releaseFrom, ReleaseFields, releaseInput } from "./release-fields.tsx"
import { Layout, count, runReport, testFacts } from "./verify-shared.tsx"
import { AndroidChoices } from "./android.tsx"
import { historyLink } from "./deployment-history.tsx"
import type { FirstAddress } from "./first-check.tsx"
import { siteResults } from "./project-runs.tsx"
import { planLink } from "./stability-links.ts"
import { StrengthLink } from "./api-strength.tsx"
import { reuseLink } from "./reuse.tsx"
import { sidebar } from "./sidebar.ts"

type ReviewAddress = (address: FirstAddress) => void
type Props = { data: Catalog; name?: string; tests?: string; open: Open; reviewAddress: ReviewAddress }
type Saved = Catalog["cases"][number]
const route = (id: string) => "#runs/deployment/" + id
// Short lists stay plain. Longer ones get a search and a filter.
const long = 8

export function Deployment({ data, name, tests, open, reviewAddress }: Props) {
  const sites = data.environments.filter((e) => !e.localOnly && !e.builtin)
  const site = sites.find((e) => e.name === name)
  return (
    <Layout>
      {site ? (
        <Site key={site.name} site={site} data={data} tests={tests} open={open} />
      ) : (
        <Overview reviewAddress={reviewAddress} sites={sites} data={data} missing={!!name} />
      )}
    </Layout>
  )
}

function AddressBar({ review }: { review: ReviewAddress }) {
  const [url, setUrl] = useState("")
  const [kind, setKind] = useState<FirstAddress["kind"]>("page")
  return (
    <form class="address-bar" aria-label="Test a URL" onSubmit={(e) => {
      e.preventDefault()
      if (url.trim()) review({ url: url.trim(), kind })
    }}>
      <label class="address-field">
        <Icon name="globe" size={17} />
        <input aria-label="Page or API address" type="text" inputMode="url" required maxLength={4096}
          value={url} placeholder="Paste a page or API address" autoComplete="off" autoCapitalize="none" spellcheck={false}
          onInput={(e) => setUrl(e.currentTarget.value)} />
      </label>
      <select aria-label="Test type" value={kind} onChange={(e) => setKind(e.currentTarget.value === "json" ? "json" : "page")}>
        <option value="page">Web page</option>
        <option value="json">JSON API</option>
      </select>
      <button class="btn primary" disabled={!url.trim()}>Review test <Icon name="right" size={15} /></button>
    </form>
  )
}

function Filters({ label, query, setQuery, show, setShow, shown, children }: {
  label: string
  query: string
  setQuery: (value: string) => void
  show: string
  setShow: (value: string) => void
  shown: number
  children: ComponentChildren
}) {
  return (
    <div class="deploy-filters">
      <label class="search">
        <Icon name="find" size={16} />
        <input type="search" aria-label={"Search " + label} placeholder={"Search " + label} value={query}
          onInput={(e) => setQuery(e.currentTarget.value)} />
        <span class="count" aria-live="polite" aria-label={shown + " shown"}>{shown}</span>
      </label>
      <select aria-label={"Filter " + label} value={show} onChange={(e) => setShow(e.currentTarget.value)}>{children}</select>
    </div>
  )
}

const finder = (query: string) => {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean)
  return (...text: (string | undefined)[]) => {
    const all = text.join(" ").toLowerCase()
    return words.every((word) => all.includes(word))
  }
}

function siteFacts(tests: Saved[]) {
  const ran = tests.map(evidence).filter((r) => r !== undefined)
  // A test without a plan has no widths yet, but it is still a web test.
  const api = tests.filter((t) => t.request.responseOnly || (!t.request.widths?.length && t.request.probes?.length)).length
  return {
    failed: ran.filter((r) => r.mark === "fail").length,
    attention: ran.filter((r) => r.attention && r.mark !== "fail").length,
    running: ran.some((r) => r.mark === "running"),
    passed: ran.filter((r) => r.mark === "pass").length,
    last: ran.map((r) => r.started).sort().at(-1),
    kinds: [tests.length - api && tests.length - api + " web", api && api + " API"].filter(Boolean).join(" · "),
  }
}

function Overview({ sites, data, missing, reviewAddress }: {
  sites: Environment[]
  data: Catalog
  missing: boolean
  reviewAddress: ReviewAddress
}) {
  const [query, setQuery] = useState("")
  const [show, setShow] = useState("")
  const found = finder(query)
  // Put the most recently tested sites within reach when opening Apps.
  // Keep the order stable while the user is reading or choosing a site.
  const [recency] = useState(() => {
    const dates = new Map<string, string>()
    for (const { request, latest } of data.cases)
      if (latest && latest.started > (dates.get(request.target) ?? ""))
        dates.set(request.target, latest.started)
    return dates
  })
  const rows = sites.map((site) => {
    const tests = data.cases.filter((t) => t.request.target === site.name)
    return { site, tests, ...siteFacts(tests) }
  }).sort((a, b) => (recency.get(b.site.name) ?? "").localeCompare(recency.get(a.site.name) ?? ""))
  const filters = {
    attention: rows.filter((r) => r.failed || r.attention),
    tests: rows.filter((r) => r.tests.length),
    empty: rows.filter((r) => !r.tests.length),
  }
  const shown = (filters[show as keyof typeof filters] ?? rows).filter((r) => found(r.site.name, r.site.host))
  return (
    <div class="deploy-home">
      <div class="deploy-title apps-heading">
        <h1>Apps</h1>
        <div class="row wrap">
          {sites.length > 4 && (
            <button class="deploy-quiet" onClick={() => jumpTo("android-apps")}>
              Android apps <Icon name="down" size={14} />
            </button>
          )}
          <a class="link small" href="#runs/suite" title="Check several sites and Android apps in one report">
            <Icon name="list" size={15} /> Build a release suite
          </a>
        </div>
      </div>
      {missing && <Notice kind="error">This website is unavailable. Choose a configured environment.</Notice>}
      <AddressBar review={reviewAddress} />
      <section aria-labelledby="deploy-sites">
        <div class="deploy-title">
          <h2 id="deploy-sites">Websites and APIs</h2>
          {!!sites.length && <a class="deploy-quiet" href="#environments">Manage environments</a>}
        </div>
        {sites.length > long && (
          <Filters label="environments" query={query} setQuery={setQuery} show={show} setShow={setShow} shown={shown.length}>
            <option value="">All environments</option>
            <option value="attention">Needs attention ({filters.attention.length})</option>
            <option value="tests">With saved tests ({filters.tests.length})</option>
            <option value="empty">No tests yet ({filters.empty.length})</option>
          </Filters>
        )}
        {!!shown.length && (
          <ul class="work-surface deploy-sites">
            {shown.map(({ site, tests, failed, attention, passed, running, last, kinds }) => (
              <li key={site.name}>
                <a href={route(site.name)}>
                  <span class="deploy-name"><b>{site.name}</b> <small>{site.host}</small></span>
                  <span class={"deploy-count" + (tests.length ? "" : " muted")}>
                    {tests.length ? count(tests.length, "saved test") : "No tests yet"}
                    {" "}{!!tests.length && <small>{kinds}</small>}
                  </span>
                  {!!tests.length && (
                    <span class="deploy-health">
                      {!!failed && <span class="deployment-fail">{failed} failed</span>}{" "}
                      {!!attention && <span class="deploy-held">{attention} {attention === 1 ? "needs" : "need"} attention</span>}
                      {!failed && !attention && (running ? "Running" : last ? passed + " of " + tests.length + " passed" : "Not run yet")}
                      {" "}{last && <small>Last run {displayDate(last)}</small>}
                    </span>
                  )}
                  <Icon name="right" size={16} />
                </a>
              </li>
            ))}
          </ul>
        )}
        {!!sites.length && !shown.length && (
          <p class="work-surface verify-pad row wrap" role="status">
            No environments match.
            <button class="link" onClick={() => { setQuery(""); setShow("") }}>Clear filters</button>
          </p>
        )}
        {!sites.length && (
          <p class="work-surface verify-pad">
            Paste an address above to test it without signing in. If your tests need a sign-in or saved data,{" "}
            <a class="link" href="#environments">add a website environment</a>.
          </p>
        )}
      </section>
      <div id="android-apps" tabIndex={-1}><AndroidChoices /></div>
    </div>
  )
}

const reasons = {
  separate: "A submission needs individual approval.",
  agent: "Run this test separately to allow model calls.",
  review: "Review this test before using it again.",
  unavailable: "The saved test is unavailable.",
  withdrawn: "This expectation was withdrawn.",
}

/** Every way to add a test. An empty site shows them in place of a list. */
function AddTests({ site, open }: { site: string; open: Open }) {
  const choices = [
    ["Test a requirement", "Describe what a page should show or do.", ""],
    ["Build a journey", "Click, type and check, step by step.", "#runs/journey/"],
    ["New API test", "Check the status, fields and speed of an endpoint.", "#runs/api/"],
    ["Compare page with API", "Confirm that a list matches its data.", "#runs/page-api/"],
  ] as const
  return (
    <ul class="deploy-add" id="deploy-add">
      {choices.map(([title, about, path], i) => {
        const describes = "deploy-about-" + i
        return (
          <li key={title}>
            {path ? <a href={path + site} aria-describedby={describes}>{title}</a>
              : <button onClick={() => open({ input: { target: site, goal: "" }, describe: true })} aria-describedby={describes}>{title}</button>}
            <small id={describes}>{about}</small>
          </li>
        )
      })}
    </ul>
  )
}

function LastRun({ test }: { test: Saved }) {
  const result = evidence(test)
  if (!result) return <span class="deploy-last muted">Not run yet</span>
  const { id, mark, label, started } = result
  return (
    <a class="deploy-last" href={"#runs/" + id}
      aria-label={label + " " + displayDate(started) + ", last run of " + test.name}>
      <Mark value={mark} decorative />
      <span>{label} <small>{displayDate(started)}</small></span>
    </a>
  )
}

type Review = { payload: string; scope: Scope; stamp: string }

function Site({ data, site, tests, open }: Pick<Props, "data" | "tests" | "open"> & { site: Environment }) {
  const [title, setTitle] = useState("")
  const [list, search] = tests?.split("?") ?? []
  const linked = list?.split(",")
  // A report can lead here to test another release with the same tests.
  const [another] = useState(() => releaseFrom(search))
  const [pin, setPin] = useState(!!another)
  const [release, setRelease] = useState(() => another?.choice ?? newRelease())
  const incomplete = pin && (!release.path || !release.expected)
  const [selected, setSelected] = useState<string[]>()
  // A history link can suggest tests. Apply it once the full scope is known.
  const suggested = useRef(linked)
  const [unavailable, setUnavailable] = useState(false)
  const [review, setReview] = useState<Review>()
  const [all, setAll] = useState<Scope>()
  const [error, setError] = useState("")
  const [attempt, setAttempt] = useState(0)
  const [busy, setBusy] = useState(false)
  const [adding, setAdding] = useState(false)
  const [query, setQuery] = useState("")
  const [show, setShow] = useState("")
  const saved = new Map(data.cases.filter((t) => t.request.target === site.name).map((t) => [t.name, t]))
  const payload = JSON.stringify({
    format: "qa.verify/v1", environment: site.name, tests: selected, title: title.trim() || undefined,
    ...(pin && releaseInput(release)),
  })
  // Hold the preview until a deliberate change. A background catalog refresh
  // must not silently approve a new host, account or saved test revision.
  useEffect(() => {
    const request = new AbortController()
    setError("")
    setReview(undefined)
    if (!selected?.length && selected) return
    // The list of tests does not depend on the release, so load it regardless.
    if (incomplete && selected) return
    const timer = setTimeout(async () => {
      try {
        const plan = await api<Preview>("verify/plan",
          incomplete ? { format: "qa.verify/v1", environment: site.name } : JSON.parse(payload), request.signal)
        if (request.signal.aborted) return
        const s = plan.subjects[0]
        if (!s || s.kind !== "environment") throw new Error("No deployment preview was returned.")
        if ("blocked" in s) throw new Error(s.blocked)
        if (!selected) setAll(s.plan)
        const requested = suggested.current
        if (requested) {
          suggested.current = undefined
          const wanted = s.plan.tests.filter((t) => requested.includes(t.name)).map((t) => t.name)
          if (wanted.length !== requested.length) {
            setUnavailable(true)
            return setSelected([])
          }
          // Keep the requested scope explicit even if it happens to contain
          // all tests. A future addition must not widen a history link.
          return setSelected(wanted)
        }
        if (!incomplete) setReview({ payload, scope: s.plan, stamp: plan.stamp })
      } catch (e) {
        if (!request.signal.aborted) setError(message(e))
      }
    }, title || pin ? 230 : 0)
    return () => {
      request.abort()
      clearTimeout(timer)
    }
  }, [payload, attempt])
  // Naming the other release is the one step left, so start there.
  useEffect(() => {
    if (another && all) document.getElementById("next-release")?.focus()
  }, [!!all])
  const scope = review?.payload === payload ? review.scope : undefined
  const items = all?.tests ?? []
  const names = items.map((t) => t.name)
  const chosen = selected ?? names
  const ready = scope?.tests.filter((t) => t.status === "ready").length ?? 0
  const changed = scope && (
    scope.host !== site.host || items.some((t) => saved.get(t.name)?.updated !== t.updated) ||
    (!selected && saved.size !== items.length)
  )
  // API tests never wait for the page, so they cannot be held by its selector.
  const browserTests = items.filter((t) => t.widths.length)
  const latest = (name: string) => {
    const test = saved.get(name)
    return test && evidence(test)
  }
  const held = browserTests.filter((t) => latest(t.name)?.mark === "inconclusive").length
  const readiness = <a class="link" href={"#runs/ready/" + site.name}>Check page readiness</a>
  const groups = data.collections.filter((g) => g.tests.some((name) => names.includes(name)))
  const filters: Record<string, { label: string; has: (t: (typeof items)[number]) => boolean }> = {
    failed: { label: "Failed last run", has: (t) => latest(t.name)?.mark === "fail" },
    unrun: { label: "Not run yet", has: (t) => !saved.get(t.name)?.latest },
    blocked: { label: "Blocked", has: (t) => t.status !== "ready" },
    web: { label: "Web tests", has: (t) => !!t.widths.length },
    api: { label: "API tests", has: (t) => !t.widths.length },
  }
  const group = groups.find((g) => "collection/" + g.id === show)
  const found = finder(query)
  const shown = items.filter((t) =>
    (group ? group.tests.includes(t.name) : filters[show]?.has(t) ?? true) && found(t.name, saved.get(t.name)?.request.goal))
  const filtered = shown.length < items.length
  const picked = shown.filter((t) => chosen.includes(t.name)).length
  const blocked = scope ? scope.tests.length - ready : 0
  // Say why the check cannot start instead of leaving a disabled button.
  const waiting = !all ? "" : !chosen.length ? "Choose a test to run"
    : incomplete ? "Enter the release ID"
    : error || unavailable ? "" : "Checking…"
  function choose(names: string[]) {
    setUnavailable(false)
    setSelected(names.length === items.length ? undefined : names)
  }
  // Tests hidden by a filter keep their selection.
  const pick = (some: string[], on: boolean) =>
    choose(names.filter((n) => (some.includes(n) ? on : chosen.includes(n))))
  async function run() {
    if (!review || !ready || !scope || changed || busy) return
    setBusy(true)
    setError("")
    try {
      const job = await api<Progress>("verify/start", { input: JSON.parse(payload), expect: review.stamp })
      location.hash = runReport(job.id)
    } catch (e) {
      setError(message(e))
      setReview(undefined)
    } finally {
      setBusy(false)
    }
  }
  const refresh = (
    <button class="link small" disabled={busy} onClick={() => {
      setUnavailable(false)
      // Never widen the tests of an earlier report to the whole site.
      if (another) suggested.current = linked
      setSelected(undefined)
      setAttempt(attempt + 1)
    }}>
      <Icon name="refresh" size={14} /> Refresh selection
    </button>
  )
  const stuck = !!changed || !!error
  // An empty site has nothing to run. Keep the choice of a first test alone.
  const runnable = !!saved.size || !!items.length || !!error
  return (
    <div class="deploy-site">
      <header class="deploy-title">
        <div>
          <h1>{site.name}</h1>
          <p class="muted">{site.host}</p>
        </div>
        <nav aria-label="Environment">
          <a class="deploy-quiet" href={siteResults(site.name)}>Results</a>
          <a class="deploy-quiet" href={historyLink("environment", site.name)}>Compare deployments</a>
          <a class="deploy-quiet" href={"#environments/" + site.name}>Test setup</a>
        </nav>
      </header>
      {held > 0 && (
        <p class="verify-next readiness-hint">
          {count(held, "browser test")} could not finish last time. If the site itself looks right, its ready
          selector may be out of date. {readiness}
        </p>
      )}
      <div class={runnable ? "verify-columns" : ""}>
        <section class="work-surface verify-main" aria-labelledby="deploy-tests">
          <div class="deploy-title verify-pad">
            <h2 id="deploy-tests">Saved tests</h2>
            {!!items.length && (
              <button class="btn" aria-expanded={adding} aria-controls="deploy-add" onClick={() => setAdding(!adding)}>
                <Icon name={adding ? "cross" : "plus"} size={15} /> {adding ? "Close" : "Add test"}
              </button>
            )}
          </div>
          {!all && !error && <p class="verify-pad" role="status">Checking saved plans…</p>}
          {all && !items.length && <p class="deploy-empty muted">No tests yet. Choose how to add the first one.</p>}
          {(adding || (all && !items.length)) && <AddTests site={site.name} open={open} />}
          {items.length > long && (
            <Filters label="tests" query={query} setQuery={setQuery} show={show} setShow={setShow} shown={shown.length}>
              <option value="">All tests</option>
              {Object.entries(filters).map(([id, f]) => <option key={id} value={id}>{f.label} ({items.filter(f.has).length})</option>)}
              {!!groups.length && (
                <optgroup label="Collections">
                  {groups.map((g) => <option key={g.id} value={"collection/" + g.id}>{g.title}</option>)}
                </optgroup>
              )}
            </Filters>
          )}
          {!!items.length && (
            <div class="deploy-bulk">
              {!!shown.length && (
                <label>
                  <input type="checkbox" checked={picked === shown.length} indeterminate={picked > 0 && picked < shown.length}
                    disabled={busy} onChange={(e) => pick(shown.map((t) => t.name), e.currentTarget.checked)} />
                  {filtered ? "Select " + shown.length + " shown" : "Select all"}
                </label>
              )}
              <span class="muted">{chosen.length} of {items.length} selected</span>
              {filtered && !!shown.length && (picked < shown.length || chosen.length > picked) && (
                <button class="link" disabled={busy} onClick={() => choose(shown.map((t) => t.name))}>Select only these</button>
              )}
              {!filtered && items.some((t) => t.status !== "ready") && (
                <button class="link" disabled={busy} onClick={() => choose(items.filter((t) => t.status === "ready").map((t) => t.name))}>
                  Ready only
                </button>
              )}
            </div>
          )}
          {!!items.length && !shown.length && (
            <p class="verify-pad row wrap" role="status">
              No tests match.
              <button class="link" onClick={() => { setQuery(""); setShow("") }}>Clear filters</button>
            </p>
          )}
          {!!shown.length && (
            <ul class="deploy-tests">
              {shown.map((base) => {
                const t = scope?.tests.find((t) => t.name === base.name) ?? base
                const current = saved.get(t.name)
                const reason = t.status === "ready" ? undefined : t.reason ?? reasons[t.status]
                return (
                  <li key={t.name}>
                    <label class="deploy-pick">
                      <input type="checkbox" aria-label={t.name} checked={chosen.includes(t.name)} disabled={busy}
                        onChange={(e) => pick([t.name], e.currentTarget.checked)} />
                      <span>
                        <b>{t.name}</b>
                        {current && current.updated === t.updated && <small class="deploy-goal">{current.request.goal}</small>}
                        <small>{testFacts(t)}</small>
                      </span>
                    </label>
                    {reason && <p class="verify-issue">{reason}</p>}
                    {current && <LastRun test={current} />}
                    {current && (
                      <div class="deploy-actions">
                        {fromRequest(current.request) && (
                          <a class="deploy-quiet" href={"#runs/journey/" + site.name + "/" + t.name} aria-label={"Edit journey " + t.name}>Edit</a>
                        )}
                        {current.latest?.correction ? (
                          <button class="deploy-quiet" aria-label={"Edit copy of " + t.name} onClick={() => open({ input: current.request })}>Edit copy</button>
                        ) : (
                          <button class="deploy-quiet" aria-label={(current.stale ? "Review plan for " : "Preview test ") + t.name} onClick={() => open({ saved: t.name })}>
                            {current.stale ? "Review plan" : "Preview"}
                          </button>
                        )}
                      </div>
                    )}
                    {current && <StrengthLink test={t} />}
                  </li>
                )
              })}
            </ul>
          )}
          {!held && all && (!items.length || !!browserTests.length) && (
            <p class="deploy-help muted">Browser tests not starting? {readiness}</p>
          )}
        </section>
        {runnable && <aside class="work-surface verify-pad deploy-summary" ref={sidebar} aria-labelledby="deploy-options">
          <h2 id="deploy-options" tabIndex={-1}>Deployment check</h2>
          <label>Report title <span class="muted">(optional)</span>
            <input maxLength={240} value={title} disabled={busy}
              onInput={(e) => setTitle(e.currentTarget.value)} placeholder="Release or build name" />
          </label>
          <div class="release-choice">
            <label class="verify-option">
              <input type="checkbox" checked={pin} onChange={(e) => setPin(e.currentTarget.checked)} disabled={busy} />
              <span>Check the release ID</span>
            </label>
            {pin && (
              <ReleaseFields sources={site.sources} value={release} previous={another?.previous} disabled={busy} onChange={setRelease} />
            )}
          </div>
          {scope && selected && <p class="muted small">Only the selected tests count toward this verdict.</p>}
          {/* On a phone this block stays at the bottom of the screen. */}
          <div class="deploy-run">
            {blocked > 0 && <p class="verify-issue">{count(blocked, "blocked test")} will prevent a pass.</p>}
            {!!scope?.unreadable && <p class="verify-issue">Some saved definitions are unreadable. Check Saved tests.</p>}
            {changed && <Notice kind="warn">Saved tests or the host changed. Refresh the selection.</Notice>}
            {unavailable && <Notice kind="warn">Some requested tests are no longer available. Choose the tests to run.</Notice>}
            {error && <Notice kind="error">{error}</Notice>}
            {stuck && refresh}
            <div class="deploy-go">
              <strong role="status">{scope ? ready + " of " + scope.tests.length + " ready" : waiting}</strong>
              <button class="btn deploy-jump" onClick={() => jumpTo("deploy-options")}>Options</button>
              <button class="btn primary" onClick={run} disabled={!ready || !!changed || busy}>
                <Icon name="play" />{busy ? "Starting…" : "Run checks"}
              </button>
            </div>
          </div>
          {!!ready && !changed && !busy && (
            <a class="btn" href={planLink({
              environment: site.name, tests: scope!.tests.map((t) => t.name), title: title.trim() || undefined,
              release: pin ? releaseInput(release).release : undefined,
            })}>Measure stability</a>
          )}
          <p class="muted small">Uses saved accounts and setup. Runs in the background without submissions or model calls.</p>
          {!stuck && refresh}
          {!!items.length && (
            <a class="link small" href={reuseLink(site.name, selected)}>
              <Icon name="copy" size={14} /> Reuse on another site
            </a>
          )}
        </aside>}
      </div>
    </div>
  )
}
