import { useEffect, useRef, useState } from "preact/hooks"
import type { Planned } from "../src/stability/http.ts"
import { api, Icon, message, Notice } from "./ui.tsx"
import { home, pastedReports, planRequest, resultsLink } from "./stability-links.ts"
import { SeriesResults } from "./stability-results.tsx"
import { count, errorBox, Layout } from "./verify-shared.tsx"

const choices = [2, 3, 4, 5]

function Compare() {
  const [text, setText] = useState("")
  const [error, setError] = useState("")
  function compare(e: Event) {
    e.preventDefault()
    const { ids, series, runs } = pastedReports(text)
    if (ids.length > 5) return setError("Compare up to 5 reports at a time.")
    if (ids.length < 2 && !series) return setError("Paste at least 2 different report links or IDs.")
    location.hash = resultsLink(ids, runs)
  }
  return (
    <section class="work-surface verify-pad stability-compare" aria-labelledby="stability-compare">
      <h2 id="stability-compare">Compare saved reports</h2>
      <p class="muted" id="stability-compare-help">
        Paste 2 to 5 report links or IDs of the same tests, site and release. The address of an earlier series also works.
        This reads saved evidence and does not contact the site.
      </p>
      <form onSubmit={compare}>
        <label>
          Report links or IDs
          <textarea rows={3} value={text} spellcheck={false} aria-describedby="stability-compare-help"
            onInput={(e) => {
              setText(e.currentTarget.value)
              setError("")
            }} />
        </label>
        {errorBox(error)}
        <button class="btn" disabled={!text.trim()}>Compare reports</button>
      </form>
    </section>
  )
}

function Tests({ plan }: { plan: Planned }) {
  const reasons = (name: string) =>
    plan.blockers.flatMap((b) => (b.startsWith(name + " · ") ? [b.slice(name.length + 3)] : []))
  const general = plan.blockers.filter((b) => !plan.tests.some((t) => b.startsWith(t.name + " · ")))
  return (
    <>
      {general.map((text) => <p class="verify-issue stability-blocker" key={text}>{text}</p>)}
      <ul class="stability-plan">
        {plan.tests.map((t) => (
          <li key={t.name}>
            <b>{t.name}</b>
            <small>
              {t.widths.length ? t.widths.join(" / ") + " px" : ["API · GET", ...new Set(t.endpoints)].join(" · ")}
            </small>
            {reasons(t.name).map((text) => <p class="verify-issue" key={text}>{text}</p>)}
          </li>
        ))}
      </ul>
    </>
  )
}

function Setup({ environment, search }: { environment: string; search: string }) {
  const { request, runs: initial } = planRequest(environment, search)
  const [runs, setRuns] = useState(initial)
  const [plan, setPlan] = useState<Planned>()
  // Only an unchanged preview of this exact choice can be started.
  const [reviewed, setReviewed] = useState(false)
  const [attempt, setAttempt] = useState(0)
  const [error, setError] = useState("")
  const [busy, setBusy] = useState(false)
  const heading = useRef<HTMLHeadingElement>(null)
  useEffect(() => heading.current?.focus({ preventScroll: true }), [])
  useEffect(() => {
    const controller = new AbortController()
    setReviewed(false)
    setError("")
    api<Planned>("stability/plan", { request, runs }, controller.signal)
      .then((next) => {
        setPlan(next)
        setReviewed(true)
      })
      .catch((e) => {
        if (!controller.signal.aborted) setError(message(e))
      })
    return () => controller.abort()
  }, [runs, attempt])
  async function start() {
    if (!plan || !reviewed || busy) return
    setBusy(true)
    setError("")
    try {
      const series = await api<{ ids: string[]; runs: number }>("stability/start", { request, runs, expect: plan.stamp })
      location.hash = resultsLink(series.ids, series.runs)
    } catch (e) {
      setError(message(e))
      setReviewed(false)
    } finally {
      setBusy(false)
    }
  }
  const { release } = request
  const names = request.tests ?? plan?.tests.map((t) => t.name)
  return (
    <Layout>
      <div class="row wrap spread">
        <h1 tabIndex={-1} ref={heading}>Measure stability</h1>
        <a class="link" href={"#runs/deployment/" + environment + (names?.length ? "/" + names.join(",") : "")}>Change tests</a>
      </div>
      <p class="lede">Run the same saved tests several times in a row to see whether a result repeats.</p>
      <div class="verify-columns stability">
        <section class="work-surface verify-main">
          <div class="verify-pad">
            <h2>{plan ? count(plan.tests.length, "test") : "Tests"} on {environment}</h2>
            {plan?.host && <p class="muted">{plan.host}</p>}
          </div>
          {!plan && !error && <p class="verify-pad" role="status">Checking saved plans…</p>}
          {plan && <Tests plan={plan} />}
        </section>
        <aside class="work-surface verify-pad deploy-summary" aria-label="Series">
          <div>
            <h2 id="stability-runs">Runs of each test</h2>
            <div class="segmented stability-runs" role="group" aria-labelledby="stability-runs">
              {choices.map((n) => (
                <button type="button" key={n} class={n === runs ? "selected" : ""} aria-pressed={n === runs}
                  disabled={busy} onClick={() => setRuns(n)}>{n}</button>
              ))}
            </div>
          </div>
          {plan && (
            <div role="status">
              {plan.ready ? (
                <strong>{plan.executions} test runs, one after another</strong>
              ) : (
                <p class="verify-issue">Nothing can start until every selected test is ready.</p>
              )}
            </div>
          )}
          <ul class="stability-terms">
            <li>Sends real requests as a guest. It does not submit data or call a model.</li>
            <li>A pass or a failure never ends the series early.</li>
            <li>Every run is an ordinary report with its own evidence.</li>
            {release && <li>Confirms release {release.expected} before and after every run. A different release ends the series.</li>}
            {plan && <li>{plan.limit}</li>}
          </ul>
          {plan?.active && (
            <Notice kind="warn">
              A series for {plan.active.environment} is still running.{" "}
              <a class="link" href={resultsLink(plan.active.ids, plan.active.runs)}>Open it</a>
            </Notice>
          )}
          {error && <Notice kind="error">{error}</Notice>}
          <button class="btn primary" disabled={!plan?.ready || !!plan.active || !reviewed || busy} onClick={start}>
            <Icon name="play" />{busy ? "Starting…" : "Start " + runs + " runs"}
          </button>
          <p class="muted small">You can leave the page while it runs. Quitting Workbench stops the series.</p>
          <button class="link small" disabled={busy} onClick={() => setAttempt(attempt + 1)}>
            <Icon name="refresh" size={14} /> Refresh selection
          </button>
        </aside>
      </div>
      <Compare />
    </Layout>
  )
}

export function Stability({ hash, select }: { hash: string; select: (hash: string) => void }) {
  const at = hash.indexOf("?")
  const [path, search] = at < 0 ? [hash, ""] : [hash.slice(0, at), hash.slice(at + 1)]
  const [, , mode, name, runs] = path.split("/")
  if (mode === "plan" && name) return <Setup key={hash} environment={name} search={search} />
  if (mode === "results" && name && choices.includes(Number(runs)))
    return <SeriesResults ids={name.split(",")} runs={Number(runs)} select={select} />
  return (
    <Layout>
      <h1>Measure stability</h1>
      <p class="lede">
        {path !== home && "This address does not name a selection. "}
        <a class="link" href="#runs/deployment">Choose a deployment</a> and its tests, then select Measure stability.
      </p>
      <Compare />
    </Layout>
  )
}
