import { useEffect, useRef, useState } from "preact/hooks"
import type { Board, ProjectStatus } from "../src/work/insights.ts"
import type { Summary } from "../src/work/types.ts"
import type { sweep } from "../src/work/sweep.ts"
import { api, displayDate, duration, Icon, Mark, message, Modal, Notice } from "./ui.tsx"
import { State, WorkReport } from "./work-report.tsx"

const workLink = (id: string) => "#projects/" + id
type Criteria = { text: string; check: string }
function Choose({ project, close }: { project: ProjectStatus; close: () => void }) {
  const [picked, setPicked] = useState(project.defaults)
  const [ref, setRef] = useState(project.ref)
  const [against, setAgainst] = useState("")
  const [tracked, setTracked] = useState(false)
  const [title, setTitle] = useState("")
  const [confirm, setConfirm] = useState(true)
  const [criteria, setCriteria] = useState<Criteria[]>([])
  const [error, setError] = useState("")
  const [busy, setBusy] = useState(false)
  const delivery = useRef(crypto.randomUUID())
  const update = (i: number, patch: Partial<Criteria>) =>
    setCriteria((current) => current.map((a, n) => (n === i ? { ...a, ...patch } : a)))
  const covered = new Set(criteria.map((a) => a.check.split("/")[0]).filter(Boolean))
  const selected = project.checks.filter((c) => picked.includes(c.id) || covered.has(c.id))
  return (
    <Modal title={project.name} onClose={close} wide>
      <form
        class="modal-body project-form"
        onSubmit={async (event) => {
          event.preventDefault()
          if (busy) return
          setBusy(true)
          setError("")
          try {
            const item = await api<Summary>(tracked ? "work/tracked" : "work/submit", {
              project: project.id,
              title: title.trim() || undefined,
              ref: tracked ? "HEAD" : ref.trim(),
              against: tracked ? undefined : against.trim() || undefined,
              checks: selected.map((c) => c.id),
              confirm,
              criteria: criteria.length
                ? criteria.map((c) => ({
                    text: c.text,
                    checks: c.check ? [c.check] : undefined,
                  }))
                : undefined,
              key: delivery.current,
            })
            close()
            location.hash = workLink(item.id)
          } catch (e) {
            setError(message(e))
            setBusy(false)
          }
        }}
      >
        <p>{project.description}</p>
        <label>
          Work title <span class="minor">Optional</span>
          <input
            placeholder={project.name}
            maxLength={240}
            value={title}
            onInput={(e) => setTitle(e.currentTarget.value)}
          />
        </label>
        {project.current?.trackedChanges && (
          <label class="checkbox">
            <input type="checkbox" checked={tracked} onChange={(e) => setTracked(e.currentTarget.checked)} />
            Test my tracked edits against HEAD
          </label>
        )}
        {tracked ? (
          <Notice kind="warn">
            The workbench keeps a private copy of the staged and unstaged changes with this trial. Untracked
            files are excluded. The trial leaves project status unchanged.
          </Notice>
        ) : (
          <>
            <div class="project-refs">
              <label>
                Revision
                <input required value={ref} onInput={(e) => setRef(e.currentTarget.value)} />
              </label>
              <label>
                Compare with <span class="minor">Optional</span>
                <input
                  placeholder="Commit or branch"
                  value={against}
                  onInput={(e) => setAgainst(e.currentTarget.value)}
                />
              </label>
            </div>
            <p class="minor">Local Git refs only. Uncommitted changes stay out of the test.</p>
          </>
        )}
        <div class="row wrap spread">
          <h3>Checks</h3>
          <div class="row">
            <button type="button" class="link" onClick={() => setPicked(project.defaults)}>
              Defaults
            </button>
            <button type="button" class="link" onClick={() => setPicked(project.checks.map((c) => c.id))}>
              Select all
            </button>
          </div>
        </div>
        <div class="project-options">
          {project.checks.map((c) => (
            <label key={c.id} class="checkbox">
              <input
                type="checkbox"
                checked={selected.includes(c)}
                disabled={covered.has(c.id)}
                onChange={(e) =>
                  setPicked(e.currentTarget.checked ? [...picked, c.id] : picked.filter((s) => s !== c.id))
                }
              />
              <span>
                {c.title}
                <small>
                  {c.id} · {c.report === "exit" ? "Exit code" : c.report.toUpperCase()}
                  {covered.has(c.id) && " · Required by a criterion"}
                </small>
              </span>
            </label>
          ))}
        </div>
        {criteria.map((criterion, i) => (
          <div class="project-criterion" key={i}>
            <label>
              Acceptance criterion {i + 1}
              <input
                required
                maxLength={1000}
                value={criterion.text}
                onInput={(e) => update(i, { text: e.currentTarget.value })}
              />
            </label>
            <label>
              Evidence
              <select value={criterion.check} onChange={(e) => update(i, { check: e.currentTarget.value })}>
                <option value="">Unverified</option>
                {project.checks.flatMap((c) => [
                  <option value={c.id} key={c.id}>
                    {c.id}
                  </option>,
                  ...(c.cases ?? []).map((t) => (
                    <option value={c.id + "/" + t.id} key={c.id + "/" + t.id}>
                      {c.id}/{t.id} · {t.title}
                    </option>
                  )),
                ])}
              </select>
            </label>
            <button
              type="button"
              class="icon"
              aria-label={"Remove criterion " + (i + 1)}
              onClick={() => setCriteria(criteria.filter((_, n) => i !== n))}
            >
              <Icon name="trash" />
            </button>
          </div>
        ))}
        <button
          type="button"
          class="link"
          disabled={criteria.length >= 40}
          onClick={() => setCriteria([...criteria, { text: "", check: "" }])}
        >
          <Icon name="plus" />
          Add acceptance criterion
        </button>
        {criteria.some((a) => !a.check) && (
          <Notice kind="warn">A criterion without a check will keep this work unverified.</Notice>
        )}
        <label class="checkbox">
          <input type="checkbox" checked={confirm} onChange={(e) => setConfirm(e.currentTarget.checked)} />
          Repeat failed checks once in a fresh copy
        </label>
        {error && <Notice kind="error">{error}</Notice>}
        <div class="footer">
          <button type="button" class="btn" onClick={close}>
            Cancel
          </button>
          <button class="btn primary" disabled={busy || !selected.length}>
            <Icon name="play" />
            Queue {selected.length} {selected.length === 1 ? "check" : "checks"}
          </button>
        </div>
      </form>
    </Modal>
  )
}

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
function FollowUp({ data }: { data: Board }) {
  const signals = data.projects
    .flatMap((p) =>
      p.checks.flatMap((c) =>
        c.lesson ? [{ p, c, evidence: c.lesson.references[0]!, lesson: c.lesson }] : [],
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
          <a class="project-lesson" href={workLink(evidence) + "/" + c.id}>
            <span class="row spread wrap">
              <strong>{p.name}</strong>
              <span class={"work-flag " + (c.outcome ?? "review")}>{labels[lesson.kind]}</span>
            </span>
            <span>{lesson.title}</span>
            <small>{lesson.action}</small>
            <span class="link">
              View evidence <Icon name="right" size={14} />
            </span>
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

function ProjectBoard() {
  const [data, setData] = useState<Board>()
  const [choose, setChoose] = useState<ProjectStatus>()
  const [detail, setDetail] = useState("")
  const [busy, setBusy] = useState("")
  const [error, setError] = useState("")
  const [notice, setNotice] = useState("")
  const request = useRef(0)
  async function load() {
    const n = ++request.current
    try {
      const current = await api<Board>("work")
      if (request.current === n) setData(current)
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
  const missing = projects.filter((p) => p.missing.length && !p.active.length).length
  const issues = projects.some(
    (p) =>
      !p.active.length && !p.problem && p.checks.some((c) => c.required && c.outcome && c.outcome !== "pass"),
  )
  return (
    <section class="page work-board">
      <div class="row wrap spread">
        <h1>Projects</h1>
        {!!projects.length && (
          <div class="row wrap">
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
      <p class="lede">
        Run each project’s default checks on a private copy of its local Git commit. Failed checks repeat
        once.
      </p>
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
              <Mark value="running" /> {active[0]!.title}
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
                      {p.passed} of {p.defaults.length} passed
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
            <FollowUp data={data} />
          </div>
        </>
      )}
      {data && <Timeline data={data} />}
      {choose && <Choose project={choose} close={() => setChoose(undefined)} />}
    </section>
  )
}

export function Projects({ id }: { id?: string }) {
  return id ? <WorkReport id={id} key={id} /> : <ProjectBoard />
}
