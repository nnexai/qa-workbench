// A file-only example. Neither Factory nor Workbench is queried or started.
import { isDeepStrictEqual } from "node:util"
import { unzipSync } from "fflate"
import { z } from "zod"
import { localFile, saveFile } from "../../../../src/cli-files.ts"
import { InputError } from "../../../../src/model.ts"
import { key } from "../../../../src/keys.ts"
import { parseJson } from "../../../../src/request-json.ts"
import { bundleLimit, portableText, verifyBundle } from "../../../../src/work/export.ts"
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
  request: z.int().min(2).optional(),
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

// A saved Store.item() detail also contains messages, attempts and older
// proof. Keep only the agreement, and never reduce a qualified agreement.
export function extract(raw: unknown) {
  const parsed = z
    .object({
      ...item.shape,
      replay: z.literal(false),
      trial: z.literal(false),
      messages: z.array(z.object({ id: z.int().positive(), author: z.string() })),
      specification: z.object({
        current: item.shape.specification.shape.current,
        edits: z.array(z.unknown()),
      }),
    })
    .safeParse(raw)
  if (!parsed.success)
    throw Error("Choose a saved Test or Change item detail with a supported explicit agreement, outside a replay.")
  const { replay, trial, messages, specification, ...selected } = parsed.data
  const { followups, ...edit } = specification.current
  if (
    messages.findLast((m) => m.author === "human")?.id !== edit.message ||
    !isDeepStrictEqual(specification.edits.at(-1), edit)
  )
    throw Error("The current agreement must match the latest human message and saved edit.")
  return readItem({ ...selected, specification: { current: specification.current } })
}

export function template(raw: unknown) {
  const data = readItem(raw)
  const tests = data.specification.current.criteria.flatMap((c, i) =>
    c.proof === "Test" ? [{ number: i + 1, text: c.text, checks: [] as string[] }] : [],
  )
  return { snapshot: digest(data), tests }
}

function checkedMap(data: z.infer<typeof item>, assignments: unknown) {
  const expected = template(data),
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
      "The mapping must match this exact snapshot and its numbered Test criteria. Regenerate it with map or prepare.",
    )
  return parsed.data
}

// Carry only explicit assignments. Even a new human message with identical
// text creates a different delivery key. No result or review is carried.
export function prepare(raw: unknown, prior?: { item: unknown; map: unknown } | { again: unknown }) {
  const data = readItem(raw)
  const spec = data.specification.current
  const next: z.infer<typeof mapping> = template(data)
  const carried: { from: number; number: number; checks: string[] }[] = []
  const dropped: number[] = []
  const changed: string[] = []
  if (prior) {
    const again = "again" in prior
    const previous = again ? data : readItem(prior.item)
    const old = checkedMap(previous, again ? prior.again : prior.map)
    const before = previous.specification.current
    if (previous.id !== data.id || previous.project !== data.project || previous.kind !== data.kind)
      throw Error("The earlier agreement must belong to this same project, item and kind.")
    if (before.message > spec.message || (before.message === spec.message && !isDeepStrictEqual(before, spec)))
      throw Error("Choose a later agreement or a new revision of the same agreement.")
    if (again) {
      if (!old.tests.some((t) => t.checks.length)) throw Error("Assign at least one Test before repeating it.")
      next.request = (old.request ?? 1) + 1
      if (!Number.isSafeInteger(next.request)) throw Error("The request number is too large.")
    } else if (old.snapshot === next.snapshot) {
      throw Error("This is the same snapshot. Reuse its map, or use --again MAP for a fresh measurement.")
    }
    for (const key of ["base", "candidate"] as const) if (previous[key] !== data[key]) changed.push(key)
    for (const key of ["message", "objective", "decisions", "criteria"] as const)
      if (!isDeepStrictEqual(before[key], spec[key])) changed.push(key)
    const sameScope = before.objective === spec.objective && before.decisions === spec.decisions
    for (const row of old.tests) {
      if (!row.checks.length) continue
      const unique = [before, spec].every((s) => s.criteria.filter((c) => c.text === row.text).length === 1)
      const match = again
        ? next.tests.find((t) => t.number === row.number)
        : sameScope && unique && next.tests.find((t) => t.text === row.text)
      if (!match) dropped.push(row.number)
      else {
        match.checks = row.checks
        carried.push({ from: row.number, number: match.number, checks: match.checks })
      }
    }
  }
  const open = spec.criteria.flatMap((c, i) =>
    next.tests.some((t) => t.number === i + 1 && t.checks.length)
      ? []
      : [{ number: i + 1, ...c, action: c.proof === "Test" ? "assign" : "independent" }],
  )
  return {
    mapping: next,
    item: data.id,
    project: data.project,
    agreement: spec.message,
    commit: data.candidate ?? data.base,
    request: next.request ?? 1,
    changed,
    carried,
    dropped,
    open,
  }
}

export function order(raw: unknown, assignments: unknown) {
  const data = readItem(raw)
  const map = checkedMap(data, assignments)
  const spec = data.specification.current
  const criteria = spec.criteria.map((c, i) => {
    const checks = map.tests.find((t) => t.number === i + 1)?.checks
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
    key: "factory." + digest(map),
    title:
      "Factory #" + data.id + " · agreement " + spec.message +
      (map.request ? " · local request " + map.request : ""),
    checks,
    criteria,
  })
}

type Packet = ReturnType<typeof receipt> & { bundle: { orderHash: string } }
const line = (s: string) => s.replace(/[\p{Cc}\p{Cf}]+/gu, " ").trim()
export function review(raw: unknown, assignments: unknown, bytes: Buffer) {
  const selectedItem = readItem(raw)
  const expected = order(selectedItem, assignments)
  const audit = verifyBundle(bytes)
  if (!audit.intact || audit.include !== "summary") throw Error("Choose the original, intact summary ZIP.")
  const files = unzipSync(bytes, { filter: (f) => f.name === "receipt.json" })
  const r: Packet = parseJson(Buffer.from(files["receipt.json"]!).toString())
  const selected = [...r.checks.map((c) => c.id), ...r.unfinished].sort()
  if (
    "patch" in r.source ||
    r.reference ||
    Object.hasOwn(r, "changes") ||
    r.integrity ||
    r.calibration ||
    r.isolation ||
    r.current ||
    r.title !== expected.title ||
    !/^[0-9a-f]{64}$/.test(r.profile) ||
    r.project !== expected.project ||
    r.source.commit !== expected.ref ||
    r.source.ref !== expected.ref ||
    r.bundle.orderHash !== digest(expected) ||
    selected.join(",") !== expected.checks!.toSorted().join(",") ||
    r.criteria?.length !== expected.criteria!.length ||
    expected.criteria!.some(
      (c, i) =>
        portableText(c.text) !== r.criteria![i]?.text ||
        (c.checks ?? []).join(",") !== r.criteria![i]!.checks.join(","),
    )
  )
    throw Error("The summary must measure the exact unpatched commit, agreement and mapped checks.")
  const links = new Set(r.criteria!.flatMap((c) => c.checks))
  const lines = [
    expected.title!,
    "External local observations only. Factory review and acceptance remain separate.",
    "Project " + expected.project + " · commit " + expected.ref,
    ...(selectedItem.kind === "change"
      ? ["Measured the candidate only. Change base " + selectedItem.base + " was outside this run."]
      : []),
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
      line([c.id, c.outcome, c.confirmation, c.reason].filter(Boolean).join(" · ")),
      ...(c.cases ?? [])
        .filter((t) => links.has(c.id + "/" + t.id))
        .map((t) => "  " + line([c.id + "/" + t.id, t.outcome, t.title, t.reason].filter(Boolean).join(" · "))),
      ...c.failures.map((name) => "  " + line(name)),
    ]),
    ...(r.concerns ?? []).map((c) => line(c.check + " · " + c.reason)),
    ...r.unfinished.map((id) => line(id) + " · unfinished"),
    ...(r.error ? [line(r.error)] : []),
    "",
  ]
  const text = lines.join("\n")
  if (text.includes("\0") || Buffer.byteLength(text) > 4 * 1024 * 1024)
    throw Error("Note exceeds Factory's text attachment limits.")
  return { text, receipt: r }
}

export function note(raw: unknown, assignments: unknown, bytes: Buffer) {
  return review(raw, assignments, bytes).text
}

export function json(path: string, limit = 128 * 1024): unknown {
  return parseJson(new TextDecoder("utf-8", { fatal: true }).decode(localFile(path, limit)))
}

export function agreement(path: string) {
  const raw = json(path, 8 * 1024 * 1024)
  return item.safeParse(raw).success ? readItem(raw) : extract(raw)
}

if (import.meta.main) {
  const [op, source, map, zip, ...extras] = process.argv.slice(2)
  try {
    if (source && op === "extract" && !map)
      console.log(JSON.stringify(extract(json(source, 8 * 1024 * 1024)), null, 2))
    else if (source && op === "prepare" && map && !map.startsWith("--")) {
      let prior: Parameters<typeof prepare>[1]
      if (zip === "--from" && extras.length === 2)
        prior = { item: agreement(extras[0]!), map: json(extras[1]!) }
      else if (zip === "--again" && extras.length === 1) prior = { again: json(extras[0]!) }
      else if (zip !== undefined) throw Error("Use prepare ITEM NEW_MAP [--from PRIOR_ITEM PRIOR_MAP | --again MAP].")
      const { mapping, ...result } = prepare(agreement(source), prior)
      saveFile("mapping", map, Buffer.from(JSON.stringify(mapping, null, 2) + "\n"))
      console.log(JSON.stringify(result, null, 2))
    } else if (source && op === "map" && !map) console.log(JSON.stringify(template(agreement(source)), null, 2))
    else if (source && op === "order" && map && !zip)
      console.log(JSON.stringify(order(agreement(source), json(map)), null, 2))
    else if (source && op === "note" && map && zip && !extras.length)
      process.stdout.write(note(agreement(source), json(map), localFile(zip, bundleLimit)))
    else throw Error("Use extract DETAIL, map ITEM, prepare ITEM NEW_MAP, order ITEM MAP, or note ITEM MAP SUMMARY.zip.")
  } catch (e) {
    console.error(
      e instanceof InputError || (e instanceof Error && e.constructor === Error)
        ? e.message
        : "Check the selected files, JSON and check IDs.",
    )
    process.exitCode = 2
  }
}
