import { stageProblem } from "../src/android/staging-spec.ts"
import { useEffect, useRef, useState } from "preact/hooks"
import { ChangedFiles, ChangedTests } from "./changes.tsx"
import { FaultResults } from "./verify-challenge.tsx"
import { investigationLabel } from "../src/verify/investigation-notes.ts"
import { bootNote, isDeployment, releaseNotes, siteNotes, visibleScope } from "../src/verify/site-notes.ts"
import type { Verdict } from "../src/model.ts"
import type { Followup } from "../src/work/followup.ts"
import { historyLink } from "./deployment-history.tsx"
import { LaterWork } from "./work-followup.tsx"
import type { Preview } from "../src/verify/plan.ts"
import type { Listing } from "../src/verify/records.ts"
import type { Progress, Target, Verification } from "../src/verify/run.ts"
import { windowNotes } from "../src/verify/release-window-notes.ts"
import { api, Badge, displayDate, duration, Icon, jumpTo, message, Modal, Notice, statuses, type Refresh } from "./ui.tsx"
import { WindowPlan, WindowResult } from "./release-window.tsx"
import { releaseLink } from "./release-fields.tsx"
import { planLink } from "./stability-links.ts"
import { PhoneCompareLinks } from "./phone-diff.tsx"
import { PhoneViewer, ProofStep, screened, ScreenLink, stepName } from "./phone-proof.tsx"
import { home, link, runReport, count, status, errorBox, Layout, Inspect, runnable } from "./verify-shared.tsx"
import { sidebar } from "./sidebar.ts"
import { ApprovalHint, screensOff, StagingApproval, StagingOutcome, useStagingApproval } from "./staging.tsx"

const projectLink = (id: string) => "#projects/" + id
const phase = {
  pending: "Waiting",
  running: "Running",
  measured: "Measured",
  blocked: "Blocked",
  cancelled: "Cancelled",
}
function Live({ progress: p }: { progress: Listing }) {
  const done = p.targets.filter((t) => !["running", "pending"].includes(t.phase)).length
  return (
    <section class="work-surface verify-main">
      <div class="verify-pad">
        <div class="row wrap spread">
          <h2>
            {p.error
              ? "Interrupted"
              : p.phase === "stopping"
                ? "Stopping verification"
                : done === p.targets.length && !p.releaseWindow
                  ? "Checking evidence"
                  : "Verification in progress"}
          </h2>
          <span class="muted small">
            {done} of {p.targets.length} finished
          </span>
        </div>
        {!p.error && <progress aria-label="Completed targets" max={p.targets.length} value={done} />}
        {p.error ? (
          <Notice kind="error">{p.error}</Notice>
        ) : (
          <p class="muted">You can close this page. The work continues locally.</p>
        )}
        {p.releaseWindow && !p.error && <p role="status">{p.releaseWindow}</p>}
      </div>
      {p.targets.map((t) => (
        <div class="verify-inspect" key={t.kind + "/" + t.id}>
          <div class="row spread wrap">
            <b>{t.title}{t.kind === "android" && t.title !== t.id && <small class="muted"> · {t.id}</small>}</b>
            {t.phase === "running" && !p.error ? (
              <Badge value="running" />
            ) : (
              <span class="muted">{p.error && t.phase === "running" ? "Interrupted" : phase[t.phase]}</span>
            )}
          </div>
          {t.issue && <p class="verify-issue">{t.issue}</p>}
          {t.phone && !p.error && <p role="status">{t.phone}</p>}
          {/* The listing does not say how this journey was connected. */}
          {p.error && t.kind === "android" && t.phase === "running" && (
            <p class="muted small">If this journey uses staging, check for unfinished cleanup with <b>qa android cleanup --list</b> on the computer running Workbench.</p>
          )}
          {t.rollout && !p.error && <p role="status">{t.rollout}</p>}
          {t.browser && !p.error && (
            <p>
              Test {t.browser.position} of {t.browser.total} ·{" "}
              <a class="link" href={"#runs/" + t.browser.run}>{t.browser.test}</a>
            </p>
          )}
          {t.challenging && (
            <p>
              Deliberate fault {t.challenging.trial} of {t.challenging.total} · {t.challenging.id}{" "}
              {t.challenging.work && (
                <a class="link small" href={projectLink(t.challenging.work)}>
                  Open trial
                </a>
              )}
            </p>
          )}
          {t.investigating && (
            <p>
              Finding the change for {t.investigating.check} · {t.investigating.step} of up to{" "}
              {t.investigating.maximum} commits{" "}
              <a class="link small" href={projectLink(t.investigating.work)}>
                Open check
              </a>
            </p>
          )}
          {t.work && (
            <a class="link small" href={projectLink(t.work)}>
              Open project work <Icon name="right" size={14} />
            </a>
          )}
          {t.kind === "collection" && (
            <a href={"#collections/" + t.id} class="link small">
              Open collection <Icon name="right" size={14} />
            </a>
          )}
        </div>
      ))}
    </section>
  )
}

const cardId = (s: Target) => "target-" + s.kind + "-" + s.id
const urgency = (value: string) => value === "fail" ? 0 : value === "review" ? 1 : value === "pass" ? 3 : 2
const urgent = (rows: Target["rows"]) => [...rows].sort((a, b) => urgency(a.status) - urgency(b.status))
const kindLabel = (s: Target) => (s.kind === "android" ? "Android" : "Website or API")
const testsLink = (s: Target) => (s.kind === "android" ? "#runs/android/" : "#runs/deployment/") + s.id
const scope = (s: Target) =>
  s.tests
    ? [s.tests.passed + " passed", s.tests.failed + " failed", s.tests.skipped + " skipped"].join(" · ")
    : s.rows.length
      ? s.rows.filter((r) => r.status === "pass").length + " of " + count(s.rows.length, s.android ? "step" : "saved test") + " passed"
      : "No recorded tests"
// The first problem with evidence to open. A target that never ran has none,
// so its tests are the place to resolve the blocker. Lost evidence offers
// neither, since only a repeat can replace it.
function firstStep(s: Target): { row?: Target["rows"][number] } | undefined {
  if (!isDeployment(s) || s.verdict === "pass") return
  // Hidden screens leave the outcome of the step itself as the evidence.
  if (s.proof && screensOff(s)) {
    const row = s.verdict === "cancelled" ? undefined : urgent(s.rows).find((r) => r.status !== "pass")
    return row && { row }
  }
  const row = s.proof && urgent(s.rows).find((r) => r.status !== "pass" && (r.run || r.screen))
  if (row) return { row }
  if (s.verdict !== "cancelled" && !s.rows.some((r) => r.run || r.screen)) return {}
}
// Rechecking turns an unsupported pass into a gap but keeps other outcomes.
// Say so, or a failure would look as if its evidence was still there.
function Recorded({ item: s, row: r }: { item: Target; row: Target["rows"][number] }) {
  if (r.recorded) return <small>Recorded outcome · {r.recorded}</small>
  if (!isDeployment(s) || s.proof || !(r.run || r.screen)) return null
  return <small>As recorded. Its evidence could not be verified.</small>
}
// A flagged observation or another issue says more than this general reminder.
const reminder = "Review the outstanding evidence before accepting this result."

// Give a suite one short list of verdicts, so a blocked site cannot sit
// unnoticed below a long passing one. The cards below hold the evidence.
function Contents({ items }: { items: Target[] }) {
  return (
    <nav class="work-surface suite-contents" aria-label="Targets in this suite">
      <h2>In this suite</h2>
      <ul>
        {items.map((s) => (
          <li key={cardId(s)}>
            <Badge value={s.verdict} />
            <div>
              <button class="link" onClick={() => jumpTo(cardId(s))}>{s.id}</button>
              <small>{kindLabel(s)} · {scope(s)}</small>
            </div>
          </li>
        ))}
      </ul>
    </nav>
  )
}

function PhoneSteps({ report, item: s, lead, open }: {
  report: string; item: Target; lead?: Target["rows"][number]; open: (step: string) => void
}) {
  const shown = screened(s)
  return (
    <>
      {!!shown.length && (
        <ol class="phone-proof">
          {shown.map((r) => (
            <ProofStep key={r.id} report={report} item={s} row={r} open={open}>
              <Recorded item={s} row={r} />
              {/* The viewer says what a passed step observed. */}
              {r.reason && r.status !== "pass" && r !== lead && <small>{r.reason}</small>}
            </ProofStep>
          ))}
        </ol>
      )}
      {s.rows.filter((r) => !shown.includes(r)).map((r) => (
        <div class="verify-row" key={r.id}>
          {status(r.status)}
          <div>
            <b>{stepName(r)}</b>
            <Recorded item={s} row={r} />
            {r.reason && r !== lead && <small>{r.reason}</small>}
          </div>
        </div>
      ))}
    </>
  )
}

function TargetCard({
  report,
  item: s,
  previous,
  later,
  compare,
  lead,
  single,
  another,
}: {
  report: string
  item: Target
  previous?: Verification["previous"]
  later?: Followup
  compare: { name?: string; available: boolean; repeats: Detail["phoneRepeats"] }
  // Only one card in the report offers the primary next step.
  lead: boolean
  // The page heading already names a report with one target.
  single: boolean
  // Where to test another release with the same tests.
  another?: string
}) {
  const [step, setStep] = useState<string>()
  const prior = previous?.targets.find((t) => t.kind === s.kind && t.id === s.id)
  const deployment = isDeployment(s)
  const rows = deployment ? urgent(s.rows) : [...s.rows].sort((a, b) => Number(a.status === "pass") - Number(b.status === "pass"))
  const first = firstStep(s)
  const action = "btn" + (lead ? " primary" : "")
  const stage = s.android?.staging
  const unclean = stage?.cleanup === "unconfirmed"
  // The staging panel explains a refused request or an unconfirmed cleanup.
  const obstacle = stage && stageProblem(stage)
  const issues = s.issues.filter((text) => text !== obstacle && !(unclean && text.includes(stage.run)))
    .filter((text) => text !== reminder || (s.issues.length === 1 && !rows.some((r) => r.site?.attention.length)))
  // Repeat exactly what this report covered, including its release check.
  const release = s.release?.plan
  const mismatch = !!another && s.release?.before.status === "mismatch"
  const stability = s.kind === "environment" && !!s.rows.length && planLink({
    environment: s.id, tests: s.rows.map((r) => r.id),
    release: release && { source: release.source, path: release.path, expected: release.expected },
  })
  const repeats = stability && (s.verdict === "fail" || s.verdict === "review") && (
    <><a class="link" href={stability}>Measure stability</a> to see whether this result repeats.</>
  )
  const facts = [
    !s.title.startsWith(s.id) && s.id, s.commit?.slice(0, 10), !single && scope(s),
    s.proof && screensOff(s) ? "Result verified · screenshots off" : s.proof && count(s.proof.verified, s.kind === "project" ? "file" : s.kind === "android" ? "screenshot" : "run") + " verified",
  ].filter(Boolean).join(" · ")
  return (
    <article class="work-surface verify-result" id={cardId(s)} tabIndex={-1} aria-label={s.title}>
      <div class="row spread verify-heading">
        <h2>{single ? kindLabel(s) : s.title}</h2>
        {!single && <Badge value={s.verdict} />}
      </div>
      {facts && <p class="muted small">{facts}</p>}
      {s.android && (
        <p class="verify-build">
          <b>{s.android.package} · {s.android.version}</b> <span>{s.android.device}</span>
          {prior?.apk && <span>{prior.apk === s.android.sha256 ? "Same APK as before" : "New APK since the earlier result"}</span>}
        </p>
      )}
      {s.android?.bootRetry && <p class="muted small">{bootNote(s)}</p>}
      {s.android && first?.row && (
        <div class="verify-lead">
          {status(first.row.status)}
          <div>
            <h3>{stepName(first.row)}</h3>
            {first.row.reason && <p>{first.row.reason}</p>}
            {first.row.screen ? (
              <ScreenLink class={action} report={report} item={s} row={first.row} open={setStep}>
                <Icon name="image" /> Open screenshot
              </ScreenLink>
            ) : <p class="muted">Screenshots are off for this journey.</p>}
          </div>
        </div>
      )}
      {stage && <StagingOutcome stage={stage} />}
      {s.android && (
        <PhoneCompareLinks id={report} journey={s.id} name={compare.name}
          previous={compare.available && (single || !!prior?.apk)} later={compare.repeats} />
      )}
      {s.release && (
        <div class="phone-build">
          {releaseNotes(s.release).map((text, i) => i ? <small>{text}</small> : <b>{text}</b>)}
          {prior?.release && prior.release !== s.release.plan.expected && <small>Earlier release · {prior.release}</small>}
        </div>
      )}
      {prior && (!single || prior.commit) && (
        <p class="row wrap verify-earlier">
          Earlier result {status(prior.verdict)}
          {prior.commit && (
            <span>{prior.commit === s.commit ? "Same commit" : prior.commit.slice(0, 10)}</span>
          )}
        </p>
      )}
      {s.patch ? (
        <p class="verify-issue">
          Private {s.patchOrigin === "tracked" ? "tracked edits" : "patch"} · {s.patch.slice(0, 10)}. The base
          commit is unchanged.
        </p>
      ) : (
        s.trackedChanges && (
          <p class="verify-issue">Only committed files were checked. Tracked edits were excluded.</p>
        )
      )}
      {s.checkout && s.checkout !== s.commit && (
        <p class="muted small">The local checkout was at {s.checkout.slice(0, 10)}.</p>
      )}
      {s.reference && !s.patch && <p class="muted small">Compared with {s.reference.slice(0, 10)}</p>}
      <ChangedFiles changes={s.changes} />
      {s.investigation && s.reference && s.commit && (
        <div class="verify-criteria">
          <h3>Regression search</h3>
          <p>{investigationLabel(s.investigation, s.reference, s.commit)}</p>
          {"probes" in s.investigation &&
            s.investigation.probes.map((p) => (
              <div class="verify-row" key={p.id}>
                {status(p.outcome)}
                <a class="link" href={projectLink(p.id)}>
                  {p.commit.slice(0, 12)} · Two attempts
                </a>
              </div>
            ))}
        </div>
      )}
      {s.challenge && <FaultResults result={s.challenge} />}
      {issues.map((issue) => (
        <p class="verify-issue">{issue}</p>
      ))}
      {later ? <LaterWork item={later} /> : s.next && !first?.row && !unclean && (
        <p class="verify-next">
          {s.next} {repeats}
        </p>
      )}
      {!!s.criteria?.length && (
        <div class="verify-criteria">
          <h3>Acceptance criteria</h3>
          {s.criteria.map((c) => (
            <div class="verify-row">
              {status(c.outcome)}
              <div>
                <b>{c.text}</b>
                <small>{c.checks.join(", ") || "No check assigned"}</small>
              </div>
            </div>
          ))}
        </div>
      )}
      {!!rows.length && (
        <details open={s.verdict !== "pass" || s.kind === "environment" || s.kind === "android"}>
          <summary>{count(rows.length, s.kind === "android" ? "step" : s.kind === "project" ? "check" : "saved test")}</summary>
          {s.android ? <PhoneSteps report={report} item={s} lead={first?.row} open={setStep} /> : rows.map((r) => (
            <div class="verify-row" key={r.id}>
              {status(r.status)}
              <div>
                <b>{r.title}</b>
                <Recorded item={s} row={r} />
                {r.simulated && <small>Simulated environment</small>}
                {r.reason && <small>{r.reason}</small>}
                {r.site && (
                  <>
                    {siteNotes(r.site).map((text) => <small>{text}</small>)}
                    {r.site.attention.map((text) => <p class="verify-issue">{text}</p>)}
                  </>
                )}
                {(r.confirmation || r.comparison) && (
                  <small>
                    {[
                      r.confirmation === "reproduced" ? "Reproduced in a second clean copy" : r.confirmation,
                      r.comparison,
                    ]
                      .filter(Boolean)
                      .join(" · ")}
                  </small>
                )}
                {r.movement ? (
                  <ChangedTests changes={r.movement} />
                ) : (
                  r.failures?.map((text) => <div class="verify-failure">Failed test · {text}</div>)
                )}
                {r.run && r === first?.row ? (
                  <div class="verify-first">
                    <a class={action} href={"#runs/" + r.run}>
                      {r.status === "fail" ? "Inspect failed run" : r.status === "review" ? "Review this run" : "Open run"}
                    </a>
                    {repeats && <small>{repeats}</small>}
                  </div>
                ) : r.run && (
                  <a class="link small" href={"#runs/" + r.run}>
                    {s.kind === "environment" ? "Open run" : "Open browser run"}
                  </a>
                )}
              </div>
            </div>
          ))}
        </details>
      )}
      {!!s.omitted?.length && <p class="muted small">Outside this run · {s.omitted.join(", ")}</p>}
      {s.android && (
        <details class="verify-build-details">
          <summary>Build details</summary>
          {s.android.guest && (
            <p>Guest GET · {s.android.guest.environment} / {s.android.guest.source} · {s.android.guest.host}
              {" · "}{s.android.guest.delivered}/{s.android.guest.requests} delivered · {s.android.guest.bytes} bytes</p>
          )}
          <p>APK SHA-256 · {s.android.sha256}</p>
          {prior?.apk && prior.apk !== s.android.sha256 && <p>Previous APK · {prior.apk}</p>}
        </details>
      )}
      {(s.view || deployment) && (
        <div class="row wrap verify-open">
          {another && <a class={mismatch && first ? action : "link"} href={another}>Test a different release</a>}
          {deployment ? (
            <a class={first && !first.row && !mismatch ? action : "link"} href={testsLink(s)}>
              Open app tests <Icon name="right" size={14} />
            </a>
          ) : (
            <a class="link" href={s.view}>
              {s.kind === "project" ? "Inspect project work" : "Inspect collection"} <Icon name="right" size={14} />
            </a>
          )}
          {deployment && <a class="link" href={historyLink(s.kind, s.id)}>Deployment history</a>}
          {stability && !repeats && <a class="link" href={stability}>Measure stability</a>}
        </div>
      )}
      {step && (
        <PhoneViewer report={report} item={s} step={step} name={single ? undefined : s.id}
          show={setStep} close={() => setStep(undefined)} />
      )}
    </article>
  )
}

// The same tests and release endpoint, with the release ID left open. A suite
// keeps its release IDs together, so only a lone site offers this.
function otherRelease(v: Verification, wait?: number) {
  const [s] = v.items
  if (v.items.length > 1 || v.releaseWindow || !s?.release || !s.rows.length) return
  return releaseLink(s.id, s.rows.map((r) => r.id), s.release.plan, wait)
}
// A repeat keeps its release check. Say so before it runs against a newer
// build, and when a changed selection means that it cannot run at all.
function SameRelease({ report: v, plan }: { report: Verification; plan: Preview }) {
  const [s] = plan.subjects
  const other = otherRelease(v, s && "waitSeconds" in s ? s.waitSeconds : undefined)
  if (other) return (
    <p class="verify-next">
      <b>Run again only tests {v.items[0]!.release!.plan.expected}.</b> If the site now runs another release, no test starts.{" "}
      <a class="link" href={other}>Test a different release</a> keeps these tests and asks for the new ID.
    </p>
  )
  if (!v.releaseWindow && !v.items.some((s) => s.release)) return null
  return (
    <p class="verify-next">
      <b>Run again keeps every release ID.</b> To test other releases, enter their IDs in
      a <a class="link" href="#runs/suite">new release suite</a>.
    </p>
  )
}

type Detail = {
  progress: Listing
  result?: Verification
  previousAvailable?: boolean
  phoneRepeats?: { id: string; started: string }[]
  followups?: Followup[]
}
export function Report({ id, target, refresh }: { id: string; target?: string; refresh: Refresh }) {
  const fromRuns = location.hash.startsWith("#runs/")
  const reportLink = fromRuns ? runReport : link
  const [detail, setDetail] = useState<Detail>()
  const [error, setError] = useState("")
  const [notice, setNotice] = useState("")
  const [busy, setBusy] = useState("")
  const [confirm, setConfirm] = useState(false)
  const [repeat, setRepeat] = useState<Preview & { addControls?: true }>()
  const approval = useStagingApproval(repeat)
  const [repeatError, setRepeatError] = useState("")
  const generation = useRef(0)
  async function load(manual = false) {
    const n = ++generation.current
    try {
      const latest = await api<Detail>("verify/" + id)
      if (n === generation.current) {
        setDetail(latest)
        setError("")
        if (manual) setNotice("Evidence checked again · " + new Date().toLocaleTimeString())
      }
    } catch (e) {
      if (n === generation.current) setError(message(e))
    }
  }
  useEffect(() => {
    let timer: ReturnType<typeof setInterval> | undefined
    const focus = () => void load()
    if (!detail) void load()
    if (!detail?.progress.ended)
      timer = setInterval(() => {
        if (!document.hidden) void load()
      }, 1250)
    addEventListener("focus", focus)
    return () => {
      clearInterval(timer)
      removeEventListener("focus", focus)
      generation.current++
    }
  }, [!!detail?.progress.ended])
  // The header reads the catalog. Update it once when a stop is requested
  // and again when the report ends, even if other jobs are still active.
  const phase = detail?.progress.phase
  useEffect(() => {
    if (phase && phase !== "running") void refresh()
  }, [phase, refresh])
  // A replay started by Save and verify leads back to the agent run it came from.
  type Original = { id: string; verdict: Verdict }
  const [origin, setOrigin] = useState<{ report: string; run: Original | null }>()
  const original = origin?.report === id ? origin.run : null
  const replay = !!detail?.progress.title.startsWith("Saved test · ")
  useEffect(() => {
    if (!replay) return
    const request = new AbortController()
    api<Original | null>("original-run/" + id, undefined, request.signal).then((run) => {
      if (!request.signal.aborted) setOrigin({ report: id, run })
    }).catch(() => {
      // The report is still readable without its origin.
    })
    return () => request.abort()
  }, [id, replay])
  // Links from the history of one deployment open a suite at that target.
  useEffect(() => {
    if (target && detail) jumpTo("target-" + target)
  }, [target, !!detail])
  async function repeatRequest(stamp?: string, addControls = repeat?.addControls) {
    if (busy || (stamp && !approval.ready)) return
    const grant = approval.take()
    setBusy("repeat")
    setRepeatError("")
    setError("")
    try {
      const request = { repeat: id, addControls }
      if (stamp) {
        const job = await api<Progress>("verify/start", { ...request, expect: stamp, ...grant })
        location.hash = reportLink(job.id)
      } else setRepeat({ ...(await api<Preview>("verify/repeat", request)), addControls })
    } catch (e) {
      if (repeat) setRepeatError(message(e))
      else setError(message(e))
    } finally {
      setBusy("")
    }
  }
  // Results links straight to the preview. Drop that part of the address, so a
  // reload or a step back opens the report itself.
  useEffect(() => {
    if (target !== "repeat" || !detail) return
    window.history.replaceState(null, "", reportLink(id))
    if (detail.progress.repeatable) void repeatRequest()
  }, [target, !!detail])
  async function action(op: "stop" | "remove") {
    if (busy) return
    setBusy(op)
    setError("")
    try {
      await api("verify/" + op, { id })
      if (op === "remove") location.hash = fromRuns ? "#runs" : home
      else await load()
    } catch (e) {
      setError(message(e))
    } finally {
      setBusy("")
      setConfirm(false)
    }
  }
  async function download(asset: string) {
    setBusy(asset)
    setError("")
    try {
      const response = await fetch("/api/verify/" + id + "/" + asset)
      if (!response.ok) throw new Error((await response.json()).error || "Could not export this result.")
      const url = URL.createObjectURL(await response.blob())
      const a = document.createElement("a")
      a.href = url
      a.download = "qa-verify-" + id + "-" + asset
      a.click()
      setTimeout(() => URL.revokeObjectURL(url), 60000)
    } catch (e) {
      setError(message(e))
    } finally {
      setBusy("")
    }
  }
  if (!detail)
    return <Layout detail>{error ? errorBox(error) : <p role="status">Reading evidence…</p>}</Layout>
  const { progress: p, result: v } = detail
  const emptyChallenge =
    p.repeatable &&
    v?.items.some(
      (s) =>
        s.challenge?.faults.length === 0 &&
        s.proof &&
        !detail.followups?.some((f) => f.original === s.work && f.work !== s.work),
    )
  const phones = v?.items.filter((s) => s.kind === "android").length ?? 0
  const sorted = [...(v?.items ?? [])].sort((a, b) => urgency(a.verdict) - urgency(b.verdict))
  const lead = sorted.find(firstStep)
  // Repeating is the main step unless evidence is waiting or cleanup is owed.
  const next = lead && firstStep(lead)!
  const unclean = !!v?.items.some((s) => s.android?.staging?.cleanup === "unconfirmed")
  const repeatFirst = !unclean && (!next || (!!next.row && !next.row.run && !next.row.screen))
  const changing = !!v?.items.some((s) => s.android?.staging?.requiresCommit)
  const single = v?.items.length === 1 && isDeployment(v.items[0]) && v.items[0]!.title === p.title
  // A confirmed release window needs no action, so it follows the problems.
  const settled = !!v && v.verdict !== "pass" && !!windowNotes(v)?.verified
  const remove = (
    <button type="button" class={v ? "link verify-remove" : "btn"} onClick={() => setConfirm(true)}>
      <Icon name="trash" size={15} /> Remove report
    </button>
  )
  return (
    <Layout detail>
      <div class="verify-head">
        <div>
          <h1>{p.title}</h1>
          <p class="lede row wrap">
            {v && (
              <>
                <Badge value={v.verdict} />
                <strong>
                  {visibleScope(v.items) ?? v.summary.passed + " of " + count(v.summary.targets, "target") + " passed"}
                </strong>
              </>
            )}
            <span>
              {displayDate(p.started)}
              {p.ended && " · " + duration(Date.parse(p.ended) - Date.parse(p.started))}
            </span>
          </p>
        </div>
        {p.ended ? (
          <div class="row wrap">
            {p.repeatable && (
              <button class={"btn" + (repeatFirst ? " primary" : "")} aria-haspopup="dialog" disabled={!!busy} onClick={() => repeatRequest()}>
                <Icon name="play" />
                Run again
              </button>
            )}
            {v && (
              <button class="btn" onClick={() => load(true)}>
                <Icon name="refresh" />
                Recheck evidence
              </button>
            )}
            {!v && remove}
          </div>
        ) : (
          <button class="btn" disabled={!!busy || p.phase === "stopping"} onClick={() => action("stop")}>
            <Icon name="stop" />
            Stop verification
          </button>
        )}
      </div>
      {errorBox(error)}
      {emptyChallenge && (
        <div class="row wrap verify-earlier">
          <span>After registering a control for an untested check, review it with the original request.</span>
          <button class="btn" disabled={!!busy} onClick={() => repeatRequest(undefined, true)}>
            Review new controls
          </button>
        </div>
      )}
      {original && (
        <div class="row wrap verify-earlier">
          <a class="link" href={"#runs/" + original.id}>Original agent run</a>
          {status(original.verdict)} <span>This replay does not change that result</span>
        </div>
      )}
      {v?.previous && (
        <div class="row wrap verify-earlier">
          {detail.previousAvailable ? (
            <a class="link" href={reportLink(v.previous.id)}>
              Previous report
            </a>
          ) : (
            <span>Previous report removed</span>
          )}
          {status(v.previous.verdict)} <span>As recorded at the time</span>
        </div>
      )}
      {notice && (
        <p role="status" class="verify-update">
          {notice}
        </p>
      )}
      {v && p.recorded && p.recorded !== v.verdict && (
        <Notice kind="warn">
          Originally recorded as {statuses[p.recorded].toLowerCase()}. The evidence available now gives{" "}
          {statuses[v.verdict].toLowerCase()}.
        </Notice>
      )}
      {!v ? (
        <Live progress={p} />
      ) : (
        <div class="verify-columns">
          <div class="verify-results">
            {v.items.length > 1 && isDeployment(v.items[0]) && <Contents items={sorted} />}
            {!settled && <WindowResult report={v} />}
            {sorted.map((s) => (
              <TargetCard
                report={p.id}
                item={s}
                previous={v.previous}
                later={detail.followups?.find((f) => f.original === s.work)}
                compare={{
                  name: phones > 1 ? s.id : v.items.length > 1 ? "Android" : undefined,
                  available: !!detail.previousAvailable, repeats: detail.phoneRepeats,
                }}
                lead={s === lead}
                single={single}
                another={otherRelease(v)}
                key={s.kind + "/" + s.id}
              />
            ))}
            {settled && <WindowResult report={v} />}
          </div>
          <aside class="work-surface verify-download" ref={sidebar}>
            <h2>Offline report</h2>
            <p>
              Extract the ZIP and open <b>index.html</b> to read the report and its supporting records.
            </p>
            <button class="btn" disabled={!!busy} onClick={() => download("summary.zip")}>
              <Icon name="export" />
              {busy === "summary.zip" ? "Preparing…" : "Download summary"}
            </button>
            <button class="btn" disabled={!!busy} onClick={() => download("evidence.zip")}>
              <Icon name="image" />
              {busy === "evidence.zip" ? "Preparing…" : "Include evidence"}
            </button>
            <div class="row wrap verify-formats">
              <a class="link small" href={"/api/verify/" + id + "/result.json"} download>
                Result JSON <Icon name="export" size={14} />
              </a>
              <a class="link small" href={"/api/verify/" + id + "/brief.md"} download>
                Markdown handoff <Icon name="export" size={14} />
              </a>
              <a class="link small" href={"/api/verify/" + id + "/junit.xml"} download>
                JUnit XML for CI <Icon name="export" size={14} />
              </a>
            </div>
            <p class="muted small">
              Evidence may include screenshots and data files. Check names and private details before sharing.
            </p>
            <details>
              <summary>Use from a terminal</summary>
              <code>qa verify --result {id}</code>
              <code>qa verify --result {id} --brief</code>
              <code>qa verify --result {id} --junit NEW.xml</code>
              {p.repeatable && <code>qa verify --repeat {id}{changing && " --plan"}</code>}
              {p.repeatable && changing && <code>qa verify --repeat {id} --expect STAMP --allow-commit</code>}
              {emptyChallenge && <code>qa verify --repeat {id} --add-controls --plan</code>}
              <code>qa verify --audit FILE.zip</code>
            </details>
            {remove}
          </aside>
        </div>
      )}
      {repeat && (
        <Modal
          title={repeat.addControls ? "Repeat with new controls" : "Review selection"}
          onClose={() => setRepeat(undefined)}
        >
          <div class="verification verify-repeat">
            <p>
              Run a fresh check of the original selection.
              {repeat.subjects.some((s) => s.kind === "project") && " Branches follow their current commits. Linked requests keep the latest check assignments."}
            </p>
            {unclean && <Notice kind="warn">Cleanup after this report is unconfirmed. Recover it first, or the earlier test data may affect the new run.</Notice>}
            {v && <SameRelease report={v} plan={repeat} />}
            {repeat.addControls && (
              <p>
                New controls apply only to challenges that previously had none. The other fault selections
                stay fixed.
              </p>
            )}
            {repeat.excludedTrials?.map((t) => (
              <p key={t.work}>
                {t.project} · This repeat excludes the{" "}
                <a class="link" href={projectLink(t.work)}>
                  private patch tested on {t.commit.slice(0, 10)}
                </a>
                .
              </p>
            ))}
            <WindowPlan plan={repeat} />
            {repeat.subjects.map((s) => (
              <Inspect s={s} window={!!repeat.releaseWindow} key={s.kind + "/" + s.id} />
            ))}
            {runnable(repeat) && <StagingApproval plan={repeat} approval={approval} disabled={!!busy} />}
            <div class="verify-actions">
              {errorBox(repeatError)}
              {runnable(repeat) && <ApprovalHint approval={approval} />}
              <div class="row wrap spread">
                <button class="link" disabled={!!busy} onClick={() => setRepeat(undefined)}>
                  Cancel
                </button>
                {repeatError && (
                  <button class="btn" disabled={!!busy} onClick={() => repeatRequest()}>
                    Refresh preview
                  </button>
                )}
                <button
                  class="btn primary"
                  disabled={!!busy || !runnable(repeat) || !approval.ready}
                  onClick={() => repeatRequest(repeat.stamp)}
                >
                  <Icon name="play" /> Start run
                </button>
              </div>
            </div>
          </div>
        </Modal>
      )}
      {confirm && (
        <Modal title="Remove this report?" onClose={() => setConfirm(false)}>
          <p>
            {p.targets.some((t) => t.kind === "android") && "The Android " + (v?.items.every((s) => !s.android || screensOff(s)) ? "step evidence" : "screenshots") + " in this report will be deleted. "}
            Project work, browser runs and their evidence will remain in the workspace.
          </p>
          <div class="row wrap verify-confirm">
            <button class="btn" onClick={() => setConfirm(false)}>
              Keep report
            </button>
            <button class="btn" disabled={!!busy} onClick={() => action("remove")}>
              Remove report
            </button>
          </div>
        </Modal>
      )}
    </Layout>
  )
}
