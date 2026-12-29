import { useState } from "preact/hooks"
import type { Board, ProjectStatus } from "../src/work/insights.ts"
import type { Calibration } from "../src/work/calibrate.ts"
import type { Sensitivity } from "../src/work/control-result.ts"
import { api, Icon, Mark, message, Modal, Notice } from "./ui.tsx"

const labels = {
  caught: ["pass", "Caught"],
  missed: ["fail", "Missed"],
  different: ["review", "Other failure"],
  inconclusive: ["inconclusive", "Inconclusive"],
  waiting: ["running", "In progress"],
  cancelled: ["cancelled", "Cancelled"],
  untested: ["cancelled", "Untested"],
} as const

export function FaultState({ state }: { state: Sensitivity | "untested" }) {
  const [color, label] = labels[state]
  return (
    <span class={"badge " + color}>
      <Mark value={color} decorative />
      {label}
    </span>
  )
}

type Selection = { project?: string; controls?: string[]; again?: boolean }

function Preview({
  selection,
  close,
  queued,
}: {
  selection: Selection & { preview: Calibration }
  close: () => void
  queued: (r: Calibration) => void
}) {
  const [sending, setSending] = useState(false)
  const [error, setError] = useState("")
  const { preview, ...options } = selection
  async function send() {
    setSending(true)
    try {
      queued(await api<Calibration>("work/calibrate", { ...options, expect: preview.stamp }))
    } catch (e) {
      setError(message(e))
      setSending(false)
    }
  }
  return (
    <Modal
      title="Review deliberate faults"
      onClose={() => {
        if (!sending) close()
      }}
      wide
    >
      <div class="modal-body project-form">
        <p>
          The workbench changes one line in a private copy for each fault. It checks the modified code twice
          and compares it with the original commit. Your checkout stays untouched.
        </p>
        {!!preview.plans.length && (
          <div class="fault-plan">
            {preview.plans.map(({ project, commit, control, patch }) => (
              <div key={project + "/" + control.id} class="work-titles">
                <strong>{control.title}</strong>
                <small>
                  {project} · {commit.slice(0, 9)} · {control.check} · patch {patch.slice(0, 8)}
                </small>
                <span>Expected failure · {[control.failure].flat().join(" › ")}</span>
              </div>
            ))}
          </div>
        )}
        {!!preview.retained.length && (
          <p>
            Keeping verified results for {preview.retained.length}{" "}
            {preview.retained.length === 1 ? "fault" : "faults"}.
          </p>
        )}
        {preview.blocked.map(({ project, control, reason }) => (
          <Notice kind="warn" key={project + "/" + control}>
            {project}
            {control && " / " + control} · {reason}
          </Notice>
        ))}
        {!!preview.skipped.length && (
          <p>Without registered faults · {preview.skipped.map((s) => s.project).join(", ")}</p>
        )}
        {error && <Notice kind="error">{error}</Notice>}
        <div class="row wrap footer">
          <button class="btn" disabled={sending} onClick={close}>
            Close
          </button>
          {!!preview.plans.length && !error && (
            <button class="btn primary" disabled={sending} onClick={send}>
              <Icon name="play" />
              {sending
                ? "Queuing…"
                : "Run " + preview.plans.length + (preview.plans.length === 1 ? " fault" : " faults")}
            </button>
          )}
        </div>
      </div>
    </Modal>
  )
}

function FaultProject({
  project,
  preview,
  busy,
}: {
  project: ProjectStatus
  preview: (s: Selection) => void
  busy: boolean
}) {
  const detected = project.controls.filter((c) => c.state === "caught").length
  return (
    <section class="work-surface fault-set">
      <div class="row spread wrap">
        <h2>{project.name}</h2>
        <span class="minor">
          {project.current?.commit.slice(0, 9)} · {detected} of {project.controls.length} caught
        </span>
      </div>
      {project.controls.map((c) => (
        <div class="fault" key={c.id}>
          <FaultState state={c.state} />
          <div class="work-titles">
            <strong>{c.title}</strong>
            <small>
              {c.state === "caught" ? project.checks.find((t) => t.id === c.check)?.title : c.reason}
            </small>
            <details>
              <summary class="link">Expected test</summary>
              <span>
                {c.check} · {[c.failure].flat().join(" › ")}
              </span>
            </details>
          </div>
          <div class="row wrap">
            {c.work && (
              <a href={"#projects/" + c.work} class="link">
                {c.state === "untested" ? "Earlier result" : c.state === "waiting" ? "View work" : "Evidence"}
              </a>
            )}
            <button
              class="btn small"
              disabled={busy || !!project.active.length}
              aria-label={
                (c.state === "untested" ? "Preview" : "Repeat") +
                " fault for " +
                project.name +
                " · " +
                c.title
              }
              onClick={() => preview({ project: project.id, controls: [c.id], again: true })}
            >
              {c.state === "untested" ? "Preview" : "Repeat"}
            </button>
          </div>
        </div>
      ))}
    </section>
  )
}

export function ReliabilityLink({ projects }: { projects: ProjectStatus[] }) {
  const controls = projects.flatMap((p) => p.controls)
  if (!controls.length) return null
  return (
    <a class="link fault-link" href="#projects/controls">
      <Icon name="target" />
      Test reliability · {controls.filter((c) => c.state === "caught").length} of {controls.length} faults
      caught
      <Icon name="right" size={14} />
    </a>
  )
}

export function Reliability({ data, refresh, error }: { data?: Board; refresh: () => void; error: string }) {
  const [selection, setSelection] = useState<Selection & { preview: Calibration }>()
  const [busy, setBusy] = useState(false)
  const [notice, setNotice] = useState("")
  const [problem, setProblem] = useState("")
  const [project, setProject] = useState("")
  async function preview(options: Selection) {
    setBusy(true)
    setProblem("")
    setNotice("")
    try {
      setSelection({
        ...options,
        preview: await api<Calibration>("work/calibrate", { ...options, plan: true }),
      })
    } catch (e) {
      setProblem(message(e))
    } finally {
      setBusy(false)
    }
  }
  function queued(result: Calibration) {
    setSelection(undefined)
    setNotice("Queued " + result.items.length + (result.items.length === 1 ? " fault." : " faults."))
    setProblem(result.blocked.map((b) => b.project + " · " + b.reason).join(" "))
    refresh()
  }
  const projects = data?.projects.filter((p) => p.controls.length) ?? []
  const resolved = (p: ProjectStatus) => p.controls.every((c) => c.state === "caught")
  const displayed = projects
    .filter((p) => !project || p.id === project)
    .sort((a, b) => Number(resolved(a)) - Number(resolved(b)))
  const faults = displayed.flatMap((p) => p.controls)
  const open = faults.filter((c) => !["caught", "waiting"].includes(c.state)).length
  const working = faults.filter((c) => c.state === "waiting").length
  const scope = { project: project || undefined }
  return (
    <article class="page work-board fault-board">
      <a class="link" href="#projects">
        <Icon name="back" />
        Projects
      </a>
      <div class="row spread wrap">
        <h1>Test reliability</h1>
        <div class="row wrap">
          <select
            aria-label="Filter faults by project"
            value={project}
            onChange={(e) => setProject(e.currentTarget.value)}
          >
            <option value="">All projects</option>
            {projects.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name}
              </option>
            ))}
          </select>
          <button
            class="btn primary"
            disabled={busy || !faults.length || working === faults.length}
            onClick={() => preview({ ...scope, again: open === 0 })}
          >
            {busy ? "Preparing…" : open ? "Preview open faults" : "Preview repeat"}
          </button>
        </div>
      </div>
      <p class="lede">
        Can these tests catch a known problem? A fault counts only when the expected test fails twice in
        modified copies and passes on the original. This measures the test and leaves project results
        unchanged.
      </p>
      {(error || problem) && (
        <Notice kind="error">
          {error || problem}{" "}
          <button
            class="link"
            onClick={() => {
              setProblem("")
              refresh()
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
      {!!data?.unavailable.length && (
        <Notice kind="warn">Unavailable profiles · {data.unavailable.join(", ")}</Notice>
      )}
      {data?.projects
        .filter((p) => p.problem)
        .map((p) => (
          <Notice kind="warn" key={p.id}>
            {p.name} · {p.problem}
          </Notice>
        ))}
      {!data && !error && <p role="status">Reading test results…</p>}
      {data && !faults.length && <Notice>No registered faults in this selection.</Notice>}
      {!!faults.length && (
        <div class="row spread wrap fault-tally">
          <strong>
            {faults.length - open - working} of {faults.length} faults caught
            {working > 0 && " · " + working + " in progress"}
          </strong>
          <button class="link" onClick={refresh}>
            <Icon name="refresh" />
            Refresh
          </button>
        </div>
      )}
      {displayed.map((p) => (
        <FaultProject key={p.id} project={p} preview={preview} busy={busy} />
      ))}
      {selection && <Preview selection={selection} close={() => setSelection(undefined)} queued={queued} />}
    </article>
  )
}
