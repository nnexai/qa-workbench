import { z } from "zod"
import { key } from "../keys.ts"
import { DuplicateField, parseJson } from "../request-json.ts"
import { fieldHelp, maxSteps, problems, type EditorReview } from "./journey-edit.ts"
import { journeySchema, type Journey } from "./spec.ts"
import { stagingPolicy, type StagePolicy, type StagingBinding } from "./staging-spec.ts"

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
// Names the build shown on the page. Its journeys are found again on the host,
// so nothing the browser lists can add to or remove from the group.
export const moveInput = z.strictObject({
  from: z.string().regex(/^[0-9a-f]{64}$/),
  trusted: z.literal(true),
})
export type MoveInput = z.infer<typeof moveInput>
export type ApkInput = z.infer<typeof apkInput>
export type ApkReview = Omit<EditorReview, "notes"> & { staging?: StagingBinding }

// Journey files are too large and too private for a header. The header holds
// only the byte count of this JSON, which comes before the APK in the body.
// The files stay as text, so the host can refuse what JSON.parse would hide.
export const journeyLimit = 64 * 1024
export const policyLimit = 96 * 1024
// Escaping a valid JSON file in another JSON string at most doubles it.
export const filesLimit = 2 * (journeyLimit + policyLimit) + 1024
export const filesInput = z.strictObject({
  name: key,
  trusted: z.literal(true),
  journey: z.string(),
  staging: z.strictObject({ environment: key, policy: z.string() }).optional(),
})
export type FilesInput = z.infer<typeof filesInput>

export function openingProblem({ by, value }: Pick<ApkInput, "by" | "value">) {
  const steps = [{ action: "visible", [by]: value.trim() }]
  const parsed = journeySchema.safeParse({ title: "Opening", package: "a.b", steps })
  return parsed.success ? undefined : problems(parsed.error)[0]!.message
}

type Read<T> = { value: T; problem?: undefined } | { value?: undefined; problem: string }

// Says where a file is wrong, never what it contains. Every part of an issue's
// path is a field of the schema or a position. Only custom messages are fixed text.
function readFile<T>(text: string, limit: number, schema: z.ZodType<T>, where: (path: PropertyKey[]) => string, help: Record<string, string>): Read<T> {
  if (new TextEncoder().encode(text).length > limit) return { problem: "Choose a file of at most " + limit / 1024 + " KiB." }
  let raw: unknown
  try {
    raw = parseJson(text)
  } catch (e) {
    return { problem: e instanceof DuplicateField ? e.message : "This is not valid JSON. Check the quotes and commas." }
  }
  const parsed = schema.safeParse(raw)
  if (parsed.success) return { value: parsed.data }
  const { code, message, path } = parsed.error.issues[0]!
  const field = path.at(-1)
  return {
    problem: where(path) + (
      code === "unrecognized_keys" ? "Remove any field that is not supported here."
      : code === "custom" ? message
      : typeof field !== "string" ? "Use a JSON object with the supported fields."
      : Object.hasOwn(help, field) ? help[field]! : "Check “" + field + "”."
    ),
  }
}

// A WebView step has another kind of ID, so the usual help would mislead.
const { id: _, ...journeyHelp } = { ...fieldHelp, steps: "Use 1 to " + maxSteps + " steps.", package: "Use an Android application ID as the package." }
export const readJourney = (text: string): Read<Journey> =>
  readFile(text, journeyLimit, journeySchema, ([, step]) => (typeof step === "number" ? "Step " + (step + 1) + " · " : ""), journeyHelp)
export const readPolicy = (text: string): Read<StagePolicy> =>
  readFile(text, policyLimit, stagingPolicy, ([root, i]) => (root === "routes" && typeof i === "number" ? "Route " + (i + 1) + " · " : ""), {})
