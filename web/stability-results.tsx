import { useEffect, useRef, useState } from "preact/hooks"
import type { Results } from "../src/stability/http.ts"
import {
  agreement, checkTitle, findings, label, measurementNotes, measurementStatus, ordered, tones,
} from "../src/stability/labels.ts"
import type { CheckReadings, Measurement, Outside, TestAgreement } from "../src/stability/types.ts"
import type { Verdict } from "../src/model.ts"
import { api, displayDate, findingLink, Icon, Mark, message, Notice } from "./ui.tsx"
import { home, planLink, resultsLink } from "./stability-links.ts"
import { count, errorBox, Layout, runReport } from "./verify-shared.tsx"

const marks: Record<string, Verdict> = { missing: "inconclusive", absent: "inconclusive", interrupted: "inconclusive" }
const mark = (status: string) => marks[status] ?? (status as Verdict)

function State({ value, text }: { value: Verdict; text: string }) {
  return <span class={"badge " + value}><Mark value={value} decorative />{text}</span>
}

// The command line calls each of these a measurement. The app asks for a number
// of runs, so it uses that word throughout.
const inApp = (text: string) => text.replace(/\bmeasurement(s?)\b/g, "run$1")

// The same advice serves the command line. Name the matching control here and
// turn run IDs into links.
function Advice({ text, results = [] }: { text: string; results?: TestAgreement["results"] }) {
  const plain = inApp(text)
    .replace("Add --release if", "Select Check the release ID for the deployment if")
    .replace("qa verify --wait-seconds can confirm the release first.", "A deployment check can wait for the rollout first.")
    .replace(/qa compare (\S+) (\S+)/, "$1 and $2")
    .replace(/qa show (\S+)/, "$1")
  return (
    <li>
      {plain.split(/([0-9a-f]{8}-[0-9a-f-]{27})/).map((part, i) =>
        i % 2 ? <a class="link" href={"#runs/" + part}>run {results.find((r) => r.run === part)?.measurement}</a> : part,
      )}
    </li>
  )
}

function Check({ check: c, results, live }: { check: CheckReadings; results: TestAgreement["results"]; live: boolean }) {
  // One reading, or a series that is still going, cannot show agreement yet.
  const verdict = c.differs ? "Differs" : !live && c.readings.length > 1 ? "Same each time" : undefined
  return (
    <details open={c.differs}>
      <summary>{checkTitle(c)}{verdict && " · " + verdict}</summary>
      <ol class="stability-readings">
        {c.readings.map((r) => {
          const run = results.find((t) => t.measurement === r.measurement)?.run
          const text = r.measurement + " " + label(r.status)
          const facts = [r.http !== undefined && "HTTP " + r.http, r.ms !== undefined && r.ms + " ms", r.status !== "pass" && r.actual]
          return (
            <li key={r.measurement}>
              {run && r.status !== "absent" ? <a class="link" href={findingLink(run, c.ref)}>{text}</a> : <span>{text}</span>}
              <span>{facts.filter(Boolean).join(" · ")}</span>
            </li>
          )
        })}
      </ol>
    </details>
  )
}

type Shown = { measurements: Measurement[]; live: boolean; lost: boolean }
// While a series runs, an unfinished run is waiting. After losing contact with
// the app nobody knows, so say that.
const unfinished = (state: Measurement["state"], lost: boolean) =>
  lost ? ["inconclusive", "Unknown"] as const : state === "running" ? ["running", "Running"] as const : ["cancelled", "Waiting"] as const

function Test({ t, measurements, live, lost }: Shown & { t: TestAgreement }) {
  const state = (n: number) => measurements[n - 1]!.state
  // A run that never started has one reason. It is listed with the reports.
  const notes = t.results.filter((r) => (r.reason || r.recorded) && state(r.measurement) === "finished")
  return (
    <li class="stability-test">
      <h3>{t.name}</h3>
      {!live && <p class="muted">{agreement(t)}</p>}
      <ol class="stability-steps" aria-label={"Results of " + t.name + " in order"}>
        {t.results.map((r) => {
          const now = state(r.measurement)
          const [value, name] = live && (now === "running" || now === "not-run")
            ? unfinished(now, lost) : [mark(r.status), label(r.status)] as const
          const text = r.measurement + " " + name
          return (
            <li key={r.measurement}>
              {r.run ? (
                <a class={"badge " + value} href={"#runs/" + r.run} aria-label={"Open run " + text + " of " + t.name}>
                  <Mark value={value} decorative />{text}
                </a>
              ) : (
                <State value={value} text={text} />
              )}
            </li>
          )
        })}
      </ol>
      {notes.map((r) => (
        <p class="verify-issue" key={r.measurement}>
          {["Run " + r.measurement, r.recorded && "recorded as " + label(r.recorded).toLowerCase(), r.reason && inApp(r.reason)].filter(Boolean).join(" · ")}
        </p>
      ))}
      {t.checks.map((c) => <Check key={c.ref} check={c} results={t.results} live={live} />)}
      {!!t.moreChecks && <p class="muted small">{count(t.moreChecks, "more check")} in the linked runs</p>}
      {!live && !!t.next.length && (
        <ul class="verify-next stability-next">{t.next.map((text) => <Advice key={text} text={text} results={t.results} />)}</ul>
      )}
    </li>
  )
}

function Reports({ measurements, live, lost }: Shown) {
  return (
    <section class="work-surface verify-pad stability-reports">
      <h2>Reports</h2>
      <ol>
        {measurements.map((m) => {
          const [value, name] = live && (m.state === "running" || m.state === "not-run")
            ? unfinished(m.state, lost)
            : [m.state === "finished" ? m.verdict : m.state === "running" ? "running" : m.state === "not-run" ? "cancelled" : "inconclusive", measurementStatus(m)] as const
          return (
            <li key={m.number}>
              <div class="row wrap">
                <State value={value} text={m.number + " " + name} />
                {m.id && (
                  <a class="link" href={runReport(m.id)}>
                    Report {m.number}{m.started && " · " + displayDate(m.started)}
                  </a>
                )}
              </div>
              {!live && measurementNotes(m).map((text) => <small key={text}>{inApp(text)}</small>)}
            </li>
          )
        })}
      </ol>
    </section>
  )
}

type OthersProps = { total: number; failed: number; reports: Outside[]; ids: string[]; runs: number; pinned: boolean }
function Others({ total, failed, reports, ids, runs, pinned }: OthersProps) {
  const together = ids.length + total
  return (
    <section class="work-surface verify-pad stability-reports">
      <h2>Not in this series</h2>
      <p class="muted">
        {count(total, "other report")} of exactly these tests on this site{pinned && " and release"}{failed > 0 && ". " + failed + " failed"}.
      </p>
      <ul>
        {reports.map((r) => (
          <li key={r.id} class="row wrap">
            <State value={mark(r.verdict)} text={label(r.verdict)} />
            <a class="link" href={runReport(r.id)}>{displayDate(r.started)}</a>
          </li>
        ))}
      </ul>
      {total > reports.length && <p class="muted">Only the latest {reports.length} are listed.</p>}
      {together <= 5 && reports.every((r) => r.verdict !== "running") && (
        <a class="link" href={resultsLink([...ids, ...reports.map((r) => r.id)], Math.max(runs, together))}>
          Compare all {together} together
        </a>
      )}
    </section>
  )
}

function Finding({ data: { summary: s } }: { data: Results }) {
  return (
    <section class="work-surface verify-pad stability-finding" aria-label="Finding">
      <h2><Mark value={tones[s.finding]} decorative /> {findings[s.finding]}</h2>
      <p>{inApp(s.headline)}</p>
      {s.issues.map((text) => <p class="verify-issue" key={text}>{inApp(text)}</p>)}
      {!!s.next.length && <ul class="verify-next stability-next">{s.next.map((text) => <Advice key={text} text={text} />)}</ul>}
    </section>
  )
}

function Progress({ data, lost }: { data: Results; lost: boolean }) {
  const { finished, stopping, browser, rollout } = data.live!
  return (
    <section class="work-surface verify-pad stability-finding" aria-label="Progress">
      <div role="status">
        <h2>
          {lost ? "Connection lost" : stopping ? "Stopping the series" : "Run " + Math.min(finished + 1, data.runs) + " of " + data.runs + " in progress"}
        </h2>
      </div>
      {!lost && <progress aria-label="Finished runs" max={data.runs} value={finished} />}
      {lost ? (
        <p>
          If Workbench was closed, the series stopped and its finished reports are kept. After a restart, reload this
          page to see them together.
        </p>
      ) : (
        <>
          <p class="stability-now">
            {stopping ? "Finished results are kept. No further run starts."
              : browser ? <>Testing <a class="link" href={"#runs/" + browser.run}>{browser.test}</a> · {browser.position} of {browser.total}</>
              : rollout ?? "Preparing the next test"}
          </p>
          <p class="muted">You can leave this page. Keep Workbench open until the series ends.</p>
        </>
      )}
    </section>
  )
}

export function SeriesResults({ ids, runs, select }: { ids: string[]; runs: number; select: (hash: string) => void }) {
  const path = ids.join(",") + "/" + runs
  const [loaded, setLoaded] = useState<Results>()
  const [error, setError] = useState("")
  const [notice, setNotice] = useState("")
  const [lost, setLost] = useState(false)
  const [attempt, setAttempt] = useState(0)
  const [stopping, setStopping] = useState(false)
  const heading = useRef<HTMLHeadingElement>(null)
  // A longer address of the same series keeps its results on screen.
  const data = loaded && loaded.runs === runs && ids.every((id) => loaded.ids.includes(id)) ? loaded : undefined
  const live = useRef(false)
  useEffect(() => {
    const controller = new AbortController()
    let timer: ReturnType<typeof setTimeout> | undefined
    const again = () => {
      timer = setTimeout(load, document.hidden ? 5000 : 1000)
    }
    async function load() {
      try {
        const next = await api<Results>("stability/" + path, undefined, controller.signal)
        if (controller.signal.aborted) return
        setLoaded(next)
        setLost(false)
        setError("")
        if (live.current && !next.live) setNotice("Series ended · " + findings[next.summary.finding])
        else if (attempt && !next.live) setNotice("Evidence checked again · " + new Date().toLocaleTimeString())
        live.current = !!next.live
        if (next.ids.length > ids.length) select(resultsLink(next.ids, runs))
        else if (next.live) again()
      } catch (e) {
        if (controller.signal.aborted) return
        if (!live.current) return setError(message(e))
        setLost(true)
        again()
      }
    }
    void load()
    return () => {
      controller.abort()
      clearTimeout(timer)
    }
  }, [path, attempt])
  useEffect(() => heading.current?.focus({ preventScroll: true }), [!!data])
  async function stop() {
    setStopping(true)
    // The button goes away. Keep the keyboard position near the result.
    heading.current?.focus({ preventScroll: true })
    try {
      await api("stability/stop", { id: ids[0] })
      setAttempt(attempt + 1)
    } catch (e) {
      setError(message(e))
    } finally {
      setStopping(false)
    }
  }
  if (!data)
    return (
      <Layout>
        <h1>Stability</h1>
        {error ? (
          <>
            {errorBox(error)}
            <p class="row wrap">
              {ids.map((id, i) => <a class="link" key={id} href={runReport(id)}>Report {i + 1}</a>)}
              <a class="link" href={home}>Compare other reports</a>
            </p>
          </>
        ) : (
          <p role="status">Reading evidence…</p>
        )}
      </Layout>
    )
  const { summary: s, request } = data
  // Repeat exactly the tests in these reports, even if others were added.
  const again = planLink({ ...request, tests: s.tests.map((t) => t.name) }, runs)
  const measurements = s.measurements.map((m, i): Measurement =>
    data.live && i >= data.live.finished && data.ids[i] ? { ...m, state: "running", id: data.ids[i] } : m)
  return (
    <Layout>
      <p class="verify-kicker">Stability</p>
      <div class="row wrap spread">
        <h1 tabIndex={-1} ref={heading}>{s.title}</h1>
        <div class="row wrap">
          {data.live ? !lost && (
            <button class="btn" disabled={stopping || data.live.stopping} onClick={stop}>
              <Icon name="stop" /> Stop series
            </button>
          ) : (
            <>
              <a class="btn" href={again}>Measure again</a>
              <button class="btn" onClick={() => setAttempt(attempt + 1)}><Icon name="refresh" /> Recheck evidence</button>
            </>
          )}
        </div>
      </div>
      <p class="lede">
        {[s.started && displayDate(s.started), s.release && "Release " + s.release.expected, data.live ? "" : s.finished + " of " + s.planned + " runs finished"]
          .filter(Boolean).join(" · ")}
      </p>
      {error && <Notice kind="error">{error}</Notice>}
      <p role="status" class={notice.startsWith("Series") ? "sr-only" : "stability-notice"}>{notice}</p>
      {data.live ? <Progress data={data} lost={lost} /> : <Finding data={data} />}
      <div class="verify-columns stability">
        <section class="work-surface verify-main">
          <h2 class="verify-pad">Results by test</h2>
          <ul class="stability-tests">
            {(data.live ? s.tests : ordered(s.tests)).map((t) => (
              <Test key={t.name} t={t} measurements={measurements} live={!!data.live} lost={lost} />
            ))}
          </ul>
        </section>
        <aside aria-label="Reports">
          <Reports measurements={measurements} live={!!data.live} lost={lost} />
          {!data.live && (
            <>
              {s.outside && <Others {...s.outside} ids={data.ids} runs={runs} pinned={!!s.release} />}
              <section class="work-surface verify-pad stability-share">
                <h2>Share</h2>
                <a class="btn" href={"/api/stability/" + path + "/report.html"} download><Icon name="export" /> Download summary</a>
                <p class="muted small">One HTML page without the original evidence. Check names and observations before sharing.</p>
                {s.recheck && (
                  <details>
                    <summary>Use from a terminal</summary>
                    <code>{s.recheck}</code>
                  </details>
                )}
              </section>
            </>
          )}
        </aside>
      </div>
      {!data.live && <div class="stability-limits">{s.limits.map((text) => <p key={text}>{text}</p>)}</div>}
    </Layout>
  )
}
