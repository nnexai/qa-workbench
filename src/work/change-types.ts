import { z } from "zod"
import { key } from "../keys.ts"

const examples = z.array(z.string().min(1).max(240)).max(20)
export const testChangesSchema = z.strictObject({
  nowPassing: examples,
  stillFailing: examples,
  newFailures: examples,
})

// Repository-relative paths and simple wildcards only. These patterns never
// reach a shell. Only a locally installed profile can declare them.
const path = z
  .string()
  .min(1)
  .max(240)
  .regex(/^[A-Za-z0-9._*/-]+$/)
  .refine(
    (p) =>
      p
        .split("/")
        .every((part) => part && part !== "." && part !== ".." && (part === "**" || !part.includes("**"))) &&
      (p.match(/\*/g)?.length ?? 0) <= 8,
    "Use a relative path, * within a component, or ** for directories.",
  )
const paths = z.array(path).min(1).max(48)
const message = z
  .string()
  .trim()
  .min(1)
  .max(240)
  .regex(/^[^\p{Cc}]+$/u)
export const changeRules = z
  .strictObject({
    tests: paths,
    suites: z
      .array(
        z.strictObject({
          check: key,
          tests: paths.optional(),
          partial: paths.optional(),
          when: paths.optional(),
          requires: z
            .array(path.refine((p) => !p.includes("*"), "Name an exact prerequisite file."))
            .max(8)
            .optional(),
        }),
      )
      .max(40),
    attention: z
      .array(z.strictObject({ when: paths, reason: message }))
      .max(12)
      .optional(),
  })
  .superRefine(({ suites }, ctx) => {
    if (new Set(suites.map((r) => r.check)).size !== suites.length)
      ctx.addIssue({ code: "custom", message: "Declare one change rule per check." })
    if (suites.some((s) => !s.when && !s.tests && !s.partial))
      ctx.addIssue({ code: "custom", message: "Specify when a check is relevant or which tests it runs." })
  })

const count = z.int().nonnegative().max(4096)
const sample = z.strictObject({ count, examples: z.array(z.string().max(512)).max(8) })
export const changeSummary = z
  .strictObject({
    from: z.enum(["parent", "since", "reference", "patch", "initial", "snapshot"]),
    base: z
      .string()
      .regex(/^[0-9a-f]{40}(?:[0-9a-f]{24})?$/)
      .optional(),
    files: count,
    added: z.array(z.strictObject({ check: key, files: sample })).max(40),
    tests: z.strictObject({ selected: sample, partial: sample, outside: sample, removed: sample }),
    attention: z.array(z.strictObject({ reason: z.string().min(1).max(512), files: sample })).max(54),
    review: z.boolean(),
  })
  .refine((s) => {
    const { selected, partial, outside, removed } = s.tests
    return (
      (s.from === "initial" || s.from === "snapshot") === !s.base &&
      s.review === !!(partial.count || outside.count || removed.count || s.attention.length) &&
      new Set(s.added.map((g) => g.check)).size === s.added.length &&
      s.added.every((g) => g.files.count > 0) &&
      selected.count + partial.count + outside.count + removed.count <= s.files &&
      [...Object.values(s.tests), ...s.added.map((g) => g.files), ...s.attention.map((g) => g.files)].every(
        (g) => g.examples.length === Math.min(g.count, 8) && g.count <= s.files,
      )
    )
  }, "The changed-file counts or review status are inconsistent.")
export type ChangeRules = z.infer<typeof changeRules>
export type ChangeSummary = z.infer<typeof changeSummary>

// Keep the entire original diff in scope when a linked request advances.
// In particular, a root commit has no Git parent to pin.
export function pinnedBase(c: ChangeSummary | undefined) {
  return !c || c.from === "patch" ? undefined : (c.base ?? ":empty")
}
