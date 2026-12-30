import { z } from "zod"
import { key } from "../keys.ts"
import { problems, type EditorReview } from "./journey-edit.ts"
import { journeySchema } from "./spec.ts"

// Safe for the browser and the server. The APK itself is the request body.
// These few fields travel beside it in one bounded header.
export const apkLimit = 160 * 1024 ** 2
export const apkHeader = "X-QA-APK"
export const apkInput = z.strictObject({
  name: key,
  by: z.enum(["label", "id"]),
  value: z.string().max(400),
  trusted: z.literal(true),
})
export type ApkInput = z.infer<typeof apkInput>
export type ApkReview = Omit<EditorReview, "notes">

export function openingProblem({ by, value }: Pick<ApkInput, "by" | "value">) {
  const steps = [{ action: "visible", [by]: value.trim() }]
  const parsed = journeySchema.safeParse({ title: "Opening", package: "a.b", steps })
  return parsed.success ? undefined : problems(parsed.error)[0]!.message
}
