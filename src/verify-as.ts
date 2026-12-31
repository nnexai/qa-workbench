import { csv } from "./cli-input.ts"
import { config, hasCase } from "./local.ts"
import { explain, InputError, widths, type Run } from "./model.ts"
import { resolve } from "./plan.ts"
import { promoteAndVerify, replayReceipt } from "./promote-verify.ts"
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
  const env = Object.hasOwn(config().environments, target) ? resolve(target).env : undefined
  if (!env || env.builtin || env.localOnly)
    throw new InputError("Use --verify-as with a saved website. Add one with qa env add NAME URL.")
  if (!v.requirement === !goal)
    throw new InputError("Provide one requirement, as text after the site or with --requirement FILE|-.")
  if (active()) throw new InputError("Another run is in progress. Try again when it finishes.")
}

/** Both measurements count. A failure stays a failure even if the other one was stopped. */
export function combined(verdicts: Verdict[]): Verdict {
  return verdicts.includes("fail") ? "fail" : overall(verdicts)
}

type Replay = {
  status: "finished" | "interrupted" | "not-started" | "unknown"
  id?: string
  run?: string
  verdict?: Verdict
  coverage?: { reached: number; required: number }
  reason?: string
  view?: string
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
  const known = { id, view: "#runs/report/" + id }
  try {
    const { verified, progress } = await open(id, true)
    if (!verified) return { ...known, status: "interrupted", reason: progress.error }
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
  } finally {
    signal.removeEventListener("abort", stop)
  }
}

async function remeasure(run: Run, name: string, signal: AbortSignal, say: (text: string) => void) {
  let promoted
  try {
    // A plan can measure an API alone. It then has no width to choose.
    promoted = await promoteAndVerify(run.id, name, { width: run.plan.widths[0] }, signal)
  } catch (e) {
    const replay: Replay = {
      status: "not-started",
      reason: signal.aborted ? "Stopped before the test was saved." : explain(e),
    }
    return { saved: null, replay, note: "Nothing was saved and no replay started.", next: "qa diagnose " + run.id }
  }
  const { saved, verification } = promoted
  if (verification.status !== "queued") {
    const { note, next } = replayReceipt(saved, verification)
    const replay: Replay = {
      status: verification.status,
      reason: signal.aborted ? "Stopped before the replay was confirmed." : verification.reason,
    }
    return { saved: name, replay, note, next }
  }
  say("Report " + verification.id)
  const replay = await finished(verification.id, name, signal)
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
