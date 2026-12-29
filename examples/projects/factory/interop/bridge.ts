// A file-only example. Neither Factory nor Workbench is queried or started.
import { closeSync, constants, fstatSync, openSync, readFileSync } from "node:fs"
import { unzipSync } from "fflate"
import { z } from "zod"
import { key } from "../../../../src/keys.ts"
import { bundleLimit, verifyBundle } from "../../../../src/work/export.ts"
import { hash } from "../../../../src/work/projects.ts"
import type { receipt } from "../../../../src/work/summary.ts"
import { links, orderSchema } from "../../../../src/work/types.ts"

const commit = z.string().regex(/^[0-9a-f]{40}$/)
const criterion = z
  .strictObject({
    text: z
      .string()
      .max(500)
      .refine((s) => !!s.trim()),
    proof: z.enum(["Test", "Screenshot", "Observation", "Source", "Diagram"]),
    observer: z.enum(["browser", "android-emulator"]).optional(),
  })
  .refine((c) => !c.observer || c.proof === "Screenshot")
const item = z.strictObject({
  id: z.int().positive(),
  kind: z.enum(["test", "change"]),
  project: key,
  base: commit,
  candidate: commit.nullable(),
  specification: z.strictObject({
    current: z.strictObject({
      message: z.int().positive(),
      followups: z.tuple([]),
      objective: z
        .string()
        .max(12000)
        .refine((s) => !!s.trim()),
      decisions: z.string().max(6000),
      criteria: z.array(criterion).min(1).max(20),
    }),
  }),
})
const mapping = z.strictObject({
  snapshot: z.string(),
  tests: z
    .array(z.strictObject({ number: z.int(), text: z.string(), checks: z.union([z.tuple([]), links]) }))
    .max(20),
})
const digest = (value: unknown) => hash(JSON.stringify(value))

function readItem(raw: unknown) {
  const result = item.safeParse(raw)
  if (!result.success)
    throw Error(
      "Expected a single offline agreement. Targets, references, directions and follow-ups are unsupported.",
    )
  const data = result.data
  if (data.kind === "test" ? data.candidate !== null : !data.candidate || data.candidate === data.base)
    throw Error("Choose a test at its base or a change with a distinct candidate commit.")
  return data
}

export function template(raw: unknown) {
  const data = readItem(raw)
  const tests = data.specification.current.criteria.flatMap((c, i) =>
    c.proof === "Test" ? [{ number: i + 1, text: c.text, checks: [] as string[] }] : [],
  )
  return { snapshot: digest(data), tests }
}

export function order(raw: unknown, assignments: unknown) {
  const data = readItem(raw),
    expected = template(data),
    parsed = mapping.safeParse(assignments)
  if (
    !parsed.success ||
    parsed.data.snapshot !== expected.snapshot ||
    parsed.data.tests.length !== expected.tests.length ||
    parsed.data.tests.some(
      (t, i) => t.number !== expected.tests[i]?.number || t.text !== expected.tests[i]?.text,
    )
  )
    throw Error(
      "The mapping must match this exact snapshot and its numbered Test criteria. Regenerate it with map.",
    )
  const spec = data.specification.current
  const criteria = spec.criteria.map((c, i) => {
    const checks = parsed.data.tests.find((t) => t.number === i + 1)?.checks
    const label = [c.proof, c.observer].filter(Boolean).join(" / ")
    return { text: i + 1 + ". [" + label + "] " + c.text, checks: checks?.length ? checks : undefined }
  })
  const checks = [...new Set(criteria.flatMap((c) => c.checks ?? []).map((link) => link.split("/")[0]!))]
  if (!checks.length)
    throw Error(
      "Assign at least one Test criterion to an installed check. Other proof needs separate review.",
    )
  return orderSchema.parse({
    project: data.project,
    ref: data.candidate ?? data.base,
    key: "factory." + digest(parsed.data),
    title: "Factory #" + data.id + " · agreement " + spec.message,
    checks,
    criteria,
  })
}

type Packet = ReturnType<typeof receipt> & { bundle: { orderHash: string } }
const line = (s: string) => s.replace(/[\p{Cc}\p{Cf}]+/gu, " ").trim()
export function note(raw: unknown, assignments: unknown, bytes: Buffer) {
  const expected = order(raw, assignments)
  const audit = verifyBundle(bytes)
  if (!audit.intact || audit.include !== "summary") throw Error("Choose the original, intact summary ZIP.")
  const files = unzipSync(bytes, { filter: (f) => f.name === "receipt.json" })
  const r: Packet = JSON.parse(Buffer.from(files["receipt.json"]!).toString())
  const selected = [...r.checks.map((c) => c.id), ...r.unfinished].sort()
  if (
    "patch" in r.source ||
    r.reference ||
    r.integrity ||
    r.current ||
    r.project !== expected.project ||
    r.source.commit !== expected.ref ||
    r.source.ref !== expected.ref ||
    r.bundle.orderHash !== digest(expected) ||
    selected.join(",") !== expected.checks!.toSorted().join(",") ||
    r.criteria?.length !== expected.criteria!.length ||
    expected.criteria!.some(
      (c, i) =>
        c.text !== r.criteria![i]?.text || (c.checks ?? []).join(",") !== r.criteria![i]!.checks.join(","),
    )
  )
    throw Error("The summary must measure the exact unpatched commit, agreement and mapped checks.")
  const lines = [
    expected.title!,
    "External local observations only. Factory review and acceptance remain separate.",
    "Project " + expected.project + " · commit " + expected.ref,
    "Workbench " + r.id + " · " + line(r.ended!) + " · " + r.verdict,
    "Profile " + line(r.profile),
    "Order SHA-256 " + digest(expected),
    "Summary ZIP SHA-256 " + hash(bytes),
    "",
    "Requested proof",
    ...r.criteria!.map(
      (c) =>
        line(c.text) +
        " — " +
        (c.checks.length ? c.checks.join(", ") + " · " + c.outcome : "unassigned, separate review required"),
    ),
    "",
    "Local checks · " +
      r.tests.passed +
      " passed, " +
      r.tests.failed +
      " failed, " +
      r.tests.skipped +
      " skipped tests",
    ...r.checks.flatMap((c) => [
      line(c.id + " · " + c.outcome + " · " + c.reason),
      ...c.failures.map((name) => "  " + line(name)),
    ]),
    ...r.unfinished.map((id) => line(id) + " · unfinished"),
    ...(r.error ? [line(r.error)] : []),
    "",
  ]
  const text = lines.join("\n")
  if (text.includes("\0") || Buffer.byteLength(text) > 4 * 1024 * 1024)
    throw Error("Note exceeds Factory's text attachment limits.")
  return text
}

function read(path: string, limit = 128 * 1024) {
  const fd = openSync(path, constants.O_NOFOLLOW | constants.O_NONBLOCK | constants.O_RDONLY)
  try {
    const s = fstatSync(fd)
    if (!s.isFile() || s.size > limit) throw Error("Choose a small regular file.")
    return readFileSync(fd)
  } finally {
    closeSync(fd)
  }
}
if (import.meta.main) {
  const [op, source, map, zip, ...extras] = process.argv.slice(2)
  const json = (path: string) => JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(read(path)))
  try {
    if (source && op === "map" && !map) console.log(JSON.stringify(template(json(source)), null, 2))
    else if (source && op === "order" && map && !zip)
      console.log(JSON.stringify(order(json(source), json(map)), null, 2))
    else if (source && op === "note" && map && zip && !extras.length)
      process.stdout.write(note(json(source), json(map), read(zip, bundleLimit)))
    else throw Error("Use map ITEM, order ITEM MAP, or note ITEM MAP SUMMARY.zip.")
  } catch (e) {
    console.error(
      e instanceof Error && e.constructor === Error
        ? e.message
        : "Check the selected files, JSON and check IDs.",
    )
    process.exitCode = 2
  }
}
