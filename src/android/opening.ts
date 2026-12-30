import { InputError } from "../model.ts"
import { fieldHelp, problems } from "./journey-edit.ts"
import { journeySchema, targetName, type Journey } from "./spec.ts"

// One expectation stated by the user before anything runs. The importer adds
// the package it reads from the APK. Nothing here comes from an observed screen.
export type OpeningCheck = Omit<Journey, "package">
const parts = journeySchema.omit({ package: true })

export function openingCheck({ label, id, title }: { label?: string; id?: string; title?: string }): OpeningCheck {
  if ((label === undefined) === (id === undefined))
    throw new InputError("Choose either --visible or --visible-id.")
  const target = label === undefined ? { id } : { label: label.trim() }
  const described = "Opening screen shows " + targetName(target)
  const parsed = parts.safeParse({
    // A label can use the full title length by itself.
    title: title ?? (described.length > 160 ? "Opening screen shows the expected label" : described),
    steps: [{ action: "visible", ...target }],
  })
  if (parsed.success) return parsed.data
  // A default title repeats a bad label. Report the option the user supplied.
  if (problems(parsed.error).some((p) => p.step !== undefined))
    throw new InputError(label === undefined ? "Check --visible-id. " + fieldHelp.id : "Check --visible. " + fieldHelp.label)
  throw new InputError("Check --title. Use one line of up to 160 characters.")
}
