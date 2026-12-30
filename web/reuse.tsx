import { useEffect, useRef, useState } from "preact/hooks"
import type { Catalog } from "../src/model.ts"
import type { Obstacle, ReusePreview, ReuseResult, ReuseRow } from "../src/reuse.ts"
import { suiteLink } from "./suite.tsx"
import { api, Icon, message, Notice, type Refresh } from "./ui.tsx"
import { count, errorBox, Layout } from "./verify-shared.tsx"

const deployment = (site: string, tests?: string[]) => "#runs/deployment/" + site + (tests?.length ? "/" + tests.join(",") : "")
export const reuseLink = (site: string, tests?: string[]) => "#runs/reuse/" + site + (tests?.length ? "/" + tests.join(",") : "")
const pairSuite = (from: string, to: string, tests: { test: string; as?: string }[]) =>
  suiteLink([{ environment: from, tests: tests.map((t) => t.test) }, { environment: to, tests: tests.map((t) => t.as!) }])
const fits = (t: ReuseRow) => t.state !== "blocked"
const facts = (t: ReuseRow) =>
  [t.kind, t.widths.length ? t.widths.join(" / ") + " px" : "No browser", t.interacts && "Uses controls", t.screenshots && "Screenshots"]
    .filter(Boolean)
    .join(" · ")

function Reasons({ list }: { list: Obstacle[] }) {
  return (
    <ul class="reuse-reasons">
      {list.map(({ text, open }) => (
        <li key={text}>
          {text}
          {open && (
            <>
              {" "}
              <a class="link small" href={open.view === "setup" ? "#environments/" + open.site : deployment(open.site)}>
                {open.view === "setup" ? "Open setup for " : "Open tests for "}{open.site}
              </a>
            </>
          )}
        </li>
      ))}
    </ul>
  )
}

function Mapping({ preview: { from, to } }: { preview: ReusePreview }) {
  return (
    <dl class="reuse-sites">
      <div><dt>From</dt><dd><b>{from.name}</b><span>{from.address}</span></dd></div>
      <div><dt>To</dt><dd><b>{to.name}</b><span>{to.address}</span></dd></div>
    </dl>
  )
}

function Copy({ row, preview: { from, to } }: { row: ReuseRow; preview: ReusePreview }) {
  return (
    <li>
      <h3>{row.test}</h3>
      <p>{row.state === "saved" ? "Already saved as " : "New test "}<b>{row.as}</b> on {to.name}</p>
      {row.goal !== row.kind && <p class="muted small">{row.goal}</p>}
      <p class="muted small">{facts(row)}</p>
      {row.endpoints.map((e) => (
        <p class="small" key={e.name}>
          {e.name === "entry" ? "Start address" : "Endpoint " + e.name} <code>{e.path}</code> on {from.name} and {to.name}
        </p>
      ))}
      {row.notes.map((n) => <p class="verify-issue" key={n}>{n}</p>)}
      <details open={row.interacts}>
        <summary>{count(row.steps.length, "step")} on {to.name}<span class="sr-only"> for {row.as}</span></summary>
        <ol>{row.steps.map((s, i) => <li key={i}>{s}</li>)}</ol>
      </details>
    </li>
  )
}

export function Reuse({ data, name, tests, refresh }: { data: Catalog; name: string; tests?: string; refresh: Refresh }) {
  const sites = data.environments.filter((e) => !e.localOnly && !e.builtin)
  const site = sites.find((e) => e.name === name)
  const others = sites.filter((e) => e.name !== name)
  const [to, setTo] = useState("")
  const [overview, setOverview] = useState<ReusePreview>()
  const [selected, setSelected] = useState<string[]>(tests?.split(",") ?? [])
  const [review, setReview] = useState<ReusePreview>()
  const [done, setDone] = useState<ReuseResult>()
  const [error, setError] = useState("")
  const [busy, setBusy] = useState(false)
  const [attempt, setAttempt] = useState(0)
  const heading = useRef<HTMLHeadingElement>(null)
  const alert = useRef<HTMLDivElement>(null)

  // How every test would fit is only a guide for the selection. The review
  // checks the chosen tests again and is what a save has to match.
  useEffect(() => {
    if (!to) return
    const request = new AbortController()
    setOverview(undefined)
    setError("")
    api<ReusePreview>("reuse/review", { from: name, to }, request.signal)
      .then(setOverview)
      .catch((e) => { if (!request.signal.aborted) setError(message(e)) })
    return () => request.abort()
  }, [to, attempt])
  const step = done ? "done" : review ? "review" : "choose"
  const first = useRef(true)
  useEffect(() => {
    if (first.current) first.current = false
    else {
      window.scrollTo(0, 0)
      heading.current?.focus({ preventScroll: true })
    }
  }, [step, review])
  useEffect(() => {
    if (error && !busy) alert.current?.focus()
  }, [error, busy])

  async function act(work: () => Promise<void>) {
    if (busy) return
    setBusy(true)
    setError("")
    try {
      await work()
    } catch (e) {
      // Without a reply the outcome is unknown. A new review shows it.
      setError(e instanceof TypeError || e instanceof SyntaxError
        ? "The local app did not answer. " + (review ? "The tests may already be saved. Review again to see." : "Check that it is still running.")
        : message(e))
    } finally {
      setBusy(false)
    }
  }
  const check = (names: string[]) =>
    act(async () => {
      const next = await api<ReusePreview>("reuse/review", { from: name, to, tests: names })
      setSelected(names)
      setReview(next)
    })
  const save = () =>
    act(async () => {
      const result = await api<ReuseResult>("reuse/save", { input: { from: name, to, tests: selected }, expect: review!.stamp })
      await refresh()
      setDone(result)
    })
  const problem = <div ref={alert} tabIndex={-1} class="reuse-problem">{errorBox(error)}</div>

  if (!site || !others.length)
    return (
      <Layout>
        <h1>Reuse tests on another site</h1>
        {site
          ? <p class="lede">You need a second website. <a class="link" href="#environments">Register one</a>, then come back to choose tests.</p>
          : <Notice kind="error">This website is unavailable. <a class="link" href="#runs/deployment">Choose a website</a></Notice>}
      </Layout>
    )

  if (done) {
    const added = done.tests.filter((t) => t.saved).length
    return (
      <Layout>
        <h1 tabIndex={-1} ref={heading}>{added ? count(added, "test") + " saved for " + done.to : "Already saved for " + done.to}</h1>
        <p class="lede">Nothing has run yet. Check both websites with the same tests, or open {done.to} on its own.</p>
        <div class="row wrap reuse-next">
          <a class="btn primary" href={pairSuite(done.from, done.to, done.tests)}>
            Preview both sites in one suite<Icon name="right" />
          </a>
          <a class="link" href={deployment(done.to, done.tests.map((t) => t.as))}>Open only {done.to}</a>
        </div>
        <div class="work-surface verify-pad">
          <h2>Tests on {done.to}</h2>
          <ul class="reuse-saved">
            {done.tests.map((t) => (
              <li key={t.as}><b>{t.as}</b> <span class="muted small">from {t.test}{!t.saved && " · already saved"}</span></li>
            ))}
          </ul>
        </div>
      </Layout>
    )
  }

  if (review) {
    const blocked = review.tests.filter((t) => !fits(t))
    const good = review.tests.filter(fits)
    const added = good.filter((t) => t.state === "new").length
    return (
      <Layout>
        <h1 tabIndex={-1} ref={heading}>Review tests for {to}</h1>
        <p class="lede">Nothing is saved yet, and neither website was contacted.</p>
        <div class="verify-columns">
          <div class="work-surface verify-main reuse-review">
            <div class="verify-pad"><Mapping preview={review} /></div>
            {!!blocked.length && (
              <section class="verify-pad" aria-labelledby="reuse-blocked">
                <h2 id="reuse-blocked">{count(blocked.length, "test")} cannot be reused</h2>
                <ul class="reuse-tests">
                  {blocked.map((t) => <li key={t.test}><h3>{t.test}</h3><p class="muted small">{t.goal}</p><Reasons list={t.obstacles} /></li>)}
                </ul>
              </section>
            )}
            {!!good.length && (
              <section class="verify-pad" aria-labelledby="reuse-good">
                <h2 id="reuse-good">{good.length === 1 ? "1 test fits" : good.length + " tests fit"}</h2>
                <ul class="reuse-tests">{good.map((t) => <Copy key={t.test} row={t} preview={review} />)}</ul>
              </section>
            )}
            {!!review.differences.length && (
              <section class="verify-pad" aria-labelledby="reuse-different">
                <h2 id="reuse-different">Settings that stay different</h2>
                <ul class="reuse-reasons">{review.differences.map((d) => <li key={d}>{d}</li>)}</ul>
              </section>
            )}
          </div>
          <aside class="work-surface verify-pad deploy-summary">
            <h2>{blocked.length ? "Cannot save yet" : added ? "If you save" : "Already saved"}</h2>
            {!blocked.length && (
              <ul class="reuse-effect">
                <li>{added ? count(added, "separate test") + " will be added to " + to + "." : "Nothing new will be added."}</li>
                <li>Tests on {name} stay as they are. Later edits do not carry over.</li>
                <li>No account, session, data, permission or setting is copied.</li>
                <li>Nothing runs until you start it.</li>
              </ul>
            )}
            {!!blocked.length && (
              <Notice kind="warn">Nothing can be saved while a selected test does not fit. Leave it out or resolve the reason.</Notice>
            )}
            {problem}
            {error && <button class="btn" disabled={busy} onClick={() => check(selected)}><Icon name="refresh" />Review again</button>}
            {blocked.length ? (
              !!good.length && (
                <button class="btn primary" disabled={busy} onClick={() => check(good.map((t) => t.test))}>
                  Leave out {blocked.length} and review {good.length}
                </button>
              )
            ) : added ? (
              <button class="btn primary" disabled={busy || !!error} onClick={save}>
                <Icon name="save" />{busy ? "Working…" : "Save " + count(added, "test") + " for " + to}
              </button>
            ) : (
              <a class="btn primary" href={pairSuite(name, to, good)}>Preview both sites in one suite<Icon name="right" /></a>
            )}
            <button class="link" disabled={busy} onClick={() => { setReview(undefined); setError("") }}>
              <Icon name="back" size={15} />Change selection
            </button>
          </aside>
        </div>
      </Layout>
    )
  }

  const rows = overview?.tests ?? []
  const known = rows.map((t) => t.test)
  const fitting = rows.filter(fits).map((t) => t.test)
  const missing = overview ? selected.filter((t) => !known.includes(t)) : []
  return (
    <Layout>
      <div class="row wrap spread">
        <h1 tabIndex={-1} ref={heading}>Reuse tests on another site</h1>
        <a class="link" href={deployment(name)}>Back to {name}</a>
      </div>
      <p class="lede">Save guest tests from <b>{name}</b> as separate tests for another registered website. You review each one first.</p>
      <div class="verify-columns">
        <div class="work-surface verify-main">
          <div class="verify-pad reuse-choice">
            <label>
              Destination
              <select value={to} disabled={busy} onChange={(e) => setTo(e.currentTarget.value)}>
                <option value="" disabled>Choose a website</option>
                {others.map((e) => <option key={e.name} value={e.name}>{e.name} · {e.host}</option>)}
              </select>
            </label>
            {overview && <Mapping preview={overview} />}
          </div>
          {!to && <p class="verify-pad muted">Choose a destination to see which tests fit.</p>}
          {to && !overview && !error && <p class="verify-pad" role="status">Checking saved tests…</p>}
          {overview && !rows.length && <p class="verify-pad muted">{name} has no saved tests.</p>}
          {!!rows.length && (
            <>
              <div class="deployment-choices row wrap">
                <span class="muted small" role="status">{fitting.length} of {rows.length} fit {to}</span>
                <button class="link small" disabled={busy || !fitting.length} onClick={() => setSelected(fitting)}>Select those that fit</button>
                <button class="link small" disabled={busy || !selected.length} onClick={() => setSelected([])}>Clear</button>
              </div>
              <fieldset class="reuse-list">
                <legend class="sr-only">Tests from {name}</legend>
                {rows.map((t) => (
                  <div class="deployment-test" key={t.test}>
                    <label class="verify-option">
                      <input type="checkbox" checked={selected.includes(t.test)} disabled={busy}
                        onChange={(e) => setSelected([...known, ...missing].filter((n) => n === t.test ? e.currentTarget.checked : selected.includes(n)))} />
                      <span>
                        <b>{t.test}</b>
                        {t.goal !== t.kind && <small>{t.goal}</small>}
                        <small>{facts(t)}{t.state === "saved" && " · Already saved as " + t.as}</small>
                      </span>
                    </label>
                    {!fits(t) && <div class="verify-issue"><b>Does not fit</b><Reasons list={t.obstacles} /></div>}
                  </div>
                ))}
              </fieldset>
            </>
          )}
        </div>
        <aside class="work-surface verify-pad deploy-summary">
          <h2>{overview ? count(selected.length, "test") + " selected" : "Selection"}</h2>
          {!!missing.length && (
            <Notice kind="warn">
              No longer saved for {name}: {missing.join(", ")}.{" "}
              <button class="link small" onClick={() => setSelected(selected.filter((t) => known.includes(t)))}>Remove from selection</button>
            </Notice>
          )}
          {!!overview?.unreadable && (
            <Notice kind="warn">{count(overview.unreadable, "saved test")} cannot be read and may be missing here. Check Saved tests.</Notice>
          )}
          {problem}
          {error && !overview && <button class="btn" onClick={() => setAttempt(attempt + 1)}><Icon name="refresh" />Try again</button>}
          <button class="btn primary" disabled={busy || !overview || !selected.length || !!missing.length} onClick={() => check(selected)}>
            {busy ? "Checking…" : "Review selection"}<Icon name="right" />
          </button>
          <p class="muted small">The review reads local files only. It does not contact either website.</p>
        </aside>
      </div>
    </Layout>
  )
}
