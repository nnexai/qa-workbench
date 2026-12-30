import { useEffect, useRef, useState } from "preact/hooks"
import { DuplicateField, parseJson } from "../src/request-json.ts"
import type { Index } from "../src/verify/http.ts"
import type { Preview } from "../src/verify/plan.ts"
import type { Listing } from "../src/verify/records.ts"
import type { Progress } from "../src/verify/run.ts"
import { api, Badge, displayDate, Icon, jumpTo, message, type Refresh } from "./ui.tsx"
import { link, count, status, errorBox, Layout, Inspect, runnable } from "./verify-shared.tsx"
import { Report } from "./verify-report.tsx"
import { sidebar } from "./sidebar.ts"
import { ApprovalHint, StagingApproval, useStagingApproval } from "./staging.tsx"

export async function verifyDefaults(projects: string[]) {
  const input = { format: "qa.verify/v1", projects: projects.map((project) => ({ project })) }
  const selected = await api<Preview>("verify/plan", input)
  return start(input, selected.stamp)
}
async function start(input: unknown, expect: string, approval: { allowCommit?: true } = {}) {
  const submitted = await api<Progress>("verify/start", { input, expect, ...approval })
  location.hash = link(submitted.id)
}

function Recent({ items }: { items: Listing[] }) {
  const [more, setMore] = useState(false)
  return (
    <aside class="work-surface verify-history" tabIndex={-1} id="report-history" ref={sidebar}>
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
  const [affected, setAffected] = useState(false)
  const [challenge, setChallenge] = useState(false)
  const [investigate, setInvestigate] = useState(false)
  const [since, setSince] = useState("")
  const [title, setTitle] = useState("")
  const [selection, setSelection] = useState<{ input: unknown; plan: Preview }>()
  const approval = useStagingApproval(selection?.plan)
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
    projects: projects.map((project) => ({
      project,
      affected: affected || undefined,
      challenge: challenge || undefined,
      investigate: investigate || undefined,
      since: affected ? since.trim() || undefined : undefined,
    })),
    collections: groups,
  })
  async function preview(input: unknown, name = "") {
    approval.clear()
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
    if (!selection || busy || !approval.ready) return
    setBusy(true)
    setError("")
    try {
      await start(selection.input, selection.plan.stamp, approval.take())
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
        report.{" "}
        {!!data?.recent.length && (
          <button class="link" aria-controls="report-history" onClick={() => jumpTo("report-history")}>
            View recent reports
          </button>
        )}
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
                {runnable(selection.plan) && <StagingApproval plan={selection.plan} approval={approval} disabled={busy} />}
                <div class="verify-actions">
                  {errorBox(error)}
                  {runnable(selection.plan) && <ApprovalHint approval={approval} />}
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
                      <button class="btn primary" disabled={!runnable(selection.plan) || busy || !approval.ready} onClick={run}>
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
                  {projects.length > 0 && (
                    <div class="verify-change-option">
                      <label class="verify-option">
                        <input
                          type="checkbox"
                          checked={affected}
                          onChange={(e) => setAffected(e.currentTarget.checked)}
                        />
                        <span>
                          <b>Add checks for changed files</b>
                          <small>
                            Keep the defaults and look for changes that need wider testing. Check the
                            selection before starting.
                          </small>
                        </span>
                      </label>
                      {affected && (
                        <label class="verify-name">
                          Git base <span class="muted small">Optional · applies to each project</span>
                          <input
                            value={since}
                            maxLength={160}
                            placeholder={
                              investigate
                                ? "Use the comparison below or enter a ref"
                                : "Last commit only, or enter a ref such as HEAD~5"
                            }
                            onInput={(e) => setSince(e.currentTarget.value)}
                          />
                        </label>
                      )}
                      <label class="verify-option">
                        <input
                          type="checkbox"
                          checked={investigate}
                          onChange={(e) => setInvestigate(e.currentTarget.checked)}
                        />
                        <span>
                          <b>Find where a test started failing</b>
                          <small>
                            Compare with{" "}
                            {affected && since.trim()
                              ? "the Git base"
                              : "an earlier pass or the parent commit"}
                            . For one reproduced regression per project, check up to six intermediate commits
                            twice each.
                          </small>
                        </span>
                      </label>
                      <label class="verify-option">
                        <input
                          type="checkbox"
                          checked={challenge}
                          onChange={(e) => setChallenge(e.currentTarget.checked)}
                        />
                        <span>
                          <b>Challenge the tests</b>
                          <small>
                            Check that passing tests catch known faults. Each fault adds two modified runs and
                            one clean run in private copies.
                          </small>
                        </span>
                      </label>
                    </div>
                  )}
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

export function Verifications({ id, refresh }: { id?: string; refresh: Refresh }) {
  return id ? <Report key={id} id={id} refresh={refresh} /> : <Select />
}
