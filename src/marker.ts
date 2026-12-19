import { randomUUID } from "node:crypto"
import { existsSync, rmSync } from "node:fs"
import { join } from "node:path"
import { z } from "zod"
import { getRun, read, runPath, withLocalEdit, write } from "./local.ts"
import { InputError } from "./model.ts"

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
const marker = fields.extend({ revision: z.uuidv4() })
export type Marker = z.infer<typeof marker>
const edit = fields.partial().extend({ id: z.uuidv4(), revision: z.uuidv4().nullable().optional() })
const path = (id: string) => join(runPath(id), "marker.json")

// Local curation stays outside the immutable run, scratch area, agent
// exports, browser replays and prompts. Removing a run removes its marker.
export function getMarker(id: string): Marker | undefined {
  const file = path(id)
  return existsSync(file) ? marker.parse(read(file)) : undefined
}
export function editMarker(raw: unknown) {
  const update = edit.parse(raw)
  const { id } = update
  const file = path(id)
  return withLocalEdit(file, "run details", () => {
    if (!getRun(id).ended) throw new InputError("Wait until the test finishes before adding a note.")
    const current = getMarker(id)
    if (update.revision !== undefined && update.revision !== (current?.revision ?? null))
      throw new InputError("These run details changed. Reopen them to see the latest version.")
    const title = update.title ?? current?.title ?? ""
    const note = update.note ?? current?.note ?? ""
    const pinned = update.pinned ?? current?.pinned ?? false
    if (!title && !note && !pinned) {
      rmSync(file, { force: true })
      return null
    }
    const value = { title, note, pinned, revision: randomUUID() }
    write(file, value)
    return value
  })
}
