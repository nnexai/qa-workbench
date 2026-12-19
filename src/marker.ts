import { randomUUID } from "node:crypto"
import { existsSync, rmSync } from "node:fs"
import { join } from "node:path"
import { z } from "zod"
import { getRun, read, runPath, withRunEdit, write } from "./local.ts"
import { InputError } from "./model.ts"

// Only this closed set of fields may accompany newly generated handoffs.
export const correctionSchema = z.strictObject({
  reason: z.literal("wrong-expectation"),
  correctedBy: z.uuidv4().optional(),
})
const fields = z.strictObject({
  title: z
    .string()
    .trim()
    .max(96)
    .regex(/^[^\p{Cc}]*$/u),
  note: z
    .string()
    .trim()
    .max(1600)
    .refine((s) => !/[\p{Cc}]/u.test(s.replace(/[\n\r\t]/g, ""))),
  pinned: z.boolean(),
})
const marker = fields.extend({ correction: correctionSchema.optional(), revision: z.uuidv4() })
export type Marker = z.infer<typeof marker>
const edit = fields.partial().extend({
  id: z.uuidv4(),
  revision: z.uuidv4().nullable().optional(),
  correction: correctionSchema.nullable().optional(),
})
const path = (id: string) => join(runPath(id), "marker.json")

// Titles, notes and pins stay in the local UI. A correction never rewrites
// the evidence, changes the original verdict or enters a model prompt.
export function getMarker(id: string): Marker | undefined {
  const file = path(id)
  return existsSync(file) ? marker.parse(read(file)) : undefined
}
export function editMarker(raw: unknown) {
  const update = edit.parse(raw)
  const { id } = update
  const file = path(id)
  return withRunEdit(id, (run) => {
    if (!run.ended) throw new InputError("Wait until the test finishes before adding a note.")
    const current = getMarker(id)
    if (update.revision !== undefined && update.revision !== (current?.revision ?? null))
      throw new InputError("These run details changed. Reopen them to see the latest version.")
    const title = update.title ?? current?.title ?? ""
    const note = update.note ?? current?.note ?? ""
    const pinned = update.pinned ?? current?.pinned ?? false
    const correction =
      update.correction === undefined ? current?.correction : (update.correction ?? undefined)
    const replacement = correction?.correctedBy
    if (replacement && replacement !== current?.correction?.correctedBy) {
      const later = getRun(replacement)
      if (
        !later.ended ||
        later.verdict === "cancelled" ||
        later.verdict === "running" ||
        later.started <= run.started ||
        later.plan.target !== run.plan.target ||
        getMarker(replacement)?.correction
      )
        throw new InputError("Choose a later completed test for the same target with a valid expectation.")
    }
    if (!title && !note && !pinned && !correction) {
      rmSync(file, { force: true })
      return null
    }
    const value = { title, note, pinned, ...(correction ? { correction } : {}), revision: randomUUID() }
    write(file, value)
    return value
  })
}
