import { useEffect, useState } from "preact/hooks"
import { measures, type usageTotals } from "../src/metrics.ts"
import { interruption } from "../src/interruption.ts"
import type { localUsage } from "../src/meter.ts"
import type { Role, Run } from "../src/model.ts"
import { api, Icon, message, Modal, Notice, type Refresh } from "./ui.tsx"
import {
  canSaveAgentPlan,
  completeReadings,
  hasFailureOnlyCheck,
  probes,
  widthsLabel,
  wordingChoices,
} from "../src/scopes.ts"

const number = (n: number) => n.toLocaleString("en-US")
export function count(n: number, label: string, plural = label + "s") {
  return number(n) + " " + (n === 1 ? label : plural)
}
const seconds = (ms: number) => (ms / 1000).toFixed(1) + "s"
export function usageLabel(
  u: Pick<ReturnType<typeof usageTotals>, "calls" | "metered" | "priced" | "total" | "pricing"> & {
    usd?: number
  },
) {
  if (!u.calls) return "No model calls"
  const known = u.metered > 0
  const cost =
    u.usd === undefined
      ? "Cost unavailable"
      : (u.priced < u.calls ? "Partial " : "") +
        (u.pricing === "provider" ? "" : "Est. ") +
        "$" +
        u.usd.toFixed(u.usd < 0.01 ? 4 : 3)
  return (
    (known ? count(u.total, "token") + (u.metered < u.calls ? " (partial)" : "") : "Tokens unavailable") +
    " · " +
    cost
  )
}
export function RecentUsage() {
  const [data, setData] = useState<ReturnType<typeof localUsage>>()
  const [error, setError] = useState("")
  useEffect(() => {
    let active = true
    api<ReturnType<typeof localUsage>>("usage")
      .then((result) => {
        if (active) setData(result)
      })
      .catch((e) => {
        if (active) setError(message(e))
      })
    return () => {
      active = false
    }
  }, [])
  if (error) return <Notice kind="error">{error}</Notice>
  if (!data?.usage.calls) return null
  return (
    <details class="agent-note recent-usage">
      <summary>Last 30 days · {usageLabel(data.usage)}</summary>
      <p>
        Includes recorded calls in this workspace, including previews and retries. Estimates may differ from
        your bill.
      </p>
      <div class="usage-roles">
        {data.models.map(({ model, usage }) => (
          <div key={model}>
            <b>{model || "Unknown model"}</b>
            <span>{count(usage.calls, "call")}</span>
            <span>{usageLabel(usage)}</span>
          </div>
        ))}
      </div>
      <p>
        {data.usage.metered} of {data.usage.calls} calls reported tokens. {data.usage.priced} included a
        price.{data.unreadable ? " Skipped " + data.unreadable + " unreadable receipts." : ""}
      </p>
    </details>
  )
}
export function UsageDetails({ run }: { run: Run }) {
  const stats = measures(run)
  const { usage } = stats
  const partial = stats.interruption?.usageMayBeIncomplete
  if (!stats.roles.length && !partial) return null
  return (
    <details class="agent-note usage-details">
      <summary>
        {partial && !usage.calls
          ? "Model usage unavailable"
          : usageLabel(usage) + " · " + count(usage.calls, "model call")}
        {partial && usage.calls > 0 ? " · Partial" : ""}
      </summary>
      {partial && (
        <p>The run stopped unexpectedly. Totals include only model calls recorded before it stopped.</p>
      )}
      <p>
        Planning {seconds(stats.planningMs)} · Execution {seconds(stats.executionMs)} ·{" "}
        {count(stats.actions, "browser step")} · {count(stats.retries, "retry", "retries")} ·{" "}
        {count(stats.followUps, "review request")}
      </p>
      <p>
        {usage.metered ? (
          <>
            Input {number(usage.input)} · Output {number(usage.output)}
            {usage.reasoning !== undefined ? " (includes " + number(usage.reasoning) + " reasoning)" : ""} ·
            Cache reads {number(usage.cacheRead)} · Cache writes {number(usage.cacheWrite)}
          </>
        ) : (
          "The provider did not return token counts."
        )}
      </p>
      <div class="usage-roles">
        {stats.roles.map((item) => (
          <div key={item.role}>
            <b>{label(item.role)}</b>
            <span>
              {seconds(item.elapsedMs)} · {count(item.usage.calls, "call")}
            </span>
            <span>{usageLabel(item.usage)}</span>
          </div>
        ))}
      </div>
      <p>
        Usage reported for {usage.metered} of {usage.calls} calls. {usage.priced} priced. Estimates use
        catalog rates and may differ from your bill. Human time spent reviewing a preview is excluded.
      </p>
    </details>
  )
}
const roles: Role[] = ["planner", "executor", "reviewer", "reporter"]
const label = (s: string) => s[0]!.toUpperCase() + s.slice(1)
export function AgentWork({ run }: { run: Run }) {
  const files = run.scratch ?? []
  const activity = run.activity ?? []
  const [file, setFile] = useState("")
  const [data, setData] = useState("")
  const [error, setError] = useState("")
  const [filter, setFilter] = useState<Role>()
  const [copied, setCopied] = useState(false)
  const start = activity[0]?.at ?? Date.parse(run.started)
  const rows = activity.filter((a) => !filter || a.role === filter)
  useEffect(() => {
    if (!file) return
    let stale = false
    setError("")
    setData("")
    setCopied(false)
    api("runs/" + run.id + "/scratch?name=" + encodeURIComponent(file))
      .then((result) => {
        if (!stale) setData(result.content)
      })
      .catch((e) => {
        if (!stale) setError(message(e))
      })
    return () => {
      stale = true
    }
  }, [run.id, file, files.find((f) => f.name === file)?.bytes])
  return (
    <div class="tab-body agent-work">
      <div class="row spread wrap">
        <h2>Agent activity</h2>
        <span class="minor">Select a role to filter the log</span>
      </div>
      <UsageDetails run={run} />
      <div class="agent-roles">
        {roles
          .filter((role) => run.plan.models[role])
          .map((role) => {
            const events = activity.filter((a) => a.role === role)
            const model = run.plan.models[role]!
            const calls = run.trace?.filter((s) => s.kind === "model" && s.role === role).length
            const reused = run.ended && calls === 0 && events.some((e) => e.tool === "reuse")
            return (
              <button
                key={role}
                class={role === filter ? "selected" : ""}
                aria-pressed={filter === role}
                onClick={() => setFilter(role === filter ? undefined : role)}
              >
                <b>{label(role)}</b>
                <small>
                  {events.length ? count(events.length, "event") : run.ended ? "No actions" : "Waiting"}
                </small>
                {reused ? (
                  <>
                    <span>{role === "planner" ? "Saved plan" : "Recorded steps"}</span>
                    <small>No model calls</small>
                  </>
                ) : (
                  <>
                    <span title={model.model}>{model.model.split("/").at(-1)}</span>
                    <small>
                      {model.thinking} thinking
                      {calls ? " · " + count(calls, "call") : ""}
                    </small>
                  </>
                )}
              </button>
            )
          })}
      </div>
      {!!files.length && (
        <>
          <div class="row spread wrap">
            <h3>Shared files</h3>
            <span class="minor">{count(files.length, "file")} · Private to this run</span>
          </div>
          <div class="row wrap file-grid">
            {files.map((f) => (
              <button
                class={"tiny " + (/\.(py|m?js)$/.test(f.name) ? "selected" : "")}
                key={f.name}
                onClick={() => setFile(f.name)}
              >
                <Icon name="file" size={14} />
                {f.name}
              </button>
            ))}
          </div>
        </>
      )}
      {roles
        .filter((role) => run.notes[role] && (!filter || role === filter))
        .map((role) => (
          <details class="agent-note" key={role} open={!!filter}>
            <summary>{label(role)} · note</summary>
            <p>{run.notes[role]}</p>
          </details>
        ))}
      <div class="row spread wrap">
        <h3>{filter ? label(filter) + " log" : "Action log"}</h3>
        <span class="minor">{count(rows.length, "event")} · Time from first action</span>
      </div>
      <ol class="work-log">
        {rows.map((row, i) => (
          <li class={row.error ? "error" : ""} key={row.at + "-" + i}>
            <time>+{Math.max(0, (row.at - start) / 1000).toFixed(1)}s</time>
            <span>
              <b>{label(row.role)}</b> {row.width && <small>· {row.width} px</small>}
            </span>
            <div>{row.description}</div>
          </li>
        ))}
      </ol>
      {file && (
        <Modal wide title={file} onClose={() => setFile("")}>
          <div class="modal-body">
            {error && <Notice kind="error">{error}</Notice>}
            <pre class="file-preview">{data}</pre>
            <div class="footer">
              <small>Shared scratch file · Read only</small>
              <button
                class="btn"
                onClick={() =>
                  navigator.clipboard
                    .writeText(data)
                    .then(() => setCopied(true))
                    .catch(() => setError("Select the file contents to copy them."))
                }
              >
                <Icon name="copy" size={15} />
                {copied ? "Copied" : "Copy contents"}
              </button>
            </div>
          </div>
        </Modal>
      )}
    </div>
  )
}

export function Promote({ run, refresh }: { run: Run; refresh: Refresh }) {
  const recorded = Object.keys(run.recordings ?? {}).map(Number)
  const widths = recorded.filter((w) => !hasFailureOnlyCheck(run.recordings![w]!))
  const canAdapt = canSaveAgentPlan(run)
  const liveSetup = run.skills?.some((s) => s.kind === "live")
  const [width, setWidth] = useState<number | undefined>(liveSetup && canAdapt ? undefined : widths[0])
  const adaptive = !width && canAdapt
  const [accepted, setAccepted] = useState<string[]>([])
  const wording = wordingChoices(run, width)
  const reads = probes(run.plan)
  const sourceOnly = !run.plan.widths.length && !!reads.length
  const [opened, setOpen] = useState(false)
  const [name, setName] = useState("")
  const [error, setError] = useState("")
  const [saved, setSaved] = useState("")
  const [busy, setBusy] = useState(false)
  if (
    (!widths.length && !sourceOnly && !canAdapt) ||
    !run.ended ||
    run.verdict === "cancelled" ||
    interruption(run) ||
    run.plan.coverageGaps.length ||
    !completeReadings(run) ||
    run.plan.inputKeys?.length
  )
    return null
  return (
    <>
      {saved ? (
        <small>Saved as {saved}</small>
      ) : (
        <button
          class="link"
          onClick={() => {
            setAccepted([])
            setError("")
            setOpen(true)
          }}
        >
          <Icon name="save" size={14} />
          Save as regression
        </button>
      )}
      {opened && (
        <Modal title="Save as regression" onClose={() => setOpen(false)}>
          <form
            class="modal-body"
            onSubmit={async (e) => {
              e.preventDefault()
              setBusy(true)
              setError("")
              try {
                await api("promote", {
                  name,
                  id: run.id,
                  ...(adaptive ? { agent: true } : { width, accepted }),
                })
                setSaved(name)
                await refresh()
                setOpen(false)
              } catch (e) {
                setError(message(e))
              } finally {
                setBusy(false)
              }
            }}
          >
            {!sourceOnly && !!widths.length && (
              <label>
                How to repeat
                <select
                  value={width ?? "agent"}
                  onChange={(e) => {
                    setAccepted([])
                    setWidth(e.currentTarget.value === "agent" ? undefined : Number(e.currentTarget.value))
                  }}
                >
                  {widths.map((w) => (
                    <option key={w} value={w}>
                      Recording · {w} px · {run.recordings![w]!.actions.length} actions ·{" "}
                      {run.recordings![w]!.checkpoints.length} checks
                    </option>
                  ))}
                  {canAdapt && <option value="agent">Agent plan · {widthsLabel(run.plan.widths)}</option>}
                </select>
              </label>
            )}
            {adaptive && !widths.length && <strong>Agent plan · {widthsLabel(run.plan.widths)}</strong>}
            {liveSetup && (
              <p>
                {adaptive
                  ? "Each run repeats the lookup. The agent can adjust to the new results."
                  : "Each run repeats the lookup. Recorded selectors and literal expectations stay fixed. Only comparisons linked to data fields follow the new values."}
              </p>
            )}
            {recorded.length > widths.length && (
              <p>
                Some steps captured an error without reaching a success screen. An agent can check whether the
                intended outcome now works.
              </p>
            )}
            <p>
              {adaptive
                ? "Keep the original plan and prepared files. Each run uses the configured models to choose fresh steps and collect new evidence. Saving uses no model calls."
                : sourceOnly
                  ? "Repeat the same comparisons against fresh data, without a model or browser."
                  : reads.length
                    ? "Repeat the measured browser actions and independent checks without a model."
                    : "Repeat the measured browser actions and assertions without a model. Scripts, commentary and the agent's exploratory decisions are left out."}
              {run.rows.some((r) => r.quality) &&
                " To make a quality finding a required check, use Add to requirement on the finding first."}
            </p>
            <label>
              Test name
              <input
                required
                value={name}
                onInput={(e) => setName(e.currentTarget.value)}
                placeholder="title-validation"
              />
            </label>
            {wording.length > 0 && (
              <div class="wording-options">
                <strong>Accept wording for this test</strong>
                <p>
                  Optional. Save the selected phrases at {width} px. Other wording still needs review. Missing
                  text fails.
                </p>
                {wording.map((c) => (
                  <label key={c.id} class="checkbox">
                    <input
                      type="checkbox"
                      checked={accepted.includes(c.id)}
                      onChange={(e) =>
                        setAccepted(
                          e.currentTarget.checked
                            ? [...accepted, c.id]
                            : accepted.filter((id) => id !== c.id),
                        )
                      }
                    />
                    <span>
                      <strong>Accept “{c.quote}”</strong>
                      <small>
                        {c.title} · {c.expected}
                      </small>
                      {c.review && <small>Reviewer · {c.review.explanation}</small>}
                    </span>
                  </label>
                ))}
              </div>
            )}
            {!!reads.length && (
              <p class="minor">
                {count(reads.length, "independent check")} · {reads.map((r) => r.title).join(" · ")}
              </p>
            )}
            <Notice>
              The saved test will interact with the current environment. Check the first replay against this
              run before relying on it.
            </Notice>
            {error && <Notice kind="error">{error}</Notice>}
            <div class="footer">
              <button type="button" class="btn" onClick={() => setOpen(false)}>
                Cancel
              </button>
              <button class="btn primary" disabled={busy}>
                Save regression
              </button>
            </div>
          </form>
        </Modal>
      )}
    </>
  )
}
