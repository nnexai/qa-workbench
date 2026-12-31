import { fork } from "node:child_process"
import { randomUUID } from "node:crypto"
import {
  appendFileSync,
  existsSync,
  linkSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs"
import { join } from "node:path"
import { setTimeout as delay } from "node:timers/promises"
import { getMarker } from "./marker.ts"
import { collections, organize, storeTest } from "./collections.ts"
import {
  hasCase,
  dataDir,
  getRun,
  read,
  root,
  runDir,
  runPath,
  write,
  withLocalEdit,
  withRunEdit,
} from "./local.ts"
import { InputError, type CollectionItem, type Listing, type Message, type Plan, type Run } from "./model.ts"
import { attachWordingNote } from "./review.ts"
import { baseline, reusableSteps } from "./insights.ts"
import { canSaveAgentPlan, completeReadings, hasFailureOnlyCheck, probes, wordingChoices } from "./scopes.ts"
import { measures } from "./metrics.ts"
import { interruption } from "./interruption.ts"
import { runtimeVersion } from "./meter.ts"
import { startDraft, restoreDraft, preparedFiles } from "./scratch.ts"
import { resolvePlan, revision, plan, frozen, inputsFor } from "./plan.ts"
import { coverage, outcome, summary } from "./results.ts"
import { report } from "./report.ts"
import { saveHandoff } from "./handoff.ts"

const lock = join(dataDir, "active.json")
function persist(r: Run) {
  r.coverage = coverage(r)
  write(join(runPath(r.id), "run.json"), r)
  write(join(runPath(r.id), "summary.json"), summary(r))
}
function finalizeReports(r: Run) {
  writeFileSync(join(runPath(r.id), "report.html"), report(r), { mode: 0o600 })
  saveHandoff(r)
  write(join(runPath(r.id), "metrics.json"), measures(r))
}
export function active(): string | undefined {
  if (!existsSync(lock)) return
  let info
  try {
    info = read(lock)
  } catch {
    return
  }
  if (typeof info.pid !== "number" || info.pid <= 0) throw new InputError("The local run lock is invalid.")
  try {
    process.kill(info.pid, 0)
    return info.id
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== "ESRCH") return info.id
    // The web UI and a CLI follower may discover a dead owner together.
    // Only one can append the terminal event and publish the reports.
    const orphan = info.id
    return withLocalEdit(
      lock,
      "a stopped run",
      () => {
        if (!existsSync(lock)) return
        const current = read(lock)
        if (current.id !== orphan) return current.id
        if (existsSync(join(runPath(orphan), "run.json"))) {
          const r = getRun(orphan)
          if (r.verdict === "running") {
            const event = {
              at: Date.now(),
              text: "Run interrupted. The result is incomplete.",
              kind: "warning" as const,
            }
            r.events.push(event)
            appendFileSync(
              join(runPath(r.id), "events.jsonl"),
              JSON.stringify({ type: "event", event }) + "\n",
              {
                mode: 0o600,
              },
            )
            r.stopReason = "interrupted"
            r.verdict = outcome(r, false)
            r.ended = new Date().toISOString()
            persist(r)
            finalizeReports(r)
          }
        }
        if (existsSync(lock) && read(lock).id === orphan) rmSync(lock, { force: true })
      },
      () => orphan,
    )
  }
}
function acquire(id: string) {
  if (active()) throw new InputError("A run is already in progress. Wait for it or cancel it first.")
  const tmp = join(dataDir, id + ".lock")
  write(tmp, { id, pid: process.pid })
  try {
    linkSync(tmp, lock)
  } catch {
    throw new InputError("Another run is starting.")
  } finally {
    rmSync(tmp, { force: true })
  }
}
function release(id: string) {
  if (existsSync(lock) && read(lock).id === id) rmSync(lock, { force: true })
}
export function cancel(id: string) {
  if (active() !== id) throw new InputError("This run is no longer active.")
  write(join(runPath(id), "cancel.json"), true)
}
export function history(): Listing[] {
  active()
  return recordedHistory()
}
// A readiness preview only reads existing results. It must not claim a
// stopped worker's lock or write the terminal event for an interrupted run.
export function recordedHistory(ids = readdirSync(runDir)): Listing[] {
  const listings: Listing[] = []
  for (const id of ids) {
    try {
      const file = join(runPath(id), "summary.json")
      if (!existsSync(file)) continue
      const item: Listing = read(file)
      listings.push(item)
      if (item.ended) {
        const mark = getMarker(id)
        if (mark) item.mark = mark
      }
      // Older reports kept these values only in their metrics. Reading
      // that compact file avoids loading full run transcripts or rewriting them.
      if (item.ended && (!item.mode || (item.verdict === "review" && !item.behavior))) {
        const { mode, durationMs, behavior } = read(join(runPath(id), "metrics.json"))
        if (
          item.verdict === "review" &&
          behavior === "pass" &&
          item.coverage?.required &&
          !item.coverage.missing.length
        )
          item.behavior = "pass"
        if (["agent", "recording", "retest", "checks"].includes(mode)) item.mode = mode
        if (Number.isFinite(durationMs) && durationMs >= 0) item.durationMs = durationMs
      }
    } catch {
      /* An incomplete or unrelated directory does not hide other reports. */
    }
  }
  return listings.sort((a, b) => b.started.localeCompare(a.started))
}
export function removeRun(id: string) {
  withRunEdit(id, () => {
    if (active() === id) throw new InputError("Cancel the active run before removing its data.")
    organize({ run: id }, [])
    rmSync(runPath(id), { recursive: true, force: true })
  })
}
export function replay(id: string, fresh = false): Plan {
  const prior = getRun(id)
  const p = prior.plan
  inputsFor(p)
  const resolved = resolvePlan(p)
  if (p.revision !== revision(resolved, p.checks, p))
    throw new InputError("The environment or recipe changed since this run. Review a new plan.")
  if (p.agent) {
    const retestFrom = !fresh && reusableSteps(prior, p, resolved.profile.agentWritePaths) ? id : undefined
    const next = { ...p, previewUsage: undefined, retestFrom }
    restoreDraft(next, id)
    return next
  }
  return {
    ...p,
    models: {},
    source: "explicit",
    request: { ...p.request, usePi: false },
    warnings: p.warnings.filter((w) => !w.startsWith("Configured roles")),
  }
}
export type PromoteOptions = { width?: number; accepted?: string[]; agent?: boolean }
export async function promote(id: string, name: string, options: PromoteOptions = {}) {
  const { plan: next, prepared } = await preparePromotion(id, name, options)
  return storeTest([name, frozen(next), next.revision, prepared], undefined, { run: id })
}
/** Everything that decides what would be saved. Writes nothing. */
export async function preparePromotion(
  id: string,
  name: string,
  options: PromoteOptions = {},
): Promise<{ plan: Plan; prepared?: Record<string, string> }> {
  const { width, accepted = [], agent } = options
  const run = getRun(id)
  const readings = probes(run.plan)
  const sourceOnly = !run.plan.widths.length && readings.length > 0
  if (
    !run.ended ||
    run.verdict === "cancelled" ||
    interruption(run) ||
    !run.plan.agent ||
    (!sourceOnly && !agent && !run.recordings)
  )
    throw new InputError("Choose a completed agent run with recorded measurements.")
  if (!completeReadings(run))
    throw new InputError("Verify all independent checks before saving a regression.")
  if (sourceOnly && width !== undefined) throw new InputError("This test has no browser width.")
  if (run.plan.coverageGaps.length)
    throw new InputError("Resolve the coverage gaps before saving this plan as a regression.")
  if (hasCase(name)) throw new InputError("That test name is already in use.")
  if (agent) {
    if (width !== undefined || accepted.length)
      throw new InputError(
        "An agent plan uses all original widths. Choose a recording to accept wording or select one width.",
      )
    if (!canSaveAgentPlan(run))
      throw new InputError("Choose a fully measured browser run without a submission or temporary data.")
    // Validate the same scope as a fresh replay. Only the original planner's
    // files belong in a saved plan, never the executor's scratch or answers.
    const next = replay(id, true)
    return { plan: next, prepared: preparedFiles(next) }
  }
  const widthKey = width ?? Number(Object.keys(run.recordings ?? {})[0])
  const recording = sourceOnly ? undefined : run.recordings?.[widthKey]
  if (!sourceOnly && !recording) throw new InputError("No complete recording at this width.")
  if (recording && hasFailureOnlyCheck(recording))
    throw new InputError(
      "This recording captured an error without a success check. Save the agent plan with --agent to verify a fix.",
    )
  if (accepted.length) {
    if (!recording || !width || new Set(accepted).size !== accepted.length)
      throw new InputError("Choose one screen width and select each wording check once.")
    const choices = wordingChoices(run, width)
    recording.acceptedWording = accepted.map((id) => {
      const observed = choices.filter((c) => c.id === id)
      if (observed.length !== 1)
        throw new InputError("Choose a public wording check awaiting review at this width.")
      return { id, width, quote: observed[0]!.quote }
    })
  }
  const p = run.plan
  inputsFor(p)
  if (p.revision !== revision(resolvePlan(p), p.checks, p))
    throw new InputError("The environment changed. Check a fresh run before saving this recording.")
  const next = await plan({
    target: p.target,
    responseOnly: p.request.responseOnly,
    goal: p.goal,
    recording,
    probes: readings.length ? readings : undefined,
    readPaths: p.request.readPaths,
    widths: sourceOnly ? undefined : [widthKey],
    screenshots: p.screenshots,
    account: p.account,
    fixture: p.fixture,
    environmentData: p.request.environmentData,
    skills: p.skills,
    allowSimulation: p.request.allowSimulation,
    availableData: p.availableData ?? [],
    usePi: false,
  })
  return { plan: next }
}
export type Options = {
  allowCommit?: boolean
  allowSimulation?: boolean
  // An explicit null means no exact prior attempt, even if a similar goal ran.
  previous?: string | null
  saved?: string
  collections?: string[]
  onChange?: (r: Run) => void
  onEvent?: (id: string, m: Message) => void
  timeoutMs?: number
}
export function timeoutFor(plan: Plan) {
  const reads =
    (plan.skills?.length ?? 0) * 60000 +
    plan.checks.reduce(
      // An API comparison reads its endpoint twice at every width.
      (n, c) => n + (c.sources?.length ?? 0) * (c.scope === "run" ? 1 : 2 * plan.widths.length),
      0,
    ) *
      10_000
  if (plan.agent)
    return Math.min(
      4 * 60 * 60 * 1000,
      reads +
        (plan.widths.length ? (480_000 + 45_000 * (plan.maxSteps ?? 200)) * plan.widths.length : 480_000),
    )
  const { recording } = plan.request
  return Math.min(
    1_200_000,
    reads +
      (recording?.waitMs ? recording.waitMs * recording.checkpoints.length * plan.widths.length : 0) +
      (plan.effect === "commit" ? 150000 : 60000) +
      plan.widths.length * plan.checks.length * 30000 +
      Object.keys(plan.models).length * 120000,
  )
}
export function start(plan: Plan, opts: Options = {}) {
  const submitting = plan.checks.some((check) => check.effect === "commit")
  if (plan.pendingSimulation && (!opts.allowSimulation || submitting))
    throw new InputError(
      "The plan needs simulated setup. Review the skill and allow simulation for this test or use --allow-simulation.",
    )
  if (
    submitting !== (plan.effect === "commit") ||
    (submitting && (plan.widths.length !== 1 || plan.checks.length !== 1 || !!plan.retestFrom))
  )
    throw new InputError("A submission must run alone at one width without replaying recorded actions.")
  if (submitting && !opts.allowCommit)
    throw new InputError("This plan submits a transaction. Authorize this one execution explicitly.")
  if (plan.revision !== revision(resolvePlan(plan), plan.checks, plan))
    throw new InputError("Environment changed. Refresh the plan first.")
  const inputs = inputsFor(plan)
  const id = randomUUID()
  acquire(id)
  const dir = runPath(id)
  const r: Run = {
    id,
    plan: plan.pendingSimulation
      ? { ...plan, pendingSimulation: undefined, request: { ...plan.request, allowSimulation: true } }
      : plan,
    previous: opts.previous ?? undefined,
    started: new Date().toISOString(),
    verdict: "running",
    events: [],
    rows: [],
    notes: {},
    coverage: { reached: 0, required: 0, missing: [] },
  }
  const update = (m: Message) => {
    if (m.type === "span") (r.trace ??= []).push(m.span)
    if (m.type === "skill") (r.skills ??= []).push(m.result)
    if (m.type === "host") {
      const skill = r.skills?.find((s) => s.name === m.name)
      if (skill) (skill.hostVisits ??= []).push(m.visit)
    }
    if (m.type === "data") {
      if (!r.dataUsed?.includes(m.name)) (r.dataUsed ??= []).push(m.name)
      r.dataRevision = m.revision
    }
    if (m.type === "recording") (r.recordings ??= {})[m.width] = m.recording
    if (m.type === "activity") (r.activity ??= []).push(m.activity)
    if (m.type === "scratch") r.scratch = m.files
    if (m.type === "event") r.events.push(m.event)
    if (m.type === "browser") r.browser = m.version
    if (m.type === "note") r.notes[m.role] = m.text
    if (m.type === "row") r.rows.push(m.row)
    if (m.type === "wording") attachWordingNote(r.rows, m.note)
    appendFileSync(join(dir, "events.jsonl"), JSON.stringify(m) + "\n", { mode: 0o600 })
    persist(r)
    opts.onChange?.(r)
    opts.onEvent?.(id, m)
  }
  const log = (text: string, warning = false) =>
    update({ type: "event", event: { at: Date.now(), kind: warning ? "warning" : "system", text } })
  let child
  try {
    // A selected release can share a test with other releases. Only an
    // explicit replay should pull comparison evidence from another collection.
    const scope =
      opts.previous === undefined && opts.collections?.length
        ? new Set(
            collections()
              .filter((group) => opts.collections!.includes(group.id))
              .flatMap((group) => group.runs),
          )
        : undefined
    const recent = history()
    r.saved =
      opts.saved ?? (opts.previous ? recent.find((item) => item.id === opts.previous)?.saved : undefined)
    if (opts.previous !== null)
      r.baseline = baseline(
        plan,
        recent.filter(
          (item) =>
            (!scope || scope.has(item.id)) &&
            (!r.saved || !item.saved || r.saved === item.saved || item.id === opts.previous),
        ),
        opts.previous,
      )
    const source: CollectionItem | undefined = opts.previous
      ? { run: opts.previous }
      : opts.saved
        ? { test: opts.saved }
        : undefined
    organize({ run: id }, opts.collections, source)
    mkdirSync(dir, { mode: 0o700 })
    r.version = runtimeVersion()
    const draft = startDraft(id, plan)
    for (const item of [
      ...draft.activity.map((activity) => ({
        at: activity.at,
        msg: { type: "activity" as const, activity },
      })),
      ...draft.trace.map((span) => ({ at: span.at + span.ms, msg: { type: "span" as const, span } })),
    ].sort((a, b) => a.at - b.at))
      update(item.msg)
    log(plan.widths.length ? "Started the browser worker." : "Started independent checks without a browser.")
    child = fork(join(root, "src/worker.ts"), [], {
      cwd: root,
      stdio: ["ignore", "ignore", "ignore", "ipc"],
      execArgv: [],
    })
  } catch (e) {
    release(id)
    if (existsSync(dir) && !existsSync(join(dir, "summary.json"))) organize({ run: id }, [])
    throw e
  }
  let finished = false,
    cancelled = false,
    stopping = false,
    kill: NodeJS.Timeout | undefined
  const stop = (user = true) => {
    if (stopping || child.exitCode !== null) return
    stopping = true
    cancelled = user
    log(
      user
        ? "Cancellation requested. No further checks will start."
        : "Time budget exhausted. No retry was attempted.",
      true,
    )
    child.kill("SIGTERM")
    kill = setTimeout(() => child.kill("SIGKILL"), 4000)
  }
  const timeout = setTimeout(() => stop(false), opts.timeoutMs ?? timeoutFor(plan))
  const poll = setInterval(() => {
    if (existsSync(join(dir, "cancel.json"))) stop()
  }, 250)
  const done = new Promise<Run>((resolveRun, reject) => {
    child.on("message", (m: Message) => {
      if (m.type === "finished") finished = true
      else update(m)
    })
    child.on("error", () => {
      log("The worker could not start.", true)
    })
    child.once("close", (status) => {
      clearTimeout(timeout)
      clearInterval(poll)
      clearTimeout(kill)
      try {
        const complete = finished && status === 0 && !stopping
        if (!complete && !cancelled) r.stopReason = stopping ? "timeout" : "worker"
        if (!complete && !stopping) log("Worker ended before completing the plan.", true)
        r.ended = new Date().toISOString()
        r.verdict = outcome(r, complete, cancelled)
        log(`Run ended · ${r.verdict}`)
        finalizeReports(r)
        resolveRun(r)
      } catch (e) {
        reject(e)
      } finally {
        release(id)
      }
    })
  })
  child.send({ id, plan: r.plan, inputs })
  return { id, done, stop }
}
export async function* changes(id: string, signal: AbortSignal) {
  const file = join(runPath(id), "run.json")
  let previous = ""
  while (!signal.aborted) {
    const stillActive = active() === id
    const data = readFileSync(file, "utf8")
    if (data !== previous) {
      previous = data
      const run = JSON.parse(data) as Run
      yield run
      if (run.verdict !== "running") return
    }
    if (!stillActive) return
    await delay(250)
  }
}
