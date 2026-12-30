import type { ComponentChildren } from "preact"
import { useEffect, useRef, useState } from "preact/hooks"
import { DuplicateField, parseJson } from "../src/request-json.ts"
import type { Index } from "../src/verify/http.ts"
import type { Preview, Subject } from "../src/verify/plan.ts"
import type { Listing } from "../src/verify/records.ts"
import type { Progress, Target, Verification } from "../src/verify/run.ts"
import { api, Badge, displayDate, duration, Icon, message, Modal, Notice } from "./ui.tsx"

const home = "#projects/verify"
const link = (id: string) => home + "/" + id
const projectLink = (id: string) => "#projects/" + id
const count = (n: number, label: string) => n + " " + label + (n === 1 ? "" : "s")
const phase = {
  pending: "Waiting",
  running: "Running",
  measured: "Measured",
  blocked: "Blocked",
  cancelled: "Cancelled",
}
const status = (s: string) => {
  if (
    s === "pass" ||
    s === "fail" ||
    s === "review" ||
    s === "inconclusive" ||
    s === "cancelled" ||
    s === "running"
  )
    return <Badge value={s} />
  const names: Record<string, string> = {
    separate: "Separate run",
    agent: "Needs model",
    withdrawn: "Withdrawn",
    unavailable: "Unavailable",
    ready: "Ready",
  }
  return <span class="badge cancelled">{names[s] ?? s}</span>
}
const errorBox = (error: string) => error && <Notice kind="error">{error}</Notice>

export async function verifyDefaults(projects: string[]) {
  const input = { format: "qa.verify/v1", projects: projects.map((project) => ({ project })) }
  const selected = await api<Preview>("verify/plan", input)
  return start(input, selected.stamp)
}
async function start(input: unknown, expect: string) {
  const submitted = await api<Progress>("verify/start", { input, expect })
  location.hash = link(submitted.id)
}

function Layout({ children, detail = false }: { children: ComponentChildren; detail?: boolean }) {
  return (
    <section class="page verification">
      <a class="link verification-back" href={detail ? home : "#projects"}>
        <Icon name="back" size={15} />
        {detail ? "Combined reports" : "Projects"}
      </a>
      {children}
    </section>
  )
}

function Inspect({ s }: { s: Subject }) {
  const failed = "blocked" in s
  const p = !failed && s.kind === "project" ? s.plan : undefined
  const saved = !failed && s.kind === "collection" ? s.plan : undefined
  const excluded = saved?.tests.filter((t) => t.status !== "ready") ?? []
  const issues = failed ? 1 : p ? p.gaps.length : excluded.length + Number(!saved?.tests.length)
  return (
    <div class="verify-inspect">
      <div class="row wrap spread">
        <b>{s.title}</b>
        {issues > 0 ? (
          <span class="verify-gap">{count(issues, "gap")}</span>
        ) : (
          <span class="muted small">{p ? p.source.commit.slice(0, 10) : "Saved tests"}</span>
        )}
      </div>
      {failed && <p class="verify-issue">{s.blocked}</p>}
      {p && (
        <>
          <p class="muted small">
            {p.source.ref} · {count(p.checks.length, "check")} · {Math.ceil(p.order.budget / 60)} min limit
          </p>
          <p>{p.checks.map((c) => c.id).join(" · ")}</p>
          {p.source.trackedChanges && <p class="verify-issue">Local tracked edits will be left out.</p>}
          {p.reference && <p>Compare with {p.reference.commit.slice(0, 10)}</p>}
          {p.gaps.map((gap) => (
            <p class="verify-issue">No check assigned · {gap}</p>
          ))}
          <details>
            <summary>Inspect coverage</summary>
            {p.checks.map((c) => (
              <p>
                <b>{c.id}</b> · {c.title}
              </p>
            ))}
            {p.order.criteria?.map((c) => (
              <p>
                {c.text} · {c.checks?.join(", ") || "No check"}
              </p>
            ))}
            {!!p.omitted.length && <p class="muted">Outside this run · {p.omitted.join(", ")}</p>}
          </details>
        </>
      )}
      {saved && (
        <>
          <p>
            {saved.tests.length - excluded.length} of {saved.tests.length} saved tests ready
          </p>
          {!saved.tests.length && <p class="verify-issue">The collection has no saved tests.</p>}
          {saved.tests.map((t) => (
            <p class={t.status === "ready" ? "small muted" : "verify-issue"}>
              {t.name}
              {t.simulated ? " · simulated" : ""}
              {t.status !== "ready" &&
                " · " +
                  (t.reason ??
                    (t.status === "separate"
                      ? "Run this submission separately."
                      : "Requires a separate model run."))}
            </p>
          ))}
        </>
      )}
    </div>
  )
}

function Recent({ items }: { items: Listing[] }) {
  const [more, setMore] = useState(false)
  return (
    <aside class="work-surface verify-history">
      <h2>Recent reports</h2>
      {!items.length ? (
        <p class="muted">Verifications from this page and the command line will appear here.</p>
      ) : (
        <p class="muted small">Open a report to check its evidence again.</p>
      )}
      {items.slice(0, more ? 50 : 8).map((item) => (
        <a key={item.id} class="verify-recent" href={link(item.id)}>
          <b>{item.title}</b>
          <span class="muted small">
            {displayDate(item.started)} · {count(item.targets.length, "target")}
          </span>
          <span class="row small">
            {item.recorded ? (
              <>Recorded {status(item.recorded)}</>
            ) : item.phase === "interrupted" ? (
              "Interrupted"
            ) : item.phase === "stopping" ? (
              "Stopping…"
            ) : (
              <Badge value="running" />
            )}
          </span>
        </a>
      ))}
      {!more && items.length > 8 && (
        <button class="link" onClick={() => setMore(true)}>
          Show all {items.length} reports
        </button>
      )}
    </aside>
  )
}

function Select() {
  const [data, setData] = useState<Index>()
  const [projects, setProjects] = useState<string[]>([])
  const [groups, setGroups] = useState<string[]>([])
  const [title, setTitle] = useState("")
  const [selection, setSelection] = useState<{ input: unknown; plan: Preview }>()
  const [error, setError] = useState("")
  const [busy, setBusy] = useState(false)
  const [loaded, setLoaded] = useState("")
  const review = useRef<HTMLDivElement>(null)
  const file = useRef<HTMLInputElement>(null)
  useEffect(() => {
    let live = true
    const load = () =>
      api<Index>("verify")
        .then((value) => {
          if (live) setData(value)
        })
        .catch((e) => {
          if (live) setError(message(e))
        })
    void load()
    const timer = setInterval(() => {
      if (!document.hidden) void load()
    }, 10000)
    addEventListener("focus", load)
    return () => {
      live = false
      clearInterval(timer)
      removeEventListener("focus", load)
    }
  }, [])
  useEffect(() => {
    if (selection) review.current?.focus()
  }, [selection])
  const inputs = () => ({
    format: "qa.verify/v1",
    title: title.trim() || undefined,
    projects: projects.map((project) => ({ project })),
    collections: groups,
  })
  async function preview(input: unknown, name = "") {
    setError("")
    setBusy(true)
    try {
      const plan = await api<Preview>("verify/plan", input)
      setLoaded(name)
      setSelection({ input, plan })
    } catch (e) {
      setError(message(e))
    } finally {
      setBusy(false)
    }
  }
  async function importFile(f?: File) {
    if (!f) return
    if (file.current) file.current.value = ""
    if (f.size > 256 * 1024) return setError("Choose a JSON request smaller than 256 KiB.")
    try {
      await preview(parseJson(await f.text()), f.name)
    } catch (e) {
      setError(e instanceof DuplicateField ? e.message : "Choose a qa.verify/v1 request saved as JSON.")
    }
  }
  async function run() {
    if (!selection || busy) return
    setBusy(true)
    setError("")
    try {
      await start(selection.input, selection.plan.stamp)
    } catch (e) {
      setError(message(e))
    } finally {
      setBusy(false)
    }
  }
  const total = projects.length + groups.length
  const toggle = (values: string[], v: string) =>
    values.includes(v) ? values.filter((id) => id !== v) : [...values, v]
  const all = data ? [...data.projects.map((p) => p.id), ...data.unavailable] : []
  const selected = all.length > 0 && all.every((id) => projects.includes(id))
  const runnable = selection?.plan.subjects.some(
    (s) => !("blocked" in s) && (s.kind === "project" || s.plan.tests.some((t) => t.status === "ready")),
  )
  return (
    <Layout>
      <div class="row wrap spread">
        <h1>Combined reports</h1>
        {!selection && (
          <button class="btn" disabled={busy} onClick={() => file.current?.click()}>
            <Icon name="file" />
            Load request
          </button>
        )}
        <input
          type="file"
          accept=".json,application/json"
          hidden
          ref={file}
          aria-label="Request JSON file"
          onChange={(e) => void importFile(e.currentTarget.files?.[0])}
        />
      </div>
      <p class="lede">
        Check projects and saved browser tests together. Workbench repeats project failures and returns one
        report.
      </p>
      {!data && !error && <p role="status">Reading projects and saved tests…</p>}
      {!data && errorBox(error)}
      {data && (
        <div class="verify-columns">
          <div class="work-surface verify-main">
            {selection ? (
              <>
                <div class="verify-pad" tabIndex={-1} ref={review}>
                  <p class="verify-kicker">Review selection{loaded && " · " + loaded}</p>
                  <h2>{selection.plan.title}</h2>
                  <p class="muted">
                    Only ready browser tests will run. Missing checks and blocked targets stay visible.
                  </p>
                </div>
                {selection.plan.subjects.map((s) => (
                  <Inspect key={s.kind + "/" + s.id} s={s} />
                ))}
                <div class="verify-actions">
                  {errorBox(error)}
                  <div class="row wrap spread">
                    <button
                      class="link"
                      disabled={busy}
                      onClick={() => {
                        setSelection(undefined)
                        setError("")
                      }}
                    >
                      <Icon name="back" size={15} />
                      Change selection
                    </button>
                    <div class="row wrap">
                      {!!error && (
                        <button class="btn" disabled={busy} onClick={() => preview(selection.input, loaded)}>
                          Refresh preview
                        </button>
                      )}
                      <button class="btn primary" disabled={!runnable || busy} onClick={run}>
                        <Icon name="play" />
                        {busy ? "Starting…" : "Run verification"}
                      </button>
                    </div>
                  </div>
                </div>
              </>
            ) : (
              <>
                <div class="verify-pad">
                  <label class="verify-name">
                    Report name <span class="muted small">Optional</span>
                    <input
                      value={title}
                      maxLength={240}
                      placeholder="Use the selection as the title"
                      onInput={(e) => setTitle(e.currentTarget.value)}
                    />
                  </label>
                </div>
                <div class="verify-select">
                  <div class="row spread wrap">
                    <h2>Projects</h2>
                    {!!all.length && (
                      <button class="link" onClick={() => setProjects(selected ? [] : all)}>
                        {selected ? "Clear projects" : "Select all projects"}
                      </button>
                    )}
                  </div>
                  <p class="muted small">
                    Each project’s default checks run on a private copy of its registered Git revision.
                  </p>
                  {!all.length && (
                    <p>
                      No registered projects.{" "}
                      <a class="link" href="#projects">
                        See setup
                      </a>
                    </p>
                  )}
                  {data.projects.map((p) => (
                    <label class="verify-option" key={p.id}>
                      <input
                        type="checkbox"
                        checked={projects.includes(p.id)}
                        onChange={() => setProjects(toggle(projects, p.id))}
                      />
                      <span>
                        <b>{p.name}</b>
                        <small>
                          {p.ref} · {p.defaults.join(", ")}
                        </small>
                      </span>
                    </label>
                  ))}
                  {data.unavailable.map((id) => (
                    <label class="verify-option" key={id}>
                      <input
                        type="checkbox"
                        checked={projects.includes(id)}
                        onChange={() => setProjects(toggle(projects, id))}
                      />
                      <span>
                        <b>{id}</b>
                        <small>Registration unavailable</small>
                      </span>
                    </label>
                  ))}
                </div>
                <div class="verify-select">
                  <h2>Saved browser tests</h2>
                  {data.collections.length ? (
                    <p class="muted small">
                      Only ready saved tests can run. Model calls and submissions stay separate.
                    </p>
                  ) : (
                    <p class="muted">
                      No collections yet.{" "}
                      <a href="#collections" class="link">
                        Open collections
                      </a>
                    </p>
                  )}
                  {data.collections.map((g) => (
                    <label class="verify-option" key={g.id}>
                      <input
                        type="checkbox"
                        checked={groups.includes(g.id)}
                        onChange={() => setGroups(toggle(groups, g.id))}
                      />
                      <span>
                        <b>{g.title}</b>
                        <small>{count(g.count, "saved test")}</small>
                      </span>
                    </label>
                  ))}
                </div>
                <div class="verify-actions">
                  {errorBox(error)}
                  <div class="row wrap spread">
                    <span class="muted">
                      {total ? count(total, "target") + " selected" : "Select projects or collections"}
                    </span>
                    <button class="btn primary" onClick={() => preview(inputs())} disabled={busy || !total}>
                      {busy ? "Checking…" : "Review selection"}
                      <Icon name="right" />
                    </button>
                  </div>
                </div>
              </>
            )}
          </div>
          <Recent items={data.recent} />
        </div>
      )}
    </Layout>
  )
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
                : done === p.targets.length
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
      </div>
      {p.targets.map((t) => (
        <div class="verify-inspect" key={t.kind + "/" + t.id}>
          <div class="row spread wrap">
            <b>{t.title}</b>
            {t.phase === "running" && !p.error ? (
              <Badge value="running" />
            ) : (
              <span class="muted">{p.error && t.phase === "running" ? "Interrupted" : phase[t.phase]}</span>
            )}
          </div>
          {t.issue && <p class="verify-issue">{t.issue}</p>}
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

function TargetCard({ item: s }: { item: Target }) {
  const rows = [...s.rows].sort((a, b) => Number(a.status === "pass") - Number(b.status === "pass"))
  const summary = s.tests
    ? [s.tests.passed + " passed", s.tests.failed + " failed", s.tests.skipped + " skipped"].join(" · ")
    : s.rows.length
      ? s.rows.filter((r) => r.status === "pass").length +
        " of " +
        count(s.rows.length, "saved test") +
        " passed"
      : "No recorded tests"
  return (
    <article class="work-surface verify-result">
      <div class="row wrap spread">
        <h2>{s.title}</h2>
        <Badge value={s.verdict} />
      </div>
      <p class="muted small">
        {s.id} {s.commit && <>· {s.commit.slice(0, 10)} </>}· {summary}
      </p>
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
      {s.issues.map((issue) => (
        <p class="verify-issue">{issue}</p>
      ))}
      {s.next && <p class="verify-next">{s.next}</p>}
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
        <details open={s.verdict !== "pass"}>
          <summary>{count(rows.length, s.kind === "project" ? "check" : "saved test")}</summary>
          {rows.map((r) => (
            <div class="verify-row" key={r.id}>
              {status(r.status)}
              <div>
                <b>{r.title}</b>
                {r.recorded && <small>Recorded outcome · {r.recorded}</small>}
                {r.simulated && <small>Simulated environment</small>}
                {r.reason && <small>{r.reason}</small>}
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
                {r.failures?.map((text) => (
                  <div class="verify-failure">Failed test · {text}</div>
                ))}
                {r.run && (
                  <a class="link small" href={"#runs/" + r.run}>
                    Open browser run
                  </a>
                )}
              </div>
            </div>
          ))}
        </details>
      )}
      {!!s.omitted?.length && <p class="muted small">Outside this run · {s.omitted.join(", ")}</p>}
      {s.view && (
        <div class="row spread wrap verify-open">
          <a class="link" href={s.view}>
            {s.kind === "project" ? "Inspect project work" : "Inspect collection"}{" "}
            <Icon name="right" size={14} />
          </a>
          {s.proof && (
            <span class="muted small">
              {count(s.proof.verified, s.kind === "project" ? "file" : "run")} verified
            </span>
          )}
        </div>
      )}
    </article>
  )
}

type Detail = { progress: Listing; result?: Verification }
function Report({ id }: { id: string }) {
  const [detail, setDetail] = useState<Detail>()
  const [error, setError] = useState("")
  const [notice, setNotice] = useState("")
  const [busy, setBusy] = useState("")
  const [confirm, setConfirm] = useState(false)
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
  async function action(op: "stop" | "remove") {
    if (busy) return
    setBusy(op)
    setError("")
    try {
      await api("verify/" + op, { id })
      if (op === "remove") location.hash = home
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
  const sorted = [...(v?.items ?? [])].sort(
    (a, b) => Number(a.verdict === "pass") - Number(b.verdict === "pass"),
  )
  return (
    <Layout detail>
      <div class="row wrap spread">
        <h1>{p.title}</h1>
        {p.ended ? (
          <div class="row wrap">
            {v && (
              <button class="btn" onClick={() => load(true)}>
                <Icon name="refresh" />
                Recheck evidence
              </button>
            )}
            <button
              type="button"
              class="btn"
              aria-label="Remove report"
              title="Remove report"
              onClick={() => setConfirm(true)}
            >
              <Icon name="trash" />
            </button>
          </div>
        ) : (
          <button class="btn" disabled={!!busy || p.phase === "stopping"} onClick={() => action("stop")}>
            <Icon name="stop" />
            Stop verification
          </button>
        )}
      </div>
      <p class="lede row wrap">
        {v && (
          <>
            <Badge value={v.verdict} />
            <strong>
              {v.summary.passed} of {count(v.summary.targets, "target")} passed
            </strong>
          </>
        )}
        <span>
          {displayDate(p.started)}
          {p.ended && " · " + duration(Date.parse(p.ended) - Date.parse(p.started))}
        </span>
      </p>
      {errorBox(error)}
      {notice && (
        <p role="status" class="verify-update">
          {notice}
        </p>
      )}
      {v && p.recorded !== v.verdict && (
        <Notice>
          Originally recorded as {p.recorded}. This report reflects the evidence still available.
        </Notice>
      )}
      {!v ? (
        <Live progress={p} />
      ) : (
        <div class="verify-columns">
          <div class="verify-results">
            {sorted.map((s) => (
              <TargetCard item={s} key={s.kind + "/" + s.id} />
            ))}
          </div>
          <aside class="work-surface verify-download">
            <h2>Offline report</h2>
            <p>
              Extract the ZIP and open <b>index.html</b> to read the report and its supporting records.
            </p>
            <button class="btn primary" disabled={!!busy} onClick={() => download("summary.zip")}>
              <Icon name="export" />
              {busy === "summary.zip" ? "Preparing…" : "Download summary"}
            </button>
            <button class="btn" disabled={!!busy} onClick={() => download("evidence.zip")}>
              <Icon name="image" />
              {busy === "evidence.zip" ? "Preparing…" : "Include evidence"}
            </button>
            <a class="link small" href={"/api/verify/" + id + "/result.json"} download>
              Result JSON <Icon name="export" size={14} />
            </a>
            <p class="muted small">
              Evidence may include screenshots and data files. Check names and private details before sharing.
            </p>
            <details>
              <summary>Use from a terminal</summary>
              <code>qa verify --result {id}</code>
              <code>qa verify --audit FILE.zip</code>
            </details>
          </aside>
        </div>
      )}
      {confirm && (
        <Modal title="Remove this report?" onClose={() => setConfirm(false)}>
          <p>Project work, browser runs and their evidence will remain in the workspace.</p>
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
export function Verifications({ id }: { id?: string }) {
  return id ? <Report key={id} id={id} /> : <Select />
}
