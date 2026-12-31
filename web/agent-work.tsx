import { useEffect, useState } from "preact/hooks"
import { measures, type usageTotals } from "../src/metrics.ts"
import { interruption } from "../src/interruption.ts"
import type { localUsage } from "../src/meter.ts"
import type { Role, Run } from "../src/model.ts"
import type { SavedReplay } from "../src/promote-verify.ts"
import type { Followup } from "../src/verify-intent.ts"
import { isAddress } from "../src/request.ts"
import { api, Icon, message, Modal, Notice, statuses, type Refresh } from "./ui.tsx"
import { runReport } from "./verify-shared.tsx"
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

// The server checks this again in full before it saves anything.
function canVerify({ plan, skills }: Run) {
  return (
    /^https?:/.test(plan.destination ?? "") &&
    !isAddress(plan.target) &&
    !skills?.some((s) => s.kind === "simulated") &&
    (plan.widths.length > 0 || plan.checks.every((c) => c.sources?.every((s) => s.kind === "http")))
  )
}
// A dropped connection or a cut-off reply says nothing about the outcome.
// Every deliberate refusal arrives as an ordinary error message.
const lost = (e: unknown) => e instanceof TypeError || e instanceof SyntaxError
type Unverified = { name: string; status: "not-started" | "unknown" | "lost"; reason?: string }
const unverifiedText = ({ name, status, reason }: Unverified) =>
  status === "lost"
    ? <>Workbench did not answer. <b>{name}</b> may be saved and its replay may have started. Check both before trying again.</>
    : status === "unknown"
      ? <><b>{name}</b> is saved. Its replay may have started. Check Results before running it. {reason}</>
      : <><b>{name}</b> is saved but not verified. No replay started. {reason}</>

/**
 * The state of Save and verify for a run that asked for it. This only reads
 * what the server recorded, so opening the page never starts anything.
 */
export function useFollowup({ id, ended, plan }: Run) {
  const [state, setState] = useState<{ id: string; item: Followup | null }>()
  const agent = !!plan.agent
  useEffect(() => {
    if (!agent) return
    const controller = new AbortController()
    let timer: number | undefined
    async function check() {
      let next: Followup | null | undefined
      try {
        next = await api<Followup | null>("runs/" + id + "/verify-as", undefined, controller.signal)
      } catch {
        // Keep the last known state and ask again.
      }
      if (controller.signal.aborted) return
      if (next !== undefined) setState({ id, item: next })
      if (next === undefined || (ended && next && !next.outcome)) timer = window.setTimeout(check, 1500)
    }
    void check()
    return () => {
      controller.abort()
      clearTimeout(timer)
    }
  }, [id, ended, agent])
  return state?.id === id ? state.item : null
}
/** Offer the ordinary Save action unless this run is being saved or was saved already. */
export const savable = (item: Followup | null) =>
  !item || (item.replay.status !== "working" && item.saved === false)

export function SaveAndVerify({ run, item }: { run: Run; item: Followup }) {
  const { name, saved, replay, outcome } = item
  const { status, verdict, reason } = replay
  if (status === "working")
    return (
      <Notice>
        {run.ended
          ? <>Saving <b>{name}</b> and starting its replay…</>
          : <>When this run ends, Workbench saves it as <b>{name}</b> and replays it once without a model. Any writes can happen again. Cancel the run to skip both.</>}
      </Notice>
    )
  return (
    <Notice kind={outcome && outcome !== "pass" ? "warn" : "info"}>
      {status === "running"
        ? <><b>{name}</b> is saved. Its replay is running. This is not a pass yet.</>
        : verdict
          ? <>
              This run · {statuses[run.verdict]}. Replay of <b>{name}</b> · {statuses[verdict]}.{" "}
              {outcome === "pass"
                ? "Both passed."
                : "Together · " + statuses[outcome!] + ". A passing result never replaces the other one."}
            </>
          : status === "interrupted"
            ? <><b>{name}</b> is saved. Its replay has no verified result. {reason}</>
            : saved === false
              ? <>Nothing was saved as <b>{name}</b> and no replay started. {reason}</>
              : saved
                ? unverifiedText({ name, status: status === "unknown" ? status : "not-started", reason })
                : <><b>{name}</b> may be saved and its replay may have started. Check both before trying again. {reason}</>}
      {saved !== false && (
        <span class="row wrap">
          {replay.id
            ? <a class="btn small" href={runReport(replay.id)}>Open replay report</a>
            : status === "unknown" && <a class="btn small" href="#runs">Open Results</a>}
          <a class="btn small" href={"#runs/deployment/" + run.plan.target}>Open saved tests</a>
        </span>
      )}
    </Notice>
  )
}

function UnverifiedSave({ result, target, close, back }: {
  result: Unverified
  target: string
  close: () => void
  back: () => void
}) {
  const { status } = result
  return (
    <div class="modal-body">
      <div tabIndex={-1} autoFocus>
        <Notice kind="error">{unverifiedText(result)}</Notice>
      </div>
      <div class="footer">
        {status === "lost" && <button type="button" class="btn" onClick={back}>Back to the form</button>}
        {status !== "not-started" && <a class="btn" href="#runs" onClick={close}>Open Results</a>}
        <a class="btn primary" href={"#runs/deployment/" + target} onClick={close}>Open saved tests</a>
      </div>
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
  const [busy, setBusy] = useState<"" | "save" | "verify">("")
  const [unverified, setUnverified] = useState<Unverified>()
  const verifiable = !adaptive && canVerify(run)
  // Closing the dialog early must not hide a test without a confirmed replay.
  function explainUnverified(result: Unverified) {
    setUnverified(result)
    setOpen(true)
  }
  async function submit(verify: boolean) {
    setBusy(verify ? "verify" : "save")
    setError("")
    const here = location.hash
    const payload = { name, id: run.id, ...(adaptive ? { agent: true } : { width, accepted }) }
    try {
      if (!verify) {
        await api("promote", payload)
        setSaved(name)
        await refresh()
        setOpen(false)
        return
      }
      const { verification } = await api<{ verification: SavedReplay }>("promote", { ...payload, verify })
      setSaved(name)
      void refresh().catch(() => {})
      if (verification.status === "queued") {
        setOpen(false)
        if (location.hash === here) location.hash = runReport(verification.id)
      } else explainUnverified({ name, ...verification })
    } catch (e) {
      // Never repeat the request to find out what happened to it.
      if (verify && lost(e)) explainUnverified({ name, status: "lost" })
      else setError(message(e))
    } finally {
      setBusy("")
    }
  }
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
        <small>
          Saved as {saved}
          {unverified && " · Not verified"}
        </small>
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
      {opened && unverified && (
        <Modal
          title={unverified.status === "lost" ? "Save not confirmed" : "Saved, not verified"}
          onClose={() => setOpen(false)}
        >
          <UnverifiedSave
            result={unverified}
            target={run.plan.target}
            close={() => setOpen(false)}
            back={() => setUnverified(undefined)}
          />
        </Modal>
      )}
      {opened && !unverified && (
        <Modal title="Save as regression" onClose={() => setOpen(false)}>
          <form
            class="modal-body"
            onSubmit={(e) => {
              e.preventDefault()
              // Enter uses the first submit button, which only saves.
              const { submitter } = e as unknown as SubmitEvent
              void submit(verifiable && (submitter as HTMLButtonElement | null)?.value === "verify")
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
              {verifiable &&
                " Save and verify replays only this test once in the background, without a model, and opens its report."}
            </Notice>
            {error && <Notice kind="error">{error}</Notice>}
            <div class="footer">
              <button type="button" class="btn" onClick={() => setOpen(false)}>
                Cancel
              </button>
              <button class={"btn" + (verifiable ? "" : " primary")} disabled={!!busy}>
                Save regression
              </button>
              {verifiable && (
                <button class="btn primary" value="verify" disabled={!!busy}>
                  {busy === "verify" ? "Saving and starting…" : "Save and verify"}
                </button>
              )}
            </div>
          </form>
        </Modal>
      )}
    </>
  )
}
