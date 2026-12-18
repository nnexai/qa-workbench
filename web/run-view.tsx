import { useEffect, useRef, useState } from "preact/hooks"
import type { Catalog, Listing, Outcome, Plan, Row, Run } from "../src/model.ts"
import {
  api,
  Badge,
  displayDate,
  duration,
  Icon,
  Mark,
  message,
  Modal,
  Notice,
  statuses,
  targetLabel,
  type Open,
  type Refresh,
} from "./ui.tsx"

import { groups, rank, type Group } from "../src/results.ts"

export function PlanInfo({ p }: { p: Plan }) {
  const total = p.checks.reduce((n, c) => n + c.required.length * p.widths.length, 0)
  return (
    <section class="planinfo">
      <div class="summary-pairs">
        <div>
          <small>Environment</small>
          <strong>{targetLabel(p.target)}</strong>
          {p.destination && <small>{p.destination}</small>}
        </div>
        <div>
          <small>Viewport widths</small>
          <strong>{p.widths.join(", ")} px</strong>
        </div>
        <div>
          <small>Account</small>
          <strong>{p.account || "Guest"}</strong>
        </div>
        <div>
          <small>Fixture</small>
          <strong>{p.fixture || "None"}</strong>
        </div>
        <div>
          <small>Language / time</small>
          <strong>
            {p.locale} · {p.timezone}
          </strong>
        </div>
        <div>
          <small>Permission</small>
          <strong>{{ inspect: "Inspect", interact: "Interact", commit: "Submit once" }[p.effect]}</strong>
        </div>
      </div>
      <div class="row spread">
        <h3>Planned checks</h3>
        <span class="muted">{total} required observations</span>
      </div>
      <ol class="planchecks">
        {p.checks.map((c, i) => (
          <li key={c.id}>
            <span>{i + 1}</span>
            <div>
              <b>{c.title}</b>
              {c.instructions.map((s) => (
                <div key={s}>{s}</div>
              ))}
              {c.id === "assertions" && p.request.assertions?.map((a) => <div>{a.title}</div>)}
            </div>
          </li>
        ))}
      </ol>
      {p.coverageGaps.map((g) => (
        <Notice key={g} kind="warn">
          {g}
        </Notice>
      ))}
      {p.warnings.map((w) => (
        <Notice key={w} kind={p.effect === "commit" || w.includes("changed") ? "warn" : "info"}>
          {w}
        </Notice>
      ))}
      <p class="minor">
        Planned by {{ rules: "local matching", explicit: "explicit checks", pi: "Pi" }[p.source]} ·{" "}
        {p.screenshots ? "Screenshots allowed" : "Screenshots off"}
        {Object.keys(p.models).length ? " · " + Object.keys(p.models).join(", ") : " · No models"}
      </p>
    </section>
  )
}
function Evidence({
  g,
  run,
  first,
  openImage,
}: {
  g: Group
  run: Run
  first: boolean
  openImage: (r: Row) => void
}) {
  const [expanded, setExpanded] = useState(first)
  const primary = g.rows.find((r) => r.status === g.status)!
  const [width, setWidth] = useState(primary.width)
  const row = g.rows.find((r) => r.width === width) ?? primary
  const how = row.steps ?? run.plan.checks.find((c) => c.id === row.check)?.instructions ?? []
  return (
    <article class={`finding ${expanded ? "expanded" : ""}`}>
      <button class="finding-title" aria-expanded={expanded} onClick={() => setExpanded(!expanded)}>
        <Mark value={g.status} />
        <span class="finding-name">{primary.title}</span>
        <span class="finding-tail">
          {g.rows.some((r) => r.evidence) && <Icon name="image" size={16} />}
          {g.rows.length > 1 ? g.rows.length + " widths" : row.width + " px"}
          <Icon name={expanded ? "down" : "right"} size={16} />
        </span>
      </button>
      {expanded && (
        <div class="finding-detail">
          {g.rows.length > 1 && (
            <div class="row wrap viewports">
              {g.rows.map((r) => (
                <button
                  key={r.width}
                  class={"tiny " + (r.width === row.width ? "selected" : "")}
                  aria-pressed={r.width === row.width}
                  onClick={() => setWidth(r.width)}
                >
                  <Icon name={r.width < 600 ? "phone" : "screen"} size={14} />
                  {r.width} px <span class={`dot ${r.status}`} />
                </button>
              ))}
            </div>
          )}
          <div class={"facts " + (row.evidence ? "with-image" : "")}>
            <div>
              <div class="metric">
                <label>Expected</label>
                <p>{row.expected}</p>
              </div>
              <div class="metric">
                <label>
                  Observed <span class={`ink ${row.status}`}>· {statuses[row.status]}</span>
                </label>
                <p>{row.actual}</p>
              </div>
              {row.advice && (
                <div class="metric">
                  <label>Next step</label>
                  <p>{row.advice}</p>
                </div>
              )}
              {!!how.length && (
                <details class="how">
                  <summary>Reproduction steps</summary>
                  <ol>
                    {how.map((t) => (
                      <li key={t}>{t}</li>
                    ))}
                  </ol>
                </details>
              )}
            </div>
            {row.evidence && (
              <button
                class="preview"
                onClick={() => openImage(row)}
                aria-label={"View screenshot for " + row.title + " at " + row.width + " px"}
              >
                <div class="preview-canvas">
                  <img
                    src={`/api/runs/${run.id}/${row.evidence}`}
                    alt={row.title + " at " + row.width + " px"}
                  />
                </div>
                <span>
                  <Icon name="expand" size={14} /> View screenshot
                </span>
              </button>
            )}
          </div>
        </div>
      )}
    </article>
  )
}
function Results({ r }: { r: Run }) {
  const [filter, setFilter] = useState<"all" | Outcome>("all")
  const [image, setImage] = useState<Row>()
  const all = groups(r)
  const filtered = all.filter((g) => filter === "all" || g.status === filter)
  const gaps = [...r.plan.coverageGaps, ...(r.ended ? r.coverage.missing : [])]
  return (
    <div class="results">
      {!!gaps.length && (
        <Notice kind="warn">
          <b>Coverage gaps</b>
          <div>{gaps.join(" · ")}</div>
        </Notice>
      )}
      <div class="row wrap filters">
        {(["all", ...rank] as const).map((f) => {
          const n = f === "all" ? all.length : all.filter((g) => g.status === f).length
          return n > 0 ? (
            <button
              key={f}
              onClick={() => setFilter(f)}
              class={"tiny " + (filter === f ? "selected" : "")}
              aria-pressed={f === filter}
            >
              {f !== "all" && <span class={"dot " + f} />}
              {f === "all" ? "All checks" : statuses[f]} <span class="number">{n}</span>
            </button>
          ) : null
        })}
      </div>
      {filtered.length > 0 ? (
        <div class="findings">
          {filtered.map((g, i) => (
            <Evidence
              key={(r.ended ? "done" : "live") + filter + "/" + g.name}
              first={i === 0}
              g={g}
              run={r}
              openImage={setImage}
            />
          ))}
        </div>
      ) : (
        <p class="placeholder">
          {r.ended
            ? "No observations were recorded. Check the timeline."
            : "Waiting for the first checkpoint…"}
        </p>
      )}
      {Object.entries(r.notes).map(([role, text]) => (
        <Notice key={role}>
          <b>Pi {role} · suggestion</b>
          <p>{text}</p>
        </Notice>
      ))}
      {image && (
        <Modal wide title={image.title + " · " + image.width + " px"} onClose={() => setImage(undefined)}>
          <div class="lightbox">
            <img src={`/api/runs/${r.id}/${image.evidence}`} alt={image.title} />
          </div>
        </Modal>
      )}
    </div>
  )
}
function Menu({ run, open, remove }: { run: Run; open: Open; remove: () => void }) {
  const ref = useRef<HTMLDetailsElement>(null)
  useEffect(() => {
    const close = (e: Event) => {
      if (ref.current && !ref.current.contains(e.target as Node)) ref.current.open = false
    }
    const esc = (e: KeyboardEvent) => {
      if (e.key === "Escape" && ref.current) ref.current.open = false
    }
    document.addEventListener("click", close)
    document.addEventListener("keydown", esc)
    return () => {
      document.removeEventListener("click", close)
      document.removeEventListener("keydown", esc)
    }
  }, [])
  const path = "/api/runs/" + run.id + "/"
  return (
    <details class="menu" ref={ref}>
      <summary class="btn icon" aria-label="Run options">
        <Icon name="more" size={20} />
      </summary>
      <div
        class="pop"
        onClick={() => {
          ref.current!.open = false
        }}
      >
        <button onClick={() => open({ input: run.plan.request })}>
          <Icon name="edit" />
          Edit request
        </button>
        {run.ended && (
          <button onClick={() => open({ previous: run.id, name: "" })}>
            <Icon name="save" />
            Save as test
          </button>
        )}
        <a href={path + "report.html"} download>
          <Icon name="export" />
          HTML report
        </a>
        <a href={path + "result.json"} download>
          <Icon name="file" />
          Result JSON
        </a>
        {run.ended && (
          <button class="danger" onClick={remove}>
            <Icon name="trash" />
            Delete run
          </button>
        )}
      </div>
    </details>
  )
}
function ExportDialog({ run, close }: { run: Run; close: () => void }) {
  const [images, setImages] = useState(false)
  const [markdown, setMarkdown] = useState("")
  const [copied, setCopied] = useState(false)
  const [error, setError] = useState("")
  const base = "/api/runs/" + run.id + "/"
  const shots = new Set(run.rows.map((row) => row.evidence).filter(Boolean)).size
  useEffect(() => {
    const controller = new AbortController()
    void fetch(base + "brief.md", { signal: controller.signal })
      .then(async (res) => {
        if (!res.ok) throw new Error()
        setMarkdown(await res.text())
      })
      .catch(() => {
        if (!controller.signal.aborted)
          setError("The brief could not be loaded. Refresh this page and try again.")
      })
    return () => controller.abort()
  }, [base])
  async function copy() {
    try {
      await navigator.clipboard.writeText(markdown)
      setError("")
      setCopied(true)
    } catch {
      setError(
        "Clipboard access was unavailable. Open the preview to select the text, or download the Markdown file.",
      )
    }
  }
  return (
    <Modal title="Export for agents" onClose={close}>
      <div class="modal-body">
        <p>
          Use the brief to draft tickets or slides. Each finding includes the observed behavior, expected
          result and evidence references across widths.
        </p>
        <div class="row wrap">
          <button class="btn" disabled={!markdown} onClick={copy}>
            <Icon name={copied ? "ok" : "copy"} />
            {copied ? "Copied" : "Copy Markdown"}
          </button>
          <a class="btn" download href={base + "brief.md"}>
            <Icon name="file" />
            Brief .md
          </a>
          <a class="btn" download href={base + "findings.json"}>
            <Icon name="list" />
            Findings .json
          </a>
        </div>
        {error && <Notice kind="error">{error}</Notice>}
        <details class="advanced export-preview">
          <summary>Preview the Markdown brief</summary>
          <pre tabIndex={0}>{markdown || "Loading…"}</pre>
        </details>
        <div>
          <h3>Portable bundle</h3>
          <p class="muted">
            Includes Markdown, structured findings and a JSON Schema. Review all files for private information
            before sharing.
          </p>
        </div>
        {shots > 0 && (
          <label class="checkbox">
            <input type="checkbox" checked={images} onChange={(e) => setImages(e.currentTarget.checked)} />
            Include {shots} local screenshot{shots === 1 ? "" : "s"}
          </label>
        )}
        <div class="footer">
          <button class="btn ghost" onClick={close}>
            Close
          </button>
          <a class="btn primary" download href={base + (images ? "evidence.zip" : "handoff.zip")}>
            <Icon name="export" />
            Download ZIP
          </a>
        </div>
      </div>
    </Modal>
  )
}

function Detail({
  r,
  refresh,
  open,
  select,
}: {
  r: Run
  refresh: Refresh
  open: Open
  select: (id?: string) => void
}) {
  const [tab, setTab] = useState("Checks")
  const [error, setError] = useState("")
  const [origin, setOrigin] = useState("")
  const [remove, setRemove] = useState(false)
  const [exporting, setExporting] = useState(false)
  const active = r.verdict === "running"
  const slices = groups(r)
  const problem = slices.filter((g) => g.status === "fail").length
  useEffect(() => {
    if (!active) {
      setOrigin("")
      return
    }
    const get = () =>
      api("runs/" + r.id + "/pending")
        .then((d) => setOrigin(d.origin || ""))
        .catch(() => {})
    get()
    const t = setInterval(get, 1500)
    return () => clearInterval(t)
  }, [active, r.id])
  const act = async (type: string) => {
    try {
      await api(type, type === "allow-origin" ? { origin, id: r.id } : { id: r.id })
      if (type === "remove") {
        select()
        setRemove(false)
      }
      if (type === "allow-origin") setOrigin("")
      await refresh()
    } catch (e) {
      setError(message(e))
    }
  }
  return (
    <section class="detail">
      <div class="report-header">
        <div class="row spread">
          <div class="row wrap statusline">
            <Badge value={r.verdict} />
            <span class="muted">{displayDate(r.started)}</span>
          </div>
          <div class="row actions">
            {active ? (
              <button class="btn danger" onClick={() => act("cancel")}>
                <Icon name="stop" />
                Cancel
              </button>
            ) : (
              <button class="btn" onClick={() => open({ previous: r.id })}>
                <Icon name="refresh" size={15} />
                Run again
              </button>
            )}
            {r.ended && (
              <button
                class="btn agent-export"
                aria-label="Export for agents"
                title="Export for agents"
                onClick={() => setExporting(true)}
              >
                <Icon name="export" size={16} />
                <span>Export</span>
              </button>
            )}
            <Menu run={r} open={open} remove={() => setRemove(true)} />
          </div>
        </div>
        <h1>{r.plan.goal}</h1>
        <div class="row metadata wrap">
          <span>
            <Icon name="globe" size={15} />
            {targetLabel(r.plan.target)}
          </span>
          <span>
            <Icon name="screen" size={15} />
            {r.plan.widths.join(" / ")} px
          </span>
          {r.browser && <span>Chrome {r.browser.split(".")[0]}</span>}
          <span>
            <Icon name="time" size={14} />
            {duration(r)}
          </span>
        </div>
        <div class="scoreline">
          <div class="row spread">
            <span class="score-title">
              {problem > 0
                ? `${problem} failed check${problem === 1 ? "" : "s"}`
                : r.verdict === "pass"
                  ? "All checks passed"
                  : statuses[r.verdict]}
            </span>
            <span>
              {r.coverage.reached} / {r.coverage.required} observations
            </span>
          </div>
          <div class="bar" aria-hidden="true">
            {rank.map((status) => {
              const n = r.rows.filter(
                (row) =>
                  row.status !== "inconclusive" &&
                  row.status === status &&
                  r.plan.checks.some((c) => c.id === row.check && c.required.includes(row.id)),
              ).length
              return n ? <i key={status} style={{ flex: n }} class={status} /> : null
            })}
            {r.coverage.missing.length > 0 && (
              <i style={{ flex: r.coverage.missing.length }} class="missing" />
            )}
          </div>
        </div>
        {r.previous && (
          <button class="link previous" onClick={() => select(r.previous)}>
            View original run <Icon name="arrow" size={14} />
          </button>
        )}
        {active && (
          <div role="status" class="live">
            <Mark value="running" />
            {r.events.at(-1)?.text}
          </div>
        )}
        {origin && (
          <Notice kind="warn">
            Approve this HTTPS origin for this run only if you recognize it. <strong>{origin}</strong>
            <button class="btn small" onClick={() => act("allow-origin")}>
              Allow this origin once
            </button>
          </Notice>
        )}
        {error && <Notice kind="error">{error}</Notice>}
      </div>
      <div class="tabs" role="group" aria-label="Report sections">
        {["Checks", "Timeline", "Plan"].map((t) => (
          <button
            key={t}
            class={tab === t ? "current" : ""}
            aria-pressed={tab === t}
            onClick={() => setTab(t)}
          >
            {t}
          </button>
        ))}
      </div>
      {tab === "Checks" ? (
        <Results r={r} />
      ) : tab === "Plan" ? (
        <div class="tab-body">
          <PlanInfo p={r.plan} />
        </div>
      ) : (
        <ol class="timeline">
          {r.events.map((e, i) => (
            <li key={i} class={e.kind}>
              <time>+{((e.at - Date.parse(r.started)) / 1000).toFixed(1)}s</time>
              <div>{e.text}</div>
            </li>
          ))}
        </ol>
      )}
      {exporting && <ExportDialog run={r} close={() => setExporting(false)} />}
      {remove && (
        <Modal title="Delete this run?" onClose={() => setRemove(false)}>
          <div class="modal-body">
            <p>The local report and all its evidence will be removed. Saved tests are kept.</p>
            <div class="footer">
              <button class="btn" onClick={() => setRemove(false)}>
                Keep run
              </button>
              <button class="btn danger" onClick={() => act("remove")}>
                Delete permanently
              </button>
            </div>
          </div>
        </Modal>
      )}
    </section>
  )
}
function RunList({ runs, id, select }: { runs: Listing[]; id?: string; select: (id: string) => void }) {
  const [query, setQuery] = useState("")
  const list = runs.filter((r) =>
    (r.target + " " + r.goal + " " + statuses[r.verdict]).toLowerCase().includes(query.toLowerCase()),
  )
  return (
    <aside>
      <div class="row spread">
        <h2>Run history</h2>
        <span class="count">{runs.length}</span>
      </div>
      <label class="search">
        <Icon name="find" size={16} />
        <input
          aria-label="Search runs"
          placeholder="Search runs"
          value={query}
          onInput={(e) => setQuery(e.currentTarget.value)}
        />
      </label>
      <div class="run-items">
        {list.map((r) => (
          <button
            key={r.id}
            onClick={() => select(r.id)}
            class={"item " + (id === r.id ? "active" : "")}
            aria-current={id === r.id}
          >
            <div class="row spread">
              <span class="row">
                <Mark value={r.verdict} />
                {targetLabel(r.target)}
              </span>
              <time>{displayDate(r.started)}</time>
            </div>
            <div class="goal">{r.goal}</div>
            <div class="item-info">
              {statuses[r.verdict]}
              <span>·</span>
              {r.coverage.reached}/{r.coverage.required} observations
            </div>
          </button>
        ))}
        {!list.length && <p class="placeholder">No runs match that search.</p>}
      </div>
    </aside>
  )
}
export function Runs({
  data,
  selected,
  select,
  open,
  refresh,
}: {
  data: Catalog
  selected?: string
  select: (id?: string) => void
  open: Open
  refresh: Refresh
}) {
  const id = selected || data.active || data.runs[0]?.id
  const [run, setRun] = useState<Run>()
  const [error, setError] = useState("")
  const [list, setList] = useState(false)
  useEffect(() => {
    if (!id) return
    let stale = false
    let stream: EventSource | undefined
    setError("")
    api<Run>("runs/" + id)
      .then((snapshot) => {
        if (stale) return
        setRun(snapshot)
        if (snapshot.verdict !== "running") return
        stream = new EventSource(`/api/runs/${id}/events`)
        stream.onmessage = (e) => {
          if (stale) return
          const next = JSON.parse(e.data) as Run
          setRun(next)
          if (next.ended) {
            stream?.close()
            void refresh()
          }
        }
        stream.onerror = () => {
          if (!stale) void refresh()
        }
      })
      .catch((e) => {
        if (!stale) setError(message(e))
      })
    return () => {
      stale = true
      stream?.close()
    }
  }, [id])
  if (!id)
    return (
      <div class="empty">
        <img height="50" width="50" src="/mark.svg" alt="" />
        <h1>What should we test?</h1>
        <p>Enter a URL or choose an environment. Preview a plan, then follow each check as it runs.</p>
        <div class="row wrap">
          <button class="btn primary" onClick={() => open({})}>
            <Icon name="plus" />
            New test
          </button>
          <button class="btn" onClick={() => open({ input: data.exampleRequest })}>
            Try the offline example
          </button>
        </div>
      </div>
    )
  return (
    <div class={"workspace " + (list ? "show-list" : "")}>
      <button class="link mobile-switch" onClick={() => setList(!list)}>
        <Icon name="back" size={15} />
        {list ? "Back to result" : "Run history"}
      </button>
      <RunList
        runs={data.runs}
        id={id}
        select={(id) => {
          select(id)
          setList(false)
        }}
      />
      {error ? (
        <div class="detail tab-body">
          <Notice kind="error">{error}</Notice>
          <button class="link" onClick={() => select()}>
            Latest run
          </button>
        </div>
      ) : run && run.id === id ? (
        <Detail key={id} r={run} open={open} refresh={refresh} select={select} />
      ) : (
        <div class="detail placeholder">Loading report…</div>
      )}
    </div>
  )
}
