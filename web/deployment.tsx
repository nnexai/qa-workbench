import { useEffect, useRef, useState } from "preact/hooks"
import type { Deployment as Scope } from "../src/batch.ts"
import type { Catalog, Environment } from "../src/model.ts"
import type { Preview } from "../src/verify/plan.ts"
import type { Progress } from "../src/verify/run.ts"
import { api, Icon, message, Notice, statuses, type Open } from "./ui.tsx"
import { Layout, count, runReport } from "./verify-shared.tsx"
import { AndroidChoices } from "./android.tsx"
import { historyLink } from "./deployment-history.tsx"

type Props = { data: Catalog; name?: string; tests?: string; open: Open }
const route = (id: string) => "#runs/deployment/" + id

export function Deployment({ data, name, tests, open }: Props) {
  const sites = data.environments.filter((e) => !e.localOnly && !e.builtin)
  const site = sites.find((e) => e.name === name)
  return (
    <Layout>
      <div class="row wrap spread">
        <h1>Test a deployment</h1>
        {site ? (
          <span class="row wrap">
            <a class="link" href={historyLink("environment", site.name)}>Deployment history</a>
            <a class="link" href="#runs/deployment">Change environment</a>
          </span>
        ) : (
          <a class="link" href="#environments">Manage environments <Icon name="right" /></a>
        )}
      </div>
      {name && !site && <Notice kind="error">This website is unavailable. Choose a configured environment.</Notice>}
      {site ? (
        <Site key={site.name} site={site} data={data} tests={tests} open={open} />
      ) : (
        <>
          <p class="lede">Choose a website, API or Android app to preview the checks before starting.</p>
          <h2 class="deployment-heading">Websites and APIs</h2>
          <div class="deployment-sites">
            {sites.map((s) => {
              const tests = data.cases.filter((t) => t.request.target === s.name)
              const failed = tests.filter((t) => t.latest?.verdict === "fail").length
              return (
                <a class="work-surface" key={s.name} href={route(s.name)}>
                  <span class="row spread"><strong>{s.name}</strong><Icon name="right" /></span>
                  <span class="muted">{s.host}</span>
                  <span class="row wrap small">
                    {count(tests.length, "saved test")}
                    {!!failed && <span class="deployment-fail">{failed} last failed</span>}
                  </span>
                </a>
              )
            })}
          </div>
          {!sites.length && (
            <p class="work-surface verify-pad">
              <a class="link" href="#environments">Add a website environment</a> to keep its tests together.
            </p>
          )}
          <AndroidChoices />
        </>
      )}
    </Layout>
  )
}

const reasons = {
  separate: "A submission needs individual approval.",
  agent: "Run this test separately to allow model calls.",
  review: "Review this test before using it again.",
  unavailable: "The saved test is unavailable.",
  withdrawn: "This expectation was withdrawn.",
}
type Review = { payload: string; scope: Scope; stamp: string }

function Site({ data, site, tests, open }: Props & { site: Environment }) {
  const [title, setTitle] = useState("")
  const [pin, setPin] = useState(false)
  const [source, setSource] = useState("entry")
  const [path, setPath] = useState("/version")
  const [expected, setExpected] = useState("")
  const [wait, setWait] = useState(0)
  const [selected, setSelected] = useState<string[]>()
  // A history link can suggest tests. Apply it once the full scope is known.
  const suggested = useRef(tests?.split(","))
  const [unavailable, setUnavailable] = useState(false)
  const [review, setReview] = useState<Review>()
  const [all, setAll] = useState<Scope>()
  const [error, setError] = useState("")
  const [attempt, setAttempt] = useState(0)
  const [busy, setBusy] = useState(false)
  const saved = new Map(data.cases.filter((t) => t.request.target === site.name).map((t) => [t.name, t]))
  const payload = JSON.stringify({
    format: "qa.verify/v1", environment: site.name, tests: selected, title: title.trim() || undefined,
    release: pin ? { source, path, expected } : undefined,
    waitSeconds: pin && wait ? wait : undefined,
  })
  // Hold the preview until a deliberate change. A background catalog refresh
  // must not silently approve a new host, account or saved test revision.
  useEffect(() => {
    const request = new AbortController()
    setError("")
    setReview(undefined)
    if (!selected?.length && selected) return
    if (pin && (!path || !expected)) return
    const timer = setTimeout(async () => {
      try {
        const plan = await api<Preview>("verify/plan", JSON.parse(payload), request.signal)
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
        setReview({ payload, scope: s.plan, stamp: plan.stamp })
      } catch (e) {
        if (!request.signal.aborted) setError(message(e))
      }
    }, title || pin ? 230 : 0)
    return () => {
      request.abort()
      clearTimeout(timer)
    }
  }, [payload, attempt])
  const scope = review?.payload === payload ? review.scope : undefined
  const items = all?.tests ?? []
  const names = items.map((t) => t.name)
  const chosen = selected ?? names
  const ready = scope?.tests.filter((t) => t.status === "ready").length ?? 0
  const changed = scope && (
    scope.host !== site.host || items.some((t) => saved.get(t.name)?.updated !== t.updated) ||
    (!selected && saved.size !== items.length)
  )
  function choose(names: string[]) {
    setUnavailable(false)
    setSelected(names.length === items.length ? undefined : names)
  }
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
  return (
    <>
      <p class="lede row wrap">
        <b>{site.name}</b> {site.host}
        <a class="link" href={"#environments/" + site.name}>Test setup</a>
      </p>
      <div class="verify-columns deployment">
        <section class="work-surface verify-main">
          <div class="row wrap spread verify-pad">
            <h2>Saved tests</h2>
            <div class="row wrap">
              <button class="link small" onClick={() => open({ input: { target: site.name, goal: "" } })}>
                <Icon name="plus" size={14} /> New web test
              </button>
              <a class="link small" href={"#runs/api/" + site.name}>
                <Icon name="plus" size={14} /> New API test
              </a>
            </div>
          </div>
          {!all && !error && <p class="verify-pad" role="status">Checking saved plans…</p>}
          {all && !items.length && <p class="verify-pad muted">Save a test for this site to include it here.</p>}
          {!!items.length && (
            <div class="deployment-choices row wrap">
              <span class="muted small">{chosen.length} of {items.length} selected</span>
              <button class="link small" disabled={busy || !selected} onClick={() => choose(names)}>Select all</button>
              <button class="link small" disabled={busy || !chosen.length} onClick={() => choose([])}>Clear</button>
              {items.some((t) => t.status !== "ready") && (
                <button class="link small" disabled={busy} onClick={() => choose(items.filter((t) => t.status === "ready").map((t) => t.name))}>
                  Ready only
                </button>
              )}
            </div>
          )}
          {items.map((base) => {
            const t = scope?.tests.find((t) => t.name === base.name) ?? base
            const current = saved.get(t.name)
            const reason = t.status === "ready" ? undefined : t.reason ?? reasons[t.status]
            return (
              <div class="deployment-test" key={t.name}>
                <label class="verify-option">
                  <input type="checkbox" aria-label={t.name} checked={chosen.includes(t.name)} disabled={busy}
                    onChange={(e) => choose(names.filter((n) => n === t.name ? e.currentTarget.checked : chosen.includes(n)))} />
                  <span>
                    <b>{t.name}</b>
                    {current && current.updated === t.updated && <small>{current.request.goal}</small>}
                    <small>
                      {t.widths.length
                        ? [t.widths.join(" / ") + " px", t.account ?? "Guest", t.effect === "inspect" ? "View only" : t.effect === "interact" ? "Interact" : "", t.screenshots && "Screenshots"].filter(Boolean).join(" · ")
                        : "API · Guest GET"}
                      {!!t.endpoints?.length && " · " + t.endpoints.join(", ")}
                    </small>
                  </span>
                </label>
                {reason && <p class="verify-issue">{reason}</p>}
                <div class="row spread wrap">
                  {current?.latest && <a class="link small" href={"#runs/" + current.latest.id}>Last run · {statuses[current.latest.verdict]}</a>}
                  {current && <button class="link small" aria-label={"Review test " + t.name} onClick={() => open({ saved: t.name })}>Review test</button>}
                </div>
              </div>
            )
          })}
        </section>
        <aside class="work-surface verify-pad deploy-summary">
          <h2>Deployment check</h2>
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
              <fieldset disabled={busy}>
                <p class="muted small">Read a public JSON field before and after the tests. A different ID at either check prevents a pass.</p>
                <label>Release endpoint
                  <select value={source} onChange={(e) => setSource(e.currentTarget.value)}>
                    {(site.sources ?? []).filter((s) => s.kind === "http" && (!s.format || s.format === "json")).map((s) =>
                      <option key={s.name} value={s.name}>{s.name} · {s.title}</option>)}
                  </select>
                </label>
                <label>JSON pointer
                  <input value={path} maxLength={350} onInput={(e) => setPath(e.currentTarget.value)} />
                </label>
                <label>Expected release ID
                  <input value={expected} placeholder="For example, 2.4.0" maxLength={128}
                    autoComplete="off" onInput={(e) => setExpected(e.currentTarget.value)} />
                </label>
                <p class="muted small">Use a public version or commit. This value appears in reports.</p>
                <label>Wait for rollout
                  <select value={String(wait)} onChange={(e) => setWait(Number(e.currentTarget.value))}>
                    <option value="0">Check immediately</option>
                    <option value="30">Up to 30 seconds</option>
                    <option value="120">Up to 2 minutes</option>
                    <option value="600">Up to 10 minutes</option>
                  </select>
                </label>
              </fieldset>
            )}
          </div>
          {scope && (
            <div role="status">
              <strong>{ready} of {scope.tests.length} ready</strong>
              {ready < scope.tests.length && <p class="verify-issue">Blocked tests stay in the report and prevent a pass.</p>}
              {selected && <p class="muted small">Only the selected tests count toward this verdict.</p>}
              {scope.unreadable > 0 && <p class="verify-issue">Some saved definitions are unreadable. Check Saved tests.</p>}
            </div>
          )}
          {changed && <Notice kind="warn">Saved tests or the host changed. Refresh the selection.</Notice>}
          {unavailable && <Notice kind="warn">Some requested tests are no longer available. Choose the tests to run.</Notice>}
          {error && <Notice kind="error">{error}</Notice>}
          <button class="btn primary" onClick={run} disabled={!ready || !!changed || busy}>
            <Icon name="play" />{busy ? "Starting…" : "Run checks"}
          </button>
          <p class="muted small">Uses saved accounts and setup. Runs in the background without submissions or model calls.</p>
          <button class="link small" disabled={busy} onClick={() => {setUnavailable(false); setSelected(undefined); setAttempt(attempt + 1)}}>
            <Icon name="refresh" size={14} /> Refresh selection
          </button>
        </aside>
      </div>
    </>
  )
}
