import { useEffect, useRef, useState } from "preact/hooks"
import { statuses } from "../src/history-view.ts"
import type { Board, ProjectStatus } from "../src/work/insights.ts"
import type { Summary } from "../src/work/types.ts"
import type { sweep } from "../src/work/sweep.ts"
import { api, displayDate, duration, Icon, jumpTo, Mark, message, Notice, type Refresh } from "./ui.tsx"
import { ProjectForm } from "./work-form.tsx"
import { Updates } from "./updates.tsx"
import { State, WorkReport } from "./work-report.tsx"
import { Reliability, ReliabilityLink } from "./calibration.tsx"
import { Verifications, verifyDefaults } from "./verify.tsx"
import { link as reportLink } from "./verify-shared.tsx"

const workLink = (id: string) => "#projects/" + id

function Timeline({ data }: { data: Board }) {
  const [project, setProject] = useState("")
  const [filter, setFilter] = useState(false)
  const [limit, setLimit] = useState(8)
  const entries = data.history.filter(
    (w) =>
      (!project || w.project === project) &&
      (!filter || ["fail", "review", "inconclusive"].includes(w.verdict)),
  )
  const projects = new Map(data.history.map((s) => [s.project, s.name || s.project]))
  if (!data.history.length) return null
  return (
    <section class="project-history">
      <div class="row spread wrap">
        <h2>Recent work</h2>
        <div class="row wrap">
          <label class="checkbox">
            <input type="checkbox" checked={filter} onChange={(e) => setFilter(e.currentTarget.checked)} />
            Needs attention
          </label>
          <select
            aria-label="Filter project work"
            value={project}
            onChange={(e) => setProject(e.currentTarget.value)}
          >
            <option value="">All projects</option>
            {[...projects].map(([id, name]) => (
              <option key={id} value={id}>
                {name}
              </option>
            ))}
          </select>
        </div>
      </div>
      <div class="work-surface">
        {entries.slice(0, limit).map((w) => (
          <a class="work-entry" href={workLink(w.id)} key={w.id}>
            <State value={w.verdict} />
            <span class="work-titles">
              <strong>{w.title}</strong>
              <small>
                {w.title !== w.name && (w.name || w.project) + " · "}
                {w.commit.slice(0, 9)}
                {w.patch && " + patch " + w.patch.sha256.slice(0, 8)}
                {w.previous && " · Repeat"}
              </small>
            </span>
            <span class="work-titles work-progress">
              <span>
                {w.current
                  ? w.current.kind + " · " + w.current.check
                  : w.ended
                    ? w.passed + "/" + w.total + " checks passed"
                    : "Waiting for a worker"}
              </span>
              {w.error && <small>{w.error}</small>}
            </span>
            <span class="work-titles work-time">
              <time dateTime={w.submitted}>{displayDate(w.submitted)}</time>
              {w.started && w.ended && <small>{duration(Date.parse(w.ended) - Date.parse(w.started))}</small>}
            </span>
            <Icon name="right" />
          </a>
        ))}
        {!entries.length && <p class="work-empty">No matching work.</p>}
        {limit < entries.length && (
          <button class="work-more link" onClick={() => setLimit(limit + 15)}>
            Show more
          </button>
        )}
      </div>
    </section>
  )
}

const labels = {
  inconsistent: "Mixed results",
  reproduced: "Reproduced",
  failure: "Failed",
  blocked: "Missing evidence",
  review: "Review",
  recovered: "Now passing",
  stale: "Recheck",
  changed: "Coverage changed",
}
type Sweep = Awaited<ReturnType<typeof sweep>>
function Requests({ data, refresh }: { data: Board; refresh?: (message: string) => void }) {
  const [more, setMore] = useState(false)
  const [preview, setPreview] = useState<Sweep>()
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState("")
  const tickets = data.requests
  if (!tickets.length) return null
  const changed = tickets.some((t) => {
    const p = data.projects.find((p) => p.id === t.project)
    return p?.current && !p.active.length && p.current.commit !== t.commit
  })
  async function recheck(expect?: string) {
    setError("")
    setLoading(true)
    try {
      const result = await api<Sweep>("work/sweep", { mode: "requests", plan: !expect, expect })
      if (!expect) setPreview(result)
      else {
        setPreview(undefined)
        refresh?.(
          "Queued " +
            result.items.length +
            (result.items.length === 1 ? " request. " : " requests. ") +
            (result.blocked.length ? result.blocked.length + " still need attention." : ""),
        )
      }
    } catch (e) {
      setError(message(e))
      setPreview(undefined)
    } finally {
      setLoading(false)
    }
  }
  return (
    <section class="work-surface project-lessons" aria-label="Open requests" id="open-tickets" tabIndex={-1}>
      <h2>
        Open requests <small>{tickets.length}</small>
      </h2>
      {(changed || preview || error) && refresh && (
        <div class="request-sweep">
          {error && <span role="alert">{error}</span>}
          {!preview ? (
            <button class="btn" disabled={loading} onClick={() => recheck()}>
              Review new commits
            </button>
          ) : (
            <>
              {!!preview.plans.length && <strong>Repeat the same checks</strong>}
              {preview.plans.map((p) => (
                <div key={p.previous}>
                  <a href={workLink(p.previous!)}>{p.title}</a>
                  <small>
                    {p.project} · {p.from?.slice(0, 8)} → {p.commit.slice(0, 8)} · {p.checks.join(", ")}
                  </small>
                </div>
              ))}
              {preview.blocked.map((b) => (
                <small key={b.previous ?? b.id}>
                  {b.id} · {b.reason}
                </small>
              ))}
              {!preview.plans.length && !preview.blocked.length && <small>No new commits to verify.</small>}
              <div class="row wrap">
                {!!preview.plans.length && (
                  <button class="btn primary" disabled={loading} onClick={() => recheck(preview.stamp)}>
                    Recheck {preview.plans.length} {preview.plans.length === 1 ? "request" : "requests"}
                  </button>
                )}
                <button class="link" disabled={loading} onClick={() => setPreview(undefined)}>
                  Close
                </button>
              </div>
            </>
          )}
        </div>
      )}
      {tickets.slice(0, more ? tickets.length : 3).map((r) => (
        <div class="project-follow" key={r.id}>
          <a class="project-lesson" href={r.view}>
            <span class="row spread wrap">
              <strong>{r.title}</strong>
              <State value={r.verdict} />
            </span>
            <small>
              {r.name !== r.title && r.name + " · "}
              {r.passed} of {r.total} criteria passed
            </small>
            <span class="project-excerpt">
              {r.action === "fix" ? (r.open.find((c) => c.outcome === "fail")?.text ?? r.reason) : r.reason}
            </span>
            <span class="link">
              {r.action === "assign"
                ? "Review coverage"
                : r.action === "wait"
                  ? "View progress"
                  : "View request"}{" "}
              <Icon name="right" size={14} />
            </span>
          </a>
          {r.conflict && !r.conflict.removed && (
            <a class="link project-earlier" href={workLink(r.conflict.id)}>
              Earlier evidence <Icon name="right" size={14} />
            </a>
          )}
          {r.candidate && (
            <a class="link project-earlier" href={r.candidate.view}>
              Review tested patch · {r.candidate.recovered}{" "}
              {r.candidate.recovered === 1 ? "test now passes" : "tests now pass"}{" "}
              <Icon name="right" size={14} />
            </a>
          )}
          {r.earlierCandidate && (
            <a class="link project-earlier" href={workLink(r.id)}>
              Earlier patch needs a fresh trial <Icon name="right" size={14} />
            </a>
          )}
          {r.challenge?.view && (
            <a class="link project-earlier" href={r.challenge.view}>
              Review challenge <Icon name="right" size={14} />
            </a>
          )}
        </div>
      ))}
      {!more && tickets.length > 3 && (
        <button class="link work-more" onClick={() => setMore(true)}>
          Show all {tickets.length} requests
        </button>
      )}
    </section>
  )
}

function FollowUp({ data }: { data: Board }) {
  const signals = data.projects
    .flatMap((p) =>
      p.checks.flatMap((c) =>
        c.lesson ? [{ p, c, evidence: c.lesson.references[0], lesson: c.lesson }] : [],
      ),
    )
    .sort((a, b) => Number(a.lesson.kind === "recovered") - Number(b.lesson.kind === "recovered"))
  const [more, setMore] = useState(false)
  return (
    <section class="work-surface project-lessons">
      <h2>Follow-up</h2>
      {!signals.length && (
        <p class="work-empty">
          Repeated failures, changing outcomes and evidence gaps will appear here as checks finish.
        </p>
      )}
      {signals.slice(0, more ? signals.length : 4).map(({ p, c, evidence, lesson }) => (
        <div class="project-follow" key={p.id + "/" + c.id}>
          <a class="project-lesson" href={evidence ? workLink(evidence) + "/" + c.id : undefined}>
            <span class="row spread wrap">
              <strong>{p.name}</strong>
              <span class={"work-flag " + (c.outcome ?? "review")}>{labels[lesson.kind]}</span>
            </span>
            <span>{lesson.title}</span>
            <small>{lesson.action}</small>
            {evidence && (
              <span class="link">
                View evidence <Icon name="right" size={14} />
              </span>
            )}
          </a>
          {lesson.references[1] && (
            <a class="link project-earlier" href={workLink(lesson.references[1]) + "/" + c.id}>
              Earlier evidence <Icon name="right" size={14} />
            </a>
          )}
        </div>
      ))}
      {!more && signals.length > 4 && (
        <button class="link work-more" onClick={() => setMore(true)}>
          Show all {signals.length}
        </button>
      )}
    </section>
  )
}

function Details({ project: p }: { project: ProjectStatus }) {
  return (
    <div class="project-details" id={"checks-" + p.id}>
      {p.description && <p>{p.description}</p>}
      {p.current && p.current.checkout !== p.current.commit && (
        <p>
          Using {p.ref} from the local Git store. The working directory is at {p.current.checkout.slice(0, 9)}
          .
        </p>
      )}
      {p.checks.map((c) => {
        const id = c.work ?? c.earlier?.id
        const detail = (
          <>
            <State value={c.outcome ?? "untested"} />
            <span class="work-titles">
              <strong>{c.title}</strong>
              <small>
                {c.id} · {c.required ? "Default" : "Optional"}
                {c.earlier && " · Previous result at " + c.earlier.commit.slice(0, 9)}
                {!id && c.lesson?.kind === "stale" && " · Earlier failure report removed"}
              </small>
            </span>
            {id && <Icon name="right" size={15} />}
          </>
        )
        return id ? (
          <a key={c.id} href={workLink(id) + "/" + c.id}>
            {detail}
          </a>
        ) : (
          <div key={c.id}>{detail}</div>
        )
      })}
    </div>
  )
}

function OptionalIssues({ project, expand }: { project: ProjectStatus; expand: () => void }) {
  const issues = project.checks.filter((c) => !c.required && project.attention.includes(c.id))
  const c = issues[0]
  if (!c) return null
  if (issues.length > 1)
    return (
      <button class="link small" onClick={expand}>
        {issues.length} optional checks need attention
      </button>
    )
  const label =
    c.outcome === "fail"
      ? "failed"
      : c.outcome === "inconclusive"
        ? "inconclusive"
        : c.outcome === "review"
          ? "needs review"
          : "needs a recheck"
  const id = c.work ?? c.earlier?.id
  return id ? (
    <a class="link small" href={workLink(id) + "/" + c.id}>
      Optional · {c.id} {label}
    </a>
  ) : (
    <button class="link small" onClick={expand}>
      Optional · {c.id} {label}
    </button>
  )
}

function Overview({ data }: { data: Board }) {
  const { requests, report, history } = data
  const last = history[0]
  if (!requests.length && !last && !report) return null
  const assign = requests.filter((r) => r.action === "assign").length
  return (
    <div class="work-surface project-overview">
      {requests.length > 0 && (
        <button type="button" aria-controls="open-tickets" onClick={() => jumpTo("open-tickets")}>
          <span>{assign ? assign + (assign === 1 ? " needs coverage" : " need coverage") : "Follow up"}</span>
          <strong>
            {requests.length} open {requests.length === 1 ? "request" : "requests"}
          </strong>
          <Icon name="down" size={15} />
        </button>
      )}
      {report && (
        <a href={reportLink(report.id)}>
          <span>
            Latest report · {report.recorded ? statuses[report.recorded] + " when recorded" : report.phase}
          </span>
          <strong>{report.title}</strong>
          <Icon name="right" size={15} />
        </a>
      )}
      {last && !data.active.length && (
        <a href={workLink(last.id)}>
          <span>
            {last.trial || last.patch ? "Latest trial" : "Latest work"} ·{" "}
            {last.verdict === "queued" ? "Queued" : statuses[last.verdict]}
          </span>
          <strong>{last.title}</strong>
          <Icon name="right" size={15} />
        </a>
      )}
    </div>
  )
}

function ProjectBoard({ controls = false }: { controls?: boolean }) {
  const [data, setData] = useState<Board>()
  const [choose, setChoose] = useState<ProjectStatus | "new">()
  const [updates, setUpdates] = useState(false)
  const [detail, setDetail] = useState("")
  const [busy, setBusy] = useState("")
  const [error, setError] = useState("")
  const [notice, setNotice] = useState("")
  const request = useRef(0)
  async function load() {
    const n = ++request.current
    try {
      const current = await api<Board>("work")
      if (request.current === n) {
        setData(current)
        setError("")
      }
    } catch (e) {
      if (request.current === n) setError(message(e))
    }
  }
  const active = data?.active ?? []
  useEffect(() => {
    void load()
    const timer = setInterval(
      () => {
        if (!document.hidden) void load()
      },
      active.length ? 2200 : 15000,
    )
    addEventListener("focus", load)
    return () => {
      clearInterval(timer)
      removeEventListener("focus", load)
      request.current++
    }
  }, [!!active.length])
  async function verify(project?: ProjectStatus, mode = "all") {
    if (busy) return
    setError("")
    setNotice("")
    setBusy(project?.id ?? mode)
    try {
      if (project) {
        const w = await api<Summary>("work/submit", { project: project.id, key: crypto.randomUUID() })
        location.hash = workLink(w.id)
      } else if (mode === "all" && data) {
        await verifyDefaults([...data.projects.map((p) => p.id), ...data.unavailable])
      } else {
        const r = await api<Awaited<ReturnType<typeof sweep>>>("work/sweep", { mode })
        setNotice(
          "Queued " +
            r.items.length +
            " of " +
            (data?.projects.length ?? 0) +
            " projects. " +
            r.blocked.map(({ id, reason }) => id + " · " + reason).join(" "),
        )
        await load()
      }
    } catch (e) {
      setError(message(e))
    } finally {
      setBusy("")
    }
  }
  const projects = data?.projects ?? []
  if (controls) return <Reliability data={data} refresh={load} error={error} />
  const missing = projects.filter((p) => p.missing.length && !p.active.length).length
  const issues = projects.some((p) => !p.active.length && !p.problem && p.attention.length > p.missing.length)
  return (
    <section class="page work-board">
      <div class="row wrap spread">
        <h1>Projects</h1>
        {!!projects.length && (
          <div class="row wrap">
            <button class="btn" onClick={() => setChoose("new")}>
              <Icon name="plus" />
              New request
            </button>
            {issues ? (
              <button class="btn" disabled={!!busy} onClick={() => verify(undefined, "attention")}>
                {missing ? "Run open checks" : "Recheck issues"}
              </button>
            ) : (
              missing > 0 && (
                <button class="btn" disabled={!!busy} onClick={() => verify(undefined, "missing")}>
                  Run untested checks
                </button>
              )
            )}
            <button class="btn" disabled={!!busy} onClick={() => setUpdates(true)}>
              Review updates
            </button>
            <button
              class="btn primary"
              disabled={!!busy || projects.every((p) => p.active.length)}
              onClick={() => verify()}
            >
              <Icon name="play" />
              Verify all projects
            </button>
          </div>
        )}
      </div>
      <div class="lede page-intro">
        <p>Default checks run on private copies. Failures repeat once.</p>
        <div class="page-links">
          <ReliabilityLink projects={projects} />
          <a class="link" href="#projects/verify">
            <Icon name="file" size={16} />
            <span>Combined reports</span>
          </a>
        </div>
      </div>
      {error && (
        <Notice kind="error">
          {error}{" "}
          <button
            class="link"
            onClick={() => {
              setError("")
              void load()
            }}
          >
            Refresh
          </button>
        </Notice>
      )}
      {notice && (
        <p role="status" class="work-announcement">
          {notice}
        </p>
      )}
      {data?.unavailable.length ? (
        <Notice kind="warn">Unavailable profiles · {data.unavailable.join(", ")}</Notice>
      ) : null}
      {!data && !error && <p role="status">Reading project revisions…</p>}
      {data && <Overview data={data} />}
      {data && !projects.length && (
        <div class="work-surface work-welcome">
          <Icon name="folder" size={32} />
          <h2>Connect a trusted Git checkout</h2>
          <p>Inspect the suggested checks, then register the project once from your terminal.</p>
          <pre>qa project inspect PATH{"\n"}qa project add PATH</pre>
          <p>Project checks use Linux and bubblewrap. Registration never starts a test.</p>
          <button class="btn" onClick={() => load()}>
            <Icon name="refresh" />
            Refresh projects
          </button>
        </div>
      )}
      {!!projects.length && data && (
        <>
          {active.length > 0 && (
            <a class="work-active row wrap" href={workLink(active[0]!.id)}>
              <Mark value="running" /> {active[0]!.control && "Test reliability · "}
              {active[0]!.isolation && "Finding a regression · "}
              {active[0]!.title}
              <span>{active[0]?.current?.check ?? "Preparing"}</span>
              {active.length > 1 && <span>+ {active.length - 1} queued</span>}
              <span class="grow" />
              <span class="link">
                View work <Icon name="right" />
              </span>
            </a>
          )}
          <div class="project-columns">
            <section class="work-surface project-list">
              <div class="row spread">
                <h2>Current revisions</h2>
                <button class="icon" aria-label="Refresh project status" onClick={load}>
                  <Icon name="refresh" />
                </button>
              </div>
              {projects.map((p) => (
                <div class="project-item" key={p.id}>
                  <div class="work-titles">
                    <button
                      class="project-name"
                      aria-expanded={detail === p.id}
                      onClick={() => setDetail(detail === p.id ? "" : p.id)}
                    >
                      {p.name}
                      <Icon name="down" size={14} />
                    </button>
                    <span class="row wrap minor">
                      {p.ref} <code>{p.current?.commit.slice(0, 9) ?? "Unavailable"}</code>
                      {p.current?.trackedChanges && " · Local edits excluded"}
                    </span>
                    {p.problem && <small>{p.problem}</small>}
                    <OptionalIssues project={p} expand={() => setDetail(p.id)} />
                  </div>
                  <div class="work-titles">
                    {p.active.length ? (
                      <a href={workLink(p.active[0]!)}>
                        <State value={active.find((w) => w.id === p.active[0])?.verdict ?? "queued"} />
                      </a>
                    ) : (
                      <State value={p.verdict} />
                    )}
                    <small>
                      {p.passed} of {p.defaults.length} defaults passed
                    </small>
                  </div>
                  <div class="project-actions row">
                    <button
                      class="icon"
                      title="Choose checks and revision"
                      aria-label={"Choose checks for " + p.name}
                      onClick={() => setChoose(p)}
                    >
                      <Icon name="controls" />
                    </button>
                    <button
                      class="btn small"
                      disabled={!!busy || !!p.active.length || !!p.problem}
                      aria-label={"Verify " + p.name}
                      onClick={() => verify(p)}
                    >
                      <Icon name="play" size={14} />
                      Verify
                    </button>
                  </div>
                  {detail === p.id && <Details project={p} />}
                </div>
              ))}
            </section>
            <div class="project-sidebar">
              <Requests
                data={data}
                refresh={(notice) => {
                  setNotice(notice)
                  void load()
                }}
              />
              <FollowUp data={data} />
            </div>
          </div>
        </>
      )}
      {data && !projects.length && <Requests data={data} />}
      {data && <Timeline data={data} />}
      {updates && (
        <Updates
          close={(result) => {
            setUpdates(false)
            if (result) {
              setNotice(result)
              void load()
            }
          }}
        />
      )}
      {choose && (
        <ProjectForm project={choose === "new" ? undefined : choose} close={() => setChoose(undefined)} />
      )}
    </section>
  )
}

export function Projects({ id, report, refresh }: { id?: string; report?: string; refresh: Refresh }) {
  if (id === "verify") return <Verifications id={report} refresh={refresh} />
  if (id === "controls") return <ProjectBoard controls key="controls" />
  return id ? <WorkReport id={id} key={id} /> : <ProjectBoard />
}
