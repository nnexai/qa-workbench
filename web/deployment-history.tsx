import { useEffect, useState } from "preact/hooks"
import type {
  Answer,
  HistoryReport,
  HistorySubject,
  HistorySubjects,
  Point,
  ReleaseHistory,
  Trend,
  TrendState,
} from "../src/verify/release-history.ts"
import { api, Badge, displayDate, Icon, jumpTo, Mark, message, Notice, statuses } from "./ui.tsx"
import { count, Layout, runReport } from "./verify-shared.tsx"
import { sidebar } from "./sidebar.ts"

const home = "#runs/history"
const pathOf = (s: HistorySubject) => s.kind + "/" + s.id
export const historyLink = (kind: string, id: string) => home + "/" + kind + "/" + id
const previewLink = (s: HistorySubject, tests?: string[]) =>
  (s.kind === "android" ? "#runs/android/" : "#runs/deployment/") + s.id + (tests ? "/" + tests.join(",") : "")

const groups: [title: string, states: TrendState[], detail?: string][] = [
  ["Regressed", ["regressed"]],
  ["Failing", ["failing", "unmatched"]],
  ["Unreliable", ["unreliable"]],
  ["Gaps", ["review", "gap", "absent"], "These have no usable result in the latest report."],
  ["Recovered", ["recovered"]],
  ["Passing", ["first", "steady"]],
  ["Removed", ["retired"], "These tests are no longer saved for this environment."],
]
const marks = { pass: "pass", fail: "fail", review: "review", gap: "inconclusive" } as const
const outcomes = { pass: "Passed", fail: "Failed", review: "Needs review", gap: "No usable result" }
const stripLimit = 12
// A finished report without a verdict could not be verified against its record.
const phases = { running: "Running", stopping: "Stopping", interrupted: "Interrupted", finished: "Unreadable" }
// Open a suite at this deployment, since its card may sit below the others.
const reportOf = (h: ReleaseHistory, id: string) =>
  runReport(id, h.reports.find((r) => r.id === id)?.suite && h.subject)
const evidence = (h: ReleaseHistory, p: Point) => (p.run ? "#runs/" + p.run : reportOf(h, p.report))
const on = (p: Point) => displayDate(p.started)
const measured = (p?: Point) => p && outcomes[p.outcome].toLowerCase() + " on " + on(p)

function headline(h: ReleaseHistory, unit: string) {
  const { count: n } = h
  const texts: Record<Answer, string> = {
    regressed: count(n.regressed, unit) + " regressed",
    failing: n.failing
      ? count(n.failing + n.unmatched, unit) + (n.failing + n.unmatched === 1 ? " is" : " are") + " failing"
      : count(n.unmatched, unit) + " failed with no comparable earlier result",
    unreliable: count(n.unreliable, unit) + (n.unreliable === 1 ? " gives" : " give") + " mixed results",
    partial: "No regression in " + count(n.recovered + n.steady, "compared " + unit),
    clear: "No regression in " + count(n.recovered + n.steady, "compared " + unit),
    unknown: n.first ? "Nothing to compare yet" : "The latest report cannot answer this",
  }
  return texts[h.answer]
}

const latestOf = (h: ReleaseHistory) => h.reports.find((r) => r.id === h.latest)
const gapsOf = ({ count: n }: ReleaseHistory) => n.gap + n.review + n.absent

function nextStep(h: ReleaseHistory, unit: string) {
  const first = h.tests[0]?.title
  const texts: Record<Answer, string> = {
    regressed: "Compare the failed and passing evidence for " + first + ".",
    failing: "Inspect the failure in " + first + ".",
    unreliable: "Compare a passing and a failing result before relying on either.",
    partial: h.attempt
      ? "Finish the newer check before relying on this answer."
      : h.untested
        ? h.untested.platform ? "Preview the journey on the current emulator before relying on this answer."
          : "Preview the registered " + (h.untested.journey ? "journey" : "APK") + " before relying on this answer."
        : latestOf(h)?.held && !gapsOf(h)
          ? "Every " + unit + " passed, but the check itself did not. Resolve the issue above and check again."
          : "Close the gaps before treating every " + unit + " as checked.",
    clear: "No follow-up is needed for these " + unit + "s.",
    unknown: h.count.first
      ? "Run the same checks after the next deployment to compare them."
      : "Check why the " + unit + "s have no result, then preview them again.",
  }
  return texts[h.answer]
}

function note(t: Trend, h: ReleaseHistory) {
  const phone = h.subject.kind === "android"
  const now = t.points[0]!
  const other = t.points.some((p) => !p.comparable && (p.outcome === "pass" || p.outcome === "fail"))
  const alone = other ? "Earlier results used another version of this test or its setup." : "No earlier comparable result."
  switch (t.state) {
    case "regressed":
      return "Fails now. It " + measured(t.before) + "."
    case "failing":
      return (
        "Failing since " + on(t.failingSince!) + ". " +
        (t.lastPass ? "It last passed on " + on(t.lastPass) + "." : "No comparable pass in these reports.")
      )
    case "unmatched":
      return "Fails now. " + alone
    case "unreliable":
      return phone
        ? "The same APK passed and failed this step."
        : "Passes now, but changed result " + t.changes + " times in " + t.compared +
          " comparable checks. The site or the test may be unstable."
    case "recovered":
      return "Passes now. It " + measured(t.before) + "."
    case "first":
      return "Passes now. " + alone
    case "steady":
      return "Passes now and " + measured(t.before) + "."
    case "absent":
      return (latestOf(h)?.tests ? "Not in the latest report. " : "The latest report has no result here. ") + (t.before ? "It " + measured(t.before) + "." : "It has no earlier usable result.")
    case "retired":
      return t.before ? "It last " + measured(t.before) + "." : "It has no usable result."
    default:
      return (now.reason ?? "No usable result.") +
        (now.recorded === "pass" || now.recorded === "fail" ? " Recorded as " + statuses[now.recorded].toLowerCase() + "." : "") +
        (t.before ? " It last " + measured(t.before) + "." : "")
  }
}

function Strip({ t, reports }: { t: Trend; reports: HistoryReport[] }) {
  const shown = reports.filter((r) => r.tests).slice(0, stripLimit).reverse()
  const cells = shown.map((r) => t.points.find((p) => p.report === r.id))
  const label = cells
    .map((p) => (p ? outcomes[p.outcome] + (p.comparable || p.outcome === "gap" ? "" : ", not comparable") : "Not included"))
    .join(". ")
  return (
    <span class="history-strip" role="img" aria-label={"Oldest to newest. " + label}>
      {cells.map((p, i) =>
        p ? (
          <span key={shown[i]!.id} class={marks[p.outcome] + (p.comparable || p.outcome === "gap" ? "" : " other")}>
            <Icon name={marks[p.outcome]} size={12} />
          </span>
        ) : (
          <span key={shown[i]!.id} class="none" />
        ),
      )}
    </span>
  )
}

function Test({ t, h }: { t: Trend; h: ReleaseHistory }) {
  const now = t.points[0]!
  const compared = t.state === "regressed" || t.state === "recovered" ? t.before
    : t.state === "failing" ? t.lastPass
    : t.state === "unreliable" ? t.points.find((p) => p.comparable && p.outcome === (now.outcome === "pass" ? "fail" : "pass"))
    : undefined
  const open = (t.state === "absent" || t.state === "retired" ? "Last " : "Open ") + (now.run ? "run" : "report")
  return (
    <li class="history-test">
      <div class="history-line">
        <b>{t.title}</b>
        <Strip t={t} reports={h.reports} />
      </div>
      <p>{note(t, h)}</p>
      {t.mixed && t.state !== "unreliable" && (
        <p class="history-flag">Changed result {t.changes} times in {t.compared} comparable checks. This test may be unreliable.</p>
      )}
      {t.saved === "changed" && (
        <p class="history-flag">The saved test or its setup changed after this result. Check it again.</p>
      )}
      {t.saved === "removed" && t.state !== "retired" && <p class="history-flag">This test is no longer saved for this environment.</p>}
      <div class="row wrap history-links">
        <a class="link" aria-label={open + " for " + t.title} href={evidence(h, now)}>
          {open}
        </a>
        {compared && (
          <a class="link" aria-label={"Earlier " + (compared.outcome === "pass" ? "pass" : "failure") + " for " + t.title} href={evidence(h, compared)}>
            Earlier {compared.outcome === "pass" ? "pass" : "failure"}
          </a>
        )}
      </div>
      {t.points.length > 1 && (
        <details>
          <summary aria-label={count(t.points.length, "result") + " for " + t.title}>{count(t.points.length, "result")}</summary>
          <ol>
            {t.points.map((p) => (
              <li key={p.report}>
                <Mark value={marks[p.outcome]} decorative />
                <span>
                  <a class="link" href={evidence(h, p)}>{outcomes[p.outcome]} · {on(p)}</a>
                  {!p.comparable && p.outcome !== "gap" && <small>Another version of this test or its setup. Not compared.</small>}
                  {p.reason && <small>{p.reason}</small>}
                </span>
              </li>
            ))}
          </ol>
        </details>
      )}
    </li>
  )
}

function Group({ index, h, open }: { index: number; h: ReleaseHistory; open: boolean }) {
  const [title, states, detail] = groups[index]!
  const tests = h.tests.filter((t) => states.includes(t.state))
  if (!tests.length) return null
  const list = <ul>{tests.map((t) => <Test key={t.id} t={t} h={h} />)}</ul>
  return (
    <section class="history-group" id={"history-" + index} tabIndex={-1} aria-label={title}>
      {open ? (
        <>
          <h3>{title} <span class="count">{tests.length}</span></h3>
          {detail && <p class="history-detail">{detail}</p>}
          {list}
        </>
      ) : (
        <details>
          <summary>{title} · {tests.length}</summary>
          {list}
        </details>
      )}
    </section>
  )
}

const suiteWords = {
  pass: "passed", fail: "failed", review: "needed review", inconclusive: "was incomplete", cancelled: "was cancelled",
}
// This page judges one deployment. State what the rest of its suite did, so
// that a clean answer here is not taken for a clean release.
function Suite({ h, suite }: { h: ReleaseHistory; suite: NonNullable<HistoryReport["suite"]> }) {
  const passed = suite.recorded === "pass"
  return (
    <section class={"history-suite" + (passed ? "" : " open")} aria-labelledby="history-suite">
      <p id="history-suite">
        {suite.recorded
          ? <>This check was recorded in a release suite that <b>{suiteWords[suite.recorded]}</b>.</>
          : "This check was recorded in a release suite."}{" "}
        The answer above covers {h.subject.id} only.
      </p>
      <ul>
        {suite.others.map((t) => (
          <li key={pathOf(t)}>
            {t.recorded && <Badge value={t.recorded} />}
            <a class="link" href={historyLink(t.kind, t.id)}>{t.id}</a>
            <span class="muted small">{t.kind === "android" ? "Android" : "Website or API"}</span>
          </li>
        ))}
      </ul>
    </section>
  )
}

const progress = {
  pending: "has not started", running: "is being checked", blocked: "could not be checked", cancelled: "was cancelled",
  measured: "was checked and its result is saved when the suite ends",
}
function Attempt({ h, attempt }: { h: ReleaseHistory; attempt: NonNullable<ReleaseHistory["attempt"]> }) {
  const active = attempt.phase === "running" || attempt.phase === "stopping"
  const what = "A newer " + (attempt.suite ? "suite" : "check")
  return (
    <Notice kind="warn">
      {active ? what + " is still running." : what + " was interrupted and has no result."}{" "}
      {active && attempt.suite && h.subject.id + " " + progress[attempt.target] + ". "}
      {h.latest && "This answer uses the last finished report. "}
      <a class="link" href={runReport(attempt.id)}>{active ? "Follow it" : "Open it"}</a>
    </Notice>
  )
}

function Reports({ h }: { h: ReleaseHistory }) {
  const [all, setAll] = useState(false)
  const phone = h.subject.kind === "android"
  const unit = phone ? "step" : "test"
  const names = (ids: string[]) => {
    const titles = ids.map((id) => h.tests.find((t) => t.id === id)?.title ?? id)
    return titles.slice(0, 3).join(", ") + (titles.length > 3 ? " and " + (titles.length - 3) + " more" : "")
  }
  function changes(r: HistoryReport) {
    return [
      r.changed.length && (r.platform ? "The emulator changed. Start a new comparison on this platform."
        : phone ? "The journey changed. Not compared with older reports." : "Test or setup changed · " + names(r.changed)),
      r.added.length && "Added · " + names(r.added),
      r.omitted.length && "Not included · " + names(r.omitted),
      r.unverified && count(r.unverified, "recorded result") + " no longer verified",
      r.issue,
    ].filter(Boolean)
  }
  return (
    <aside class="work-surface verify-pad history-reports" aria-label="Reports" ref={sidebar}>
      <h2>Change timeline</h2>
      <ol>
        {(all ? h.reports : h.reports.slice(0, 6)).map((r) => (
          <li key={r.id}>
            <div class="row wrap">
              {r.recorded ? <Badge value={r.recorded} /> : r.phase === "running" || r.phase === "stopping"
                ? <Badge value="running" /> : <span class="badge cancelled">{r.phase === "interrupted" ? "Interrupted" : "Unreadable"}</span>}
              <a class="link" href={reportOf(h, r.id)}>{displayDate(r.started)}</a>
            </div>
            {r.title !== h.subject.title && <b>{r.title}</b>}
            {r.suite && <small>Suite of {r.suite.targets} targets{r.suite.recorded && " · " + suiteWords[r.suite.recorded] + " overall"}</small>}
            {r.build && (
              <small title={"APK SHA-256 " + r.build.sha256}>
                {r.build.version} · {r.build.sha256.slice(0, 10)}
                {r.build.same !== undefined && (r.build.same ? " · Same APK" : " · Different APK")}
              </small>
            )}
            {!!r.regressed.length && <p class="history-worse">Regressed · {names(r.regressed)}</p>}
            {!!r.recovered.length && <p class="history-better">Recovered · {names(r.recovered)}</p>}
            {changes(r).map((text) => <small>{text}</small>)}
            {!!r.tests && !r.regressed.length && !r.recovered.length && (
              <small>{r.compared ? "No change in " + count(r.compared, "compared " + unit) : count(r.tests, unit) + " · Nothing earlier to compare"}</small>
            )}
          </li>
        ))}
      </ol>
      {h.reports.length > 6 && (
        <button class="link" aria-expanded={all} onClick={() => setAll(!all)}>
          {all ? "Show fewer reports" : "Show all " + h.reports.length + " reports"}
        </button>
      )}
      {h.older && <small>Older reports are outside this comparison. Find them in Results or with qa verify --list.</small>}
    </aside>
  )
}

function Summary({ h }: { h: ReleaseHistory }) {
  const phone = h.subject.kind === "android"
  const unit = phone ? "step" : "test"
  const latest = latestOf(h)
  const gaps = gapsOf(h)
  const tone = { regressed: "fail", failing: "fail", unreliable: "review", partial: "review", clear: "pass", unknown: "inconclusive" } as const
  const pending = h.unchecked.length + h.edited.length
  return (
    <section class="work-surface verify-pad history-answer" aria-label="Latest comparison">
      {h.attempt && <Attempt h={h} attempt={h.attempt} />}
      {latest ? (
        <>
          <h2><Mark value={tone[h.answer]} decorative /> {headline(h, unit)}</h2>
          <p>
            <a class="link" href={reportOf(h, latest.id)}>{latest.title === h.subject.title ? "Latest report" : latest.title}</a>{" "}
            {displayDate(latest.started)} against each {unit}’s last comparable result.
            {gaps > 0 && " " + count(gaps, "gap") + (gaps === 1 ? " leaves" : " leave") + " the answer incomplete."}
          </p>
          {latest.issue && <p class="verify-issue">{latest.issue}</p>}
          {pending > 0 && (
            <p class="history-pending">
              {count(pending, "saved test")} changed or {pending === 1 ? "was" : "were"} added after the last matching result.{" "}
              {[...h.edited, ...h.unchecked].slice(0, 5).join(", ")}{pending > 5 && " and " + (pending - 5) + " more"}
            </p>
          )}
          <div class="row wrap history-counts" role="group" aria-label="Jump to results">
            {groups.map(([title, states], i) => {
              const total = states.reduce((n, state) => n + h.count[state], 0)
              return !!total && (
                <button class="tiny" key={title} onClick={() => jumpTo("history-" + i)}>
                  <b>{total}</b> {title}
                </button>
              )
            })}
          </div>
          <p class="verify-next">{nextStep(h, unit)}</p>
          {latest.suite && <Suite h={h} suite={latest.suite} />}
        </>
      ) : (
        <h2><Mark value="inconclusive" decorative /> No finished report yet</h2>
      )}
      {h.untested && (
        <Notice kind="warn">
          {h.untested.platform ? "The emulator changed" : h.untested.journey ? "The registered journey changed" : "APK " + h.untested.version + " · " + h.untested.sha256.slice(0, 10) + " is registered"}
          {" "}after the latest report. It has no result here.
        </Notice>
      )}
      {h.configured ? (
        <div class="row wrap history-actions">
          <a class="btn primary" href={previewLink(h.subject)}>Preview {phone ? "journey" : "all checks"}</a>
          {!!h.affected.length && h.affected.length < h.available && (
            <a class="btn" href={previewLink(h.subject, h.affected)}>Preview {count(h.affected.length, "affected test")}</a>
          )}
          <small>
            Nothing runs until you start it.
            {latest?.suite && " This covers " + h.subject.id + " alone. Repeat the suite from its report."}
          </small>
        </div>
      ) : (
        <p class="muted small">This {phone ? "journey" : "environment"} is no longer configured. Its reports remain available.</p>
      )}
    </section>
  )
}

function Detail({ h }: { h: ReleaseHistory }) {
  const others = h.tests.some((t) => t.points.some((p) => !p.comparable && p.outcome !== "gap"))
  const attention = h.tests.some((t) => !["first", "steady", "retired"].includes(t.state))
  return (
    <>
      <Summary h={h} />
      <div class="verify-columns history-columns">
        <section class="work-surface history-tests" aria-label={h.subject.kind === "android" ? "Journey steps" : "Saved tests"}>
          <div class="verify-pad">
            <h2>{h.subject.kind === "android" ? "Journey steps" : "Saved tests"}</h2>
            <p class="history-detail">
              Oldest to newest, left to right.{others && " Dashed results used another test version or setup and are not compared."}
            </p>
          </div>
          {groups.map(([title], i) => <Group key={title} index={i} h={h} open={title !== "Removed" && (title !== "Passing" || !attention)} />)}
          {!h.tests.length && <p class="verify-pad muted">No recorded results to compare.</p>}
        </section>
        <Reports h={h} />
      </div>
      <p class="history-limits">
        {h.subject.kind === "android"
          ? "Builds are identified by APK digest. A changed result does not identify its cause."
          : "Workbench does not know which revision was deployed. A changed result does not identify its cause."}
      </p>
    </>
  )
}

export function DeploymentHistory({ kind, id, select }: { kind?: string; id?: string; select: (path: string) => void }) {
  const [subjects, setSubjects] = useState<HistorySubjects["subjects"]>()
  const [loaded, setLoaded] = useState<{ path: string; history: ReleaseHistory }>()
  const [error, setError] = useState("")
  const [attempt, setAttempt] = useState(0)
  const [notice, setNotice] = useState("")
  const requested = (kind === "environment" || kind === "android") && id ? { kind, id } as const : undefined
  const chosen = requested ?? subjects?.[0]
  const path = chosen && pathOf(chosen)
  const history = loaded && loaded.path === path ? loaded.history : undefined
  useEffect(() => {
    const request = new AbortController()
    api<HistorySubjects>("verify/history", undefined, request.signal)
      .then((data) => setSubjects(data.subjects))
      .catch((e) => { if (!request.signal.aborted) setError(message(e)) })
    return () => request.abort()
  }, [attempt])
  // Evidence is checked on arrival or on request. A background poll could
  // repeatedly reopen every screenshot in the comparison.
  useEffect(() => {
    if (!path) return
    const request = new AbortController()
    setError("")
    api<ReleaseHistory>("verify/history/" + path, undefined, request.signal)
      .then((data) => {
        setLoaded({ path, history: data })
        setNotice(attempt ? "Evidence checked again · " + new Date().toLocaleTimeString() : "")
      })
      .catch((e) => { if (!request.signal.aborted) setError(message(e)) })
    return () => request.abort()
  }, [path, attempt])
  const sameTitle = (s: HistorySubjects["subjects"][number]) =>
    subjects!.some((t) => t.kind === "android" && t.id !== s.id && t.title === s.title)
  const label = (s: HistorySubjects["subjects"][number]) =>
    (s.kind === "android" ? s.title + (sameTitle(s) ? " · " + s.id : "") : s.id) + " · " + (s.recorded ? statuses[s.recorded] : phases[s.phase])
  const missing = requested && subjects && !subjects.some((s) => pathOf(s) === path)
  return (
    <Layout>
      <div class="deployment-history">
        <h1>Deployment history</h1>
        <p class="lede">See what changed between matching checks of a website or Android app.</p>
        {!!subjects?.length && (
          <div class="field-action history-filter">
            <label>
              <span>Deployment</span>
              <select value={path} onChange={(e) => select(e.currentTarget.value)}>
                {missing && <option value={path}>{requested.id} · No reports</option>}
                {(["environment", "android"] as const).map((kind) => {
                  const items = subjects.filter((s) => s.kind === kind)
                  return !!items.length && (
                    <optgroup key={kind} label={kind === "android" ? "Android apps" : "Websites and APIs"}>
                      {items.map((s) => <option key={s.id} value={pathOf(s)}>{label(s)}</option>)}
                    </optgroup>
                  )
                })}
              </select>
            </label>
            <button class="btn" onClick={() => setAttempt(attempt + 1)}><Icon name="refresh" size={15} /> Recheck evidence</button>
          </div>
        )}
        {error && <Notice kind="error">{error}</Notice>}
        <p role="status" class="history-status">{!subjects && !error ? "Reading reports…" : path && !history && !error ? "Reading evidence…" : notice}</p>
        {subjects && (!subjects.length || (missing && history)) ? (
          <div class="work-surface empty">
            <h2>No deployment reports yet</h2>
            <p>Run the same checks after two deployments to see what changed. Removed reports are not included.</p>
            <a class="btn primary" href={requested && history?.configured ? previewLink(requested) : "#runs/deployment"}>
              Choose an app
            </a>
          </div>
        ) : (
          history && <Detail key={path} h={history} />
        )}
      </div>
    </Layout>
  )
}
