import { isDeepStrictEqual as equal } from "node:util"
import { z } from "zod"
import { collectionFiles, savedTestsSchema } from "../collection-handoff.ts"
import { InputError, key } from "../model.ts"
import { parseJson } from "../request-json.ts"
import { bundleLimit, fileLimit, maxFiles, pack, unpack, type Files } from "../proof-zip.ts"
import { portableText, verifyBundle, workFiles } from "../work/export.ts"
import { hash } from "../work/projects.ts"
import { totals, type Verified, type Verification } from "./run.ts"
import { brief, overview } from "./view.ts"

const names = ["index.html", "brief.md", "verification.json"]
const manifest = "manifest.json"
const format = "qa.verification.bundle/v1"
const include = z.enum(["summary", "evidence"])
const digest = z.string().regex(/^[a-f0-9]{64}$/)
const commit = z.string().regex(/^[a-f0-9]{40}(?:[a-f0-9]{24})?$/)
const label = z.string().max(4096)
const verdict = z.enum(["pass", "fail", "review", "cancelled", "inconclusive"])
const listing = z.strictObject({
  format: z.literal(format),
  id: z.uuidv4(),
  include,
  files: z
    .array(
      z.strictObject({ path: z.string().max(200), size: z.int().positive().max(fileLimit), sha256: digest }),
    )
    .min(3)
    .max(maxFiles - 1),
})
const counts = { passed: z.int().nonnegative(), failed: z.int().nonnegative() }
const criterion = z.strictObject({
  text: label,
  outcome: z.enum(["pass", "fail", "review", "inconclusive"]),
  checks: z.array(label),
})
const subject = z.strictObject({
  id: key,
  kind: z.enum(["project", "collection"]),
  title: label,
  verdict,
  work: z.uuidv4().optional(),
  view: label.optional(),
  commit: commit.optional(),
  checkout: commit.optional(),
  trackedChanges: z.boolean().optional(),
  patchOrigin: z.enum(["tracked", "file"]).optional(),
  reference: commit.optional(),
  patch: digest.optional(),
  issues: z.array(z.string()),
  next: label.optional(),
  omitted: z.array(key).optional(),
  criteria: z.array(criterion).max(40).optional(),
  tests: z.strictObject({ ...counts, skipped: z.int().nonnegative() }).optional(),
  proof: z
    .strictObject({ folder: z.string().regex(/^proof\/[0-9]{2}\/$/), verified: z.int().nonnegative() })
    .optional(),
  rows: z.array(
    z.strictObject({
      id: key,
      title: label,
      recorded: label.optional(),
      status: z.enum([...verdict.options, "separate", "agent", "unavailable", "withdrawn"]),
      reason: z.string().optional(),
      run: z.uuidv4().optional(),
      simulated: z.literal(true).optional(),
      failures: z.array(z.string()).optional(),
      comparison: label.optional(),
      confirmation: label.optional(),
    }),
  ),
})
type Subject = z.infer<typeof subject>
const envelope = z.strictObject({
  format: z.literal("qa.verification/v1"),
  id: z.uuidv4(),
  title: label,
  stamp: digest,
  started: z.iso.datetime(),
  ended: z.iso.datetime(),
  verdict,
  ready: z.boolean(),
  summary: z.strictObject({
    ...counts,
    targets: z.int().positive(),
    review: z.int().nonnegative(),
    inconclusive: z.int().nonnegative(),
    cancelled: z.int().nonnegative(),
  }),
  items: z.array(subject).min(1).max(40),
})

function safe(name: string) {
  if (names.includes(name) || name === manifest) return true
  if (!/^proof\/[0-9]{2}\//.test(name)) return false
  const path = name.slice("proof/00/".length)
  return (
    [
      "index.html",
      "brief.md",
      "manifest.json",
      "receipt.json",
      "findings.json",
      "findings.schema.json",
    ].includes(path) ||
    /^evidence\/[a-z][a-z0-9-]{0,47}-(?:candidate|confirmation|reference)-\d{2}\.(?:png|txt|csv|json)$/.test(
      path,
    ) ||
    /^runs\/[0-9a-f-]{36}\/(?:brief\.md|findings(?:\.schema)?\.json|shot-\d+\.png)$/.test(path)
  )
}
const bytes = (data: Uint8Array) => Buffer.from(data.buffer, data.byteOffset, data.byteLength)
const pretty = (obj: unknown) => Buffer.from(JSON.stringify(obj, null, 2) + "\n")
function portable<T>(obj: T): T {
  return JSON.parse(JSON.stringify(obj, (_, v) => (typeof v === "string" ? portableText(v) : v)))
}

export type Inclusion = z.infer<typeof include>
export function makeBundle({ result, proofs }: Verified, mode: Inclusion = "summary") {
  include.parse(mode)
  const files: Files = {}
  let total = 22,
    count = 0
  function add(name: string, value: Uint8Array) {
    if (!safe(name) || Object.hasOwn(files, name)) throw new InputError("Unexpected report filename.")
    total += value.length + 76 + 2 * name.length
    if (!value.length || value.length > fileLimit || ++count > maxFiles || total > bundleLimit)
      throw new InputError(
        "Report too large. Export a summary or fewer targets (96 MiB total, 8 MiB per file).",
      )
    files[name] = value
  }
  const clean = portable(result)
  add("verification.json", pretty(clean))
  add("index.html", Buffer.from(overview(clean)))
  add("brief.md", Buffer.from(brief(clean)))
  for (const proof of proofs) {
    const nested =
      "work" in proof
        ? workFiles(proof.work, mode)
        : collectionFiles(portable(proof.saved), mode === "evidence")
    for (const [name, data] of Object.entries(nested)) add(proof.folder + name, data)
  }
  add(
    manifest,
    pretty({
      format,
      id: result.id,
      include: mode,
      files: Object.entries(files).map(([path, data]) => ({
        path,
        size: data.length,
        sha256: hash(bytes(data)),
      })),
    }),
  )
  return pack(files)
}

function check(
  assertion: unknown,
  message = "A supporting report disagrees with the verification.",
): asserts assertion {
  if (!assertion) throw new InputError(message)
}
const parse = (data?: Uint8Array) => parseJson(new TextDecoder("utf-8", { fatal: true }).decode(data))
function checkProject(s: Subject, nested: Files, mode: Inclusion) {
  const audit = verifyBundle(pack(nested))
  check(audit.intact && audit.include === mode && audit.id === s.work)
  const r = parse(nested["receipt.json"])
  check(
    r.project === s.id &&
      r.source?.commit === s.commit &&
      ((s.checkout === undefined && s.trackedChanges === undefined && s.patchOrigin === undefined) ||
        (r.source?.checkout === s.checkout &&
          r.source?.trackedChanges === s.trackedChanges &&
          r.source?.patch?.origin === s.patchOrigin)) &&
      r.reference?.commit === s.reference &&
      r.source?.patch?.sha256 === s.patch &&
      !r.calibration &&
      !r.isolation &&
      r.evidence === s.proof?.verified &&
      equal(r.tests, s.tests) &&
      equal(r.criteria, s.criteria) &&
      equal(r.omitted, s.omitted),
  )
  const ids = new Set(s.rows.map((row) => row.id))
  check(ids.size === s.rows.length && r.checks.every((t: { id: string }) => ids.has(t.id)))
  for (const row of s.rows) {
    const observed = r.checks.find((t: { id: string }) => t.id === row.id)
    check(
      observed
        ? row.status === observed.outcome &&
            row.title === observed.title &&
            row.confirmation === observed.confirmation &&
            row.comparison === observed.comparison &&
            row.reason === observed.reason &&
            equal(row.failures, observed.failures)
        : row.status === "inconclusive" && r.unfinished.includes(row.id),
    )
  }
  // The aggregate can be weaker than the receipt if its branch moved or
  // a contradiction appeared during another target. It can never upgrade it.
  if (s.verdict === "pass")
    check(
      r.verdict === "pass" &&
        !r.error &&
        !r.gaps?.length &&
        !r.unfinished?.length &&
        !r.concerns?.length &&
        r.tests?.failed === 0 &&
        r.tests.skipped === 0,
    )
  if (r.verdict === "fail" || r.verdict === "cancelled") check(s.verdict === r.verdict)
}

function checkCollection(s: Subject, nested: Files, mode: Inclusion) {
  const body = parse(nested["findings.json"])
  check(body?.tests?.length <= 10000 && body?.results?.length <= 10000)
  const saved = savedTestsSchema.parse(body)
  check(saved.tests.length === s.rows.length && saved.results.length === s.proof?.verified)
  const expected = new Set(["brief.md", "findings.json", "findings.schema.json"])
  const ids = new Set<string>()
  for (const { folder, result } of saved.results) {
    const id = result.run.id
    check(folder === "runs/" + id + "/" && !ids.has(id))
    ids.add(id)
    check(s.rows.some((row) => row.run === id && row.status === result.run.verdict))
    for (const file of ["brief.md", "findings.json", "findings.schema.json"]) expected.add(folder + file)
    check(equal(result, parse(nested[folder + "findings.json"])))
    if (mode === "evidence")
      for (const group of [...result.findings, ...result.passed])
        for (const { evidence } of group.observations) {
          if (!evidence) continue
          const path = folder + evidence.file
          check(nested[path] && hash(bytes(nested[path])) === evidence.sha256)
          expected.add(path)
        }
  }
  check(
    expected.size === Object.keys(nested).length && Object.keys(nested).every((name) => expected.has(name)),
  )
  for (const [i, t] of saved.tests.entries()) {
    const row = s.rows[i]!
    check(t.name === row.id)
    if ("run" in t) check(row.run === t.run && ids.has(t.run) && row.status === t.status)
    else check(!row.run && row.status !== "pass")
    if (s.verdict === "pass") check(t.status === "pass" && !t.needsRecheck)
  }
  if (s.verdict === "pass")
    check(saved.ready && !saved.missingSummaries && saved.summary.passed === saved.tests.length)
}

export type Audit = {
  intact: boolean
  checked: number
  sha256: string
  reasons: string[]
  id?: string
  include?: Inclusion
  verdict?: Verification["verdict"]
  ready?: boolean
}
export function verifyPackage(buffer: Buffer, expected?: string): Audit {
  const audit: Audit = { intact: false, checked: 0, sha256: hash(buffer), reasons: [] }
  try {
    check(expected === undefined || audit.sha256 === expected, "The ZIP does not match the supplied SHA-256.")
    const { files, seen, json, checkHeaders } = unpack(buffer, safe)
    check(
      seen.delete(manifest) && names.every((name) => seen.has(name)),
      "The verification is missing a required document.",
    )
    const index = json(manifest),
      result = json("verification.json")
    check(
      index?.files?.length < maxFiles &&
        result?.items?.length <= 40 &&
        result.items.every((item: Subject) => item?.rows?.length <= 10000 && item?.issues?.length <= 10000),
    )
    const entry = listing.parse(index)
    for (const f of entry.files) {
      const file = files[f.path]
      check(
        seen.delete(f.path) && file && file.length === f.size && hash(bytes(file)) === f.sha256,
        "A listed file is missing, duplicated or changed.",
      )
      audit.checked++
    }
    check(!seen.size, "The report contains unlisted files.")
    const v = envelope.parse(result)
    const { verdict, ready, summary } = totals(v.items)
    check(
      entry.id === v.id && verdict === v.verdict && ready === v.ready && equal(summary, v.summary),
      "The reported totals or verdict disagree with the individual results.",
    )
    const ids = new Set<string>(),
      folders = new Set<string>()
    for (const [i, s] of v.items.entries()) {
      const id = s.kind + "/" + s.id
      check(!ids.has(id) && new Set(s.rows.map((r) => r.id)).size === s.rows.length)
      ids.add(id)
      if (s.verdict === "pass")
        check(
          !s.issues.length &&
            s.proof &&
            s.proof.verified > 0 &&
            s.rows.length &&
            s.rows.every((r) => r.status === "pass") &&
            (!s.criteria || s.criteria.every((c) => c.outcome === "pass" && c.checks.length)),
        )
      if (!s.proof) continue
      const { folder } = s.proof
      check(folder === "proof/" + String(i + 1).padStart(2, "0") + "/")
      folders.add(folder)
      const nested = Object.fromEntries(
        Object.entries(files)
          .filter(([name]) => name.startsWith(folder))
          .map(([name, value]) => [name.slice(folder.length), value]),
      )
      if (s.kind === "project") checkProject(s, nested, entry.include)
      else checkCollection(s, nested, entry.include)
    }
    check(Object.keys(files).every((name) => !name.startsWith("proof/") || folders.has(name.slice(0, 9))))
    checkHeaders()
    Object.assign(audit, { intact: true, id: v.id, verdict, ready, include: entry.include })
  } catch (e) {
    audit.reasons.push(e instanceof InputError ? e.message : "Not an intact QA verification bundle.")
  }
  return audit
}
