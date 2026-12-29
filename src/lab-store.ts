import { randomUUID } from "node:crypto"
import { existsSync } from "node:fs"
import { join } from "node:path"
import { z } from "zod"
import { read, runPath, withRunEdit, write } from "./local.ts"
import { InputError, roleSchema, roles, usageSchema, type Run } from "./model.ts"
import { decision } from "./lab-evidence.ts"
import { resultRatings, reviewRatings, type Evaluation, type LabReview } from "./lab-types.ts"

const iso = z.iso.datetime()
const amount = z.number().finite().nonnegative()
const note = z
  .string()
  .trim()
  .max(800)
  .refine((s) => !/[\p{Cc}]/u.test(s.replace(/[\n\r\t]/g, "")))
const result = z.enum(Object.keys(resultRatings) as (keyof typeof resultRatings)[])
const review = z.enum(Object.keys(reviewRatings) as (keyof typeof reviewRatings)[])
const feedback = { note: note.optional(), at: iso }
const job = z.strictObject({
  id: z.uuidv4(),
  via: z.enum(roles),
  ...roleSchema.shape,
  status: z.enum(["running", "complete", "error", "cancelled"]),
  started: iso,
  ended: iso.optional(),
  durationMs: amount.optional(),
  evidenceHash: z.string().length(64),
  promptHash: z.string().length(64),
  usage: usageSchema.transform((u) => ({ ...u, reasoning: u.reasoning, usd: u.usd })),
  answer: decision.optional(),
  error: z.string().max(350).optional(),
  feedback: z.strictObject({ ...feedback, rating: review }).optional(),
  stopping: z.boolean().optional(),
})
const stored = z.strictObject({
  id: z.uuidv4(),
  ended: iso,
  revision: z.uuidv4(),
  feedback: z.strictObject({ ...feedback, rating: result, resolvedAt: iso.optional() }).optional(),
  reviews: z.array(job),
  owner: z.int().positive().optional(),
})
type State = Evaluation & { owner?: number }
export const editFields = { id: z.uuidv4(), revision: z.uuidv4().nullable() }

const path = (id: string) => join(runPath(id), "lab.json")
export function completed(run: Pick<Run, "id" | "ended">) {
  if (!run.ended) throw new InputError("Wait for this run to finish before evaluating it.")
  return run.ended
}

function interrupted(review: LabReview, pid?: number) {
  if (!pid || Date.now() - Date.parse(review.started) > 160000) return true
  try {
    process.kill(pid, 0)
    return false
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === "ESRCH"
  }
}

export function readEvaluation(run: Pick<Run, "id" | "ended">): State {
  const ended = completed(run)
  if (!existsSync(path(run.id))) return { id: run.id, ended, revision: null, reviews: [] }
  const parsed = stored.safeParse(read(path(run.id)))
  if (!parsed.success || parsed.data.id !== run.id || parsed.data.ended !== ended)
    throw new InputError("This evaluation no longer matches the original run.")
  const state = parsed.data
  for (const item of state.reviews)
    if (item.status === "running" && interrupted(item, state.owner)) {
      item.status = item.stopping ? "cancelled" : "error"
      item.error = "The review process stopped before a decision was recorded."
      delete item.stopping
      delete state.owner
    }
  return state
}

export function editEvaluation<T>(
  id: string,
  revision: string | null | undefined,
  fn: (state: State, run: Run) => T,
): T {
  return withRunEdit(id, (run) => {
    const state = readEvaluation(run)
    if (revision !== undefined && state.revision !== revision)
      throw new InputError("This evaluation changed. Refresh it before trying again.")
    const value = fn(state, run)
    state.revision = randomUUID()
    write(path(id), stored.parse(state))
    return value
  })
}

const rating = z.discriminatedUnion("subject", [
  z.strictObject({
    ...editFields,
    subject: z.literal("run"),
    rating: result.nullable(),
    note: note.optional(),
  }),
  z.strictObject({
    ...editFields,
    subject: z.literal("review"),
    review: z.uuidv4(),
    rating: review.nullable(),
    note: note.optional(),
  }),
])
export function rateLab(raw: unknown) {
  const values = rating.parse(raw)
  editEvaluation(values.id, values.revision, (state) => {
    const { rating, note } = values
    const details = { at: new Date().toISOString(), note: note || undefined }
    if (!rating && note) throw new InputError("Choose a rating before adding a note.")
    if (values.subject === "run") {
      state.feedback = values.rating ? { ...details, rating: values.rating } : undefined
    } else {
      const item = state.reviews.find((r) => r.id === values.review)
      if (!item?.answer || item.status !== "complete") throw new InputError("Choose a completed review.")
      item.feedback = values.rating ? { ...details, rating: values.rating } : undefined
    }
  })
}

const resolution = z.strictObject({ ...editFields, resolved: z.boolean() })
export function resolveLab(raw: unknown) {
  const { id, revision, resolved } = resolution.parse(raw)
  editEvaluation(id, revision, ({ feedback }) => {
    if (!feedback || feedback.rating === "useful")
      throw new InputError("This test has no evidence concern to resolve or reopen.")
    if (!!feedback.resolvedAt === resolved)
      throw new InputError(resolved ? "The feedback is already resolved." : "The feedback is already open.")
    if (resolved) feedback.resolvedAt = new Date().toISOString()
    else delete feedback.resolvedAt
  })
}
