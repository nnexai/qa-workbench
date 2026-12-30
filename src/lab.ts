import { randomUUID } from "node:crypto"
import { setTimeout as delay } from "node:timers/promises"
import { z } from "zod"
import { config, getRun, write } from "./local.ts"
import { resolvePlan } from "./plan.ts"
import { InputError, roles, roleSchema, type Run } from "./model.ts"
import { usageTotals, behaviorVerdict, type Span } from "./metrics.ts"
import { receipt } from "./meter.ts"
import { askPiWithPrompt, redact, runnerDefault } from "./pi.ts"
import {
  reviewInstructions,
  promptHash,
  evidenceSnapshot,
  evidenceFile,
  groundedOpinion,
  type EvidenceSnapshot,
} from "./lab-evidence.ts"
import { editEvaluation, readEvaluation, editFields, completed } from "./lab-store.ts"
import type { LabView, LabReview, Candidate, SecondOpinion } from "./lab-types.ts"

function options(run: Run) {
  const cfg = config()
  const { profile } = resolvePlan(run.plan, cfg)
  if (!profile.allowModels && !/^https?:\/\//i.test(run.plan.target))
    throw new InputError("Models are disabled for this environment. You can still rate the test.")
  const choices: Candidate[] = []
  for (const via of ["reviewer", "executor", "planner", "reporter"] as const) {
    const value = cfg.models[via]
    if (value) choices.push({ via, ...value })
  }
  if (!choices.length) {
    const model = runnerDefault(cfg)
    if (model) choices.push({ via: "reviewer", model, thinking: "low" })
  }
  return { profile, choices }
}

function resolveEvidence(run: Run, reviewed = readEvaluation(run).reviews.length) {
  const { profile, choices } = options(run)
  const { snapshot, frozen } = evidenceSnapshot(run, profile)
  if (!frozen && reviewed)
    throw new InputError("The original review packet is missing. Restore it before comparing reviews.")
  return { snapshot, frozen, choices }
}

export function reviewPacket(id: string) {
  const run = getRun(id)
  completed(run)
  const { snapshot } = resolveEvidence(run)
  return { hash: snapshot.hash, packet: snapshot.packet }
}

export function labView(id: string): LabView {
  const run = getRun(id)
  const { owner, ...state } = readEvaluation(run)
  const view: LabView = {
    ...state,
    format: "qa.lab/v1",
    verdict: run.verdict,
    behavior: behaviorVerdict(run.rows, run.verdict),
    choices: [],
    promptHash,
  }
  try {
    const { choices, snapshot, frozen } = resolveEvidence(run, state.reviews.length)
    view.choices = choices
    view.evidence = {
      hash: snapshot.hash,
      count: snapshot.packet.observations.length,
      omitted: snapshot.packet.omitted,
      frozen,
    }
    if (!choices.length) view.unavailable = "Choose a model under Models to request a second opinion."
  } catch (error) {
    view.unavailable =
      error instanceof InputError
        ? error.message
        : "This test’s saved evidence could not be prepared for a model."
  }
  return view
}

const reviewRequest = z.strictObject({
  ...editFields,
  ...roleSchema.shape,
  via: z.enum(roles),
  evidenceHash: z.string().length(64),
  promptHash: z.string().length(64),
})
const live = new Map<string, AbortController>()
const cancellation = z.strictObject({ id: z.uuidv4(), review: z.uuidv4() })
export function cancelReview(raw: unknown) {
  const { id, review } = cancellation.parse(raw)
  editEvaluation(id, undefined, (state) => {
    const item = state.reviews.find((r) => r.id === review)
    if (item?.status !== "running") throw new InputError("This review is no longer running.")
    item.stopping = true
  })
  live.get(review)?.abort()
}

export function startReview(raw: unknown) {
  const args = reviewRequest.parse(raw)
  const { id, revision } = args
  const { item, snapshot } = editEvaluation(id, revision, (state, run) => {
    if (state.reviews.some((r) => r.status === "running"))
      throw new InputError("A review is already running on this test.")
    const { choices, snapshot, frozen } = resolveEvidence(run, state.reviews.length)
    const pick = choices.find(
      (c) => c.via === args.via && c.model === args.model && c.thinking === args.thinking,
    )
    if (!pick || snapshot.hash !== args.evidenceHash || args.promptHash !== promptHash)
      throw new InputError("The model or the evidence changed. Refresh the evaluation first.")
    if (!frozen) write(evidenceFile(id), snapshot)
    const item: LabReview = {
      ...pick,
      id: randomUUID(),
      started: new Date().toISOString(),
      status: "running",
      usage: usageTotals([]),
      promptHash,
      evidenceHash: snapshot.hash,
    }
    state.reviews.push(item)
    state.owner = process.pid
    return { item, snapshot }
  })
  const controller = new AbortController()
  live.set(item.id, controller)
  const done = runReview(id, item, snapshot, controller).finally(() => live.delete(item.id))
  return { id, review: item.id, done, stop: () => controller.abort() }
}

async function runReview(
  id: string,
  item: LabReview,
  snapshot: EvidenceSnapshot,
  controller: AbortController,
) {
  const trace: Span[] = []
  const deadline = AbortSignal.timeout(120000)
  const signal = AbortSignal.any([controller.signal, deadline])
  // A second CLI or a server can request cancellation. Navigation is safe.
  const watcher = setInterval(() => {
    try {
      const entry = readEvaluation({ id, ended: runEnded }).reviews.find((r) => r.id === item.id)
      if (entry?.status !== "running" || entry.stopping) controller.abort()
    } catch {
      controller.abort()
    }
  }, 750)
  watcher.unref()
  let answer: SecondOpinion | undefined
  let error: string | undefined
  let runEnded: string | undefined
  try {
    runEnded = getRun(id).ended
    const result = await askPiWithPrompt(
      "reviewer",
      { reviewer: { model: item.model, thinking: item.thinking } },
      reviewInstructions,
      snapshot.packet,
      groundedOpinion(snapshot.packet),
      {
        tools: [],
        calls: 4,
        attempts: 1,
        idleMs: 90000,
        signal,
        span(s) {
          if (s.kind === "model") {
            trace.push(s)
            receipt(s)
          }
        },
      },
    )
    signal.throwIfAborted()
    answer = {
      ...result,
      reason: redact(result.reason),
      concerns: result.concerns.map((c) => ({ ...c, description: redact(c.description) })),
    }
  } catch {
    error = controller.signal.aborted
      ? "Review cancelled."
      : deadline.aborted
        ? "Review timed out."
        : "No grounded decision was returned. Check the model, sign-in or evidence."
  } finally {
    clearInterval(watcher)
  }

  // Preserve any separate feedback left while Pi was working. A deleted or
  // replaced run never gets a new directory, even if a model replies late.
  for (let retry = 0; ; retry++) {
    try {
      return editEvaluation(id, undefined, (state, run) => {
        const current = state.reviews.find((r) => r.id === item.id)
        if (run.ended !== runEnded || current?.status !== "running")
          throw new InputError("The original review is no longer active.")
        const cancelled = controller.signal.aborted || current.stopping
        current.status = cancelled ? "cancelled" : answer ? "complete" : "error"
        current.answer = cancelled ? undefined : answer
        current.error = cancelled ? "Review cancelled." : error
        current.ended = new Date().toISOString()
        current.durationMs = Math.max(0, Date.parse(current.ended) - Date.parse(current.started))
        current.usage = usageTotals(trace)
        delete current.stopping
        delete state.owner
        return current
      })
    } catch (e) {
      if (retry >= 5 || !(e instanceof InputError) || !e.message.startsWith("Another process")) throw e
      await delay(50 * (retry + 1))
    }
  }
}
