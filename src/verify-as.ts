import { csv } from "./cli-input.ts"
import { config, hasCase } from "./local.ts"
import { explain, InputError, widths, type Plan, type Request, type Run, type SavedCase } from "./model.ts"
import { resolve } from "./plan.ts"
import { promoteAndVerify, replayReceipt, type SavedReplay } from "./promote-verify.ts"
import { splitRequest } from "./request.ts"
import { active } from "./run.ts"
import { receipt } from "./state-cli.ts"
import { open } from "./verify/jobs.ts"
import { requestStop } from "./verify/records.ts"
import { overall, type Verification } from "./verify/result.ts"

type Verdict = Verification["verdict"]
type Flags = { "verify-as"?: string; agent?: boolean; pi?: boolean; widths?: string; requirement?: string }

// Everything else either changes what may be saved, adds a permission or
// expects a different output. A new option stays out until it is listed here.
const allowed = new Set([
  "verify-as",
  "agent",
  "pi",
  "widths",
  "requirement",
  "account",
  "fixture",
  "no-environment-data",
  "screenshots",
  "no-screenshots",
  "no-scripts",
  "no-survey",
  "steps",
  "collection",
  "json",
  "summary",
])

// A deployment check can only measure a website that has its own settings.
function savedSite(target: string) {
  const env = Object.hasOwn(config().environments, target) ? resolve(target).env : undefined
  return !!env && !env.builtin && !env.localOnly
}

const taken = "That test name already exists. Choose a new one to save and verify."

/** The web app's counterpart of checkGoal. Returns the request that may be planned. */
export function checkRequest(input: Request, name: string, values?: unknown, allowCommit?: boolean): Request {
  if (
    !input.usePi ||
    input.responseOnly ||
    input.path !== undefined ||
    input.agentPlan ||
    input.recording ||
    input.checks ||
    input.assertions ||
    input.probes
  )
    throw new InputError("Save and verify needs a new requirement for agents to test.")
  if (allowCommit) throw new InputError("Save and verify runs twice, so it cannot include a submission.")
  if (values !== undefined)
    throw new InputError("Save and verify cannot keep one-run data. Use saved test data instead.")
  if (input.allowSimulation)
    throw new InputError("A simulated setup cannot verify a website. Turn it off in Test setup to save and verify.")
  if (!savedSite(input.target))
    throw new InputError("Save and verify needs a saved website. Add this one under Environments first.")
  if (input.widths?.length !== 1) throw new InputError("Choose one browser width to save and verify.")
  if (hasCase(name)) throw new InputError(taken)
  // A stand-in cannot verify a deployment, so never offer one to the planner.
  return { ...input, allowSimulation: false }
}

/** Check the finished plan again before its first run. Only the user can drop the intent. */
export function checkPlan(p: Plan, name: string) {
  if (p.effect === "commit" || p.inputKeys?.length || p.pendingSimulation || p.coverageGaps.length)
    throw new InputError("This plan cannot be saved and verified. Edit the request, or run it once without saving.")
  if (hasCase(name)) throw new InputError(taken)
}

/** Refuse what could never be saved and verified, before a model or the site is contacted. */
export function checkGoal(args: string[], v: Flags, used: string[]) {
  const extra = used.find((option) => !allowed.has(option))
  if (extra) throw new InputError("Remove --" + extra + " to use --verify-as.")
  // The parser keeps only the last value, which could drop a requested width.
  const repeated = used.find((option, i) => used.indexOf(option) !== i)
  if (repeated) throw new InputError("Supply --" + repeated + " once.")
  if (!v.agent && !v.pi) throw new InputError("Add --agent to allow model calls with --verify-as.")
  const sizes = v.widths === undefined ? [] : csv(v.widths).map(Number)
  if (sizes.length !== 1) throw new InputError("Choose one browser width for --verify-as, such as --widths 390.")
  widths.parse(sizes)
  if (hasCase(v["verify-as"]!)) throw new InputError("That test name already exists. Choose a new one for --verify-as.")
  const { target, goal } = splitRequest(args.join(" "))
  if (!savedSite(target))
    throw new InputError("Use --verify-as with a saved website. Add one with qa env add NAME URL.")
  if (!v.requirement === !goal)
    throw new InputError("Provide one requirement, as text after the site or with --requirement FILE|-.")
  if (active()) throw new InputError("Another run is in progress. Try again when it finishes.")
}

/** Both measurements count. A failure stays a failure even if the other one was stopped. */
export function combined(verdicts: Verdict[]): Verdict {
  return verdicts.includes("fail") ? "fail" : overall(verdicts)
}

export type Replay = {
  status: "running" | "finished" | "interrupted" | "not-started" | "unknown"
  id?: string
  run?: string
  verdict?: Verdict
  coverage?: { reached: number; required: number }
  reason?: string
  view?: string
}

/** What the replay's own report says now. Only a finished report has a verdict. */
export async function readReplay(id: string, name: string, wait = false): Promise<Replay> {
  const known = { id, view: "#runs/report/" + id }
  try {
    const { verified, progress } = await open(id, wait)
    if (!verified)
      return { ...known, status: progress.ended ? "interrupted" : "running", reason: progress.error }
    const item = verified.result.items[0]
    const row = item?.rows.find((r) => r.id === name)
    return {
      ...known,
      status: "finished",
      run: row?.run,
      verdict: verified.result.verdict,
      coverage: row?.site && { reached: row.site.reached, required: row.site.required },
      reason: row?.reason ?? item?.issues[0],
    }
  } catch (e) {
    return { ...known, status: "interrupted", reason: explain(e) }
  }
}

async function finished(id: string, name: string, signal: AbortSignal): Promise<Replay> {
  const stop = () => {
    try {
      requestStop(id)
    } catch {
      /* The replay ended first. Its own verdict stands. */
    }
  }
  signal.addEventListener("abort", stop, { once: true })
  if (signal.aborted) stop()
  try {
    return await readReplay(id, name, true)
  } finally {
    signal.removeEventListener("abort", stop)
  }
}

/** Save exactly this run and start one replay, without waiting for its verdict. */
export async function promoteRun(
  run: Run,
  name: string,
  signal: AbortSignal,
): Promise<{ saved?: SavedCase; replay: SavedReplay }> {
  try {
    // A plan can measure an API alone. It then has no width to choose.
    const { saved, verification } = await promoteAndVerify(run.id, name, { width: run.plan.widths[0] }, signal)
    if (verification.status === "queued" || !signal.aborted) return { saved, replay: verification }
    return { saved, replay: { ...verification, reason: "Stopped before the replay was confirmed." } }
  } catch (e) {
    const reason = signal.aborted ? "Stopped before the test was saved." : explain(e)
    return { replay: { status: "not-started", reason } }
  }
}

async function remeasure(run: Run, name: string, signal: AbortSignal, say: (text: string) => void) {
  const { saved, replay: started } = await promoteRun(run, name, signal)
  if (started.status !== "queued") {
    const replay: Replay = started
    if (!saved)
      return { saved: null, replay, note: "Nothing was saved and no replay started.", next: "qa diagnose " + run.id }
    const { note, next } = replayReceipt(saved, started)
    return { saved: name, replay, note, next }
  }
  say("Report " + started.id)
  const replay = await finished(started.id, name, signal)
  return {
    saved: name,
    replay,
    note: replay.verdict
      ? "The separate replay without a model ended as " + replay.verdict + "."
      : "The replay has no verified result.",
    next: replay.verdict === "pass" ? "qa diagnose " + run.id : "qa verify --result " + replay.id + " --brief",
  }
}

/** Save a finished agent run, replay only that test and account for both results. */
export async function saveAndRemeasure(run: Run, name: string, say: (text: string) => void = () => {}) {
  const controller = new AbortController()
  const { signal } = controller
  const stop = () => controller.abort()
  process.once("SIGINT", stop)
  process.once("SIGTERM", stop)
  try {
    const { saved, replay, note, next } = await remeasure(run, name, signal, say)
    const outcome = combined([
      run.verdict === "running" ? "inconclusive" : run.verdict,
      replay.verdict ?? (signal.aborted ? "cancelled" : "inconclusive"),
    ])
    const [width] = run.plan.widths
    return {
      format: "qa.run-verify/v1",
      outcome,
      note: "The agent run ended as " + run.verdict + (width ? " at " + width + " px" : "") + ". " + note,
      widths: run.plan.widths,
      saved,
      run: receipt(run),
      replay,
      view: replay.view ?? "#runs/" + run.id,
      next: outcome === "pass" ? undefined : next,
    }
  } finally {
    process.off("SIGINT", stop)
    process.off("SIGTERM", stop)
  }
}
