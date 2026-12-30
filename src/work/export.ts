import { isDeepStrictEqual as equal } from "node:util"
import { pack, unpack, bundleLimit, fileLimit, maxFiles } from "../proof-zip.ts"
import { z } from "zod"
import { md } from "../handoff.ts"
import { InputError, key } from "../model.ts"
import { auditEvidence, evidence } from "./artifacts.ts"
import { supportsPass } from "./consistency.ts"
import { changeNotes, changeLabel } from "./change-notes.ts"
import { changeSummary, testChangesSchema } from "./change-types.ts"
import { changeGroups, testChanges } from "./movement.ts"
import { pairFiles, sides } from "./pairs.ts"
import { demonstratedFault } from "./control-result.ts"
import { hash } from "./projects.ts"
import { consistentReplay, replayJSON, replaySchema } from "./replay.ts"
import { receipt } from "./summary.ts"
import { substantiated, trialSchema } from "./trial-proof.ts"
import type { Attempt, Work } from "./types.ts"

const modes = z.enum(["summary", "evidence", "all"])
export type BundleMode = z.infer<typeof modes>
export type BundleAudit = {
  intact: boolean
  id?: string
  include?: BundleMode
  checked: number
  evidence: number
  logs: number
  reasons: string[]
}
export { bundleLimit }
const documents = ["index.html", "brief.md", "receipt.json"]
const manifestName = "manifest.json"
const format = "qa.work.bundle/v1"
const stamp = z.object({
  path: z.string().max(120),
  size: z.int().positive().max(fileLimit),
  sha256: z.string().regex(/^[0-9a-f]{64}$/),
})
const manifest = z.strictObject({
  format: z.literal(format),
  id: z.uuidv4(),
  include: modes,
  files: z
    .array(stamp)
    .min(3)
    .max(maxFiles - 1),
})
const attempt = z.object({ check: key, kind: z.enum(["candidate", "confirmation", "reference"]) })
const attachment = stamp.extend({ ...attempt.shape, name: z.string().min(1).max(484) })
type Attachment = z.infer<typeof attachment>
const outcome = z.enum(["pass", "fail", "review", "inconclusive"])
const countFields = {
  passed: z.int().nonnegative(),
  failed: z.int().nonnegative(),
  skipped: z.int().nonnegative(),
}
const cases = z
  .array(z.object({ id: key, outcome }))
  .max(40)
  .optional()
const observation = attempt.extend({
  outcome,
  reason: z.string(),
  replay: replaySchema.optional(),
  tests: z
    .object({
      ...countFields,
      hookFailures: z.int().positive().optional(),
      failures: z.array(z.string()),
      failureIds: z
        .array(z.string().regex(/^[0-9a-f]{64}$/))
        .max(20)
        .optional(),
      namesHash: z
        .string()
        .regex(/^[a-f0-9]{64}$/)
        .optional(),
      expected: outcome.optional(),
      failuresHash: z
        .string()
        .regex(/^[a-f0-9]{64}$/)
        .optional(),
      cases,
    })
    .optional(),
})
const summary = z.object({
  format: z.literal("qa.work.receipt/v1"),
  id: z.uuidv4(),
  ended: z.string().min(1),
  verdict: z.enum(["pass", "fail", "review", "inconclusive", "cancelled"]),
  evidence: z.int().positive(),
  tests: z.object(countFields),
  reference: z.object({ commit: z.string() }).optional(),
  source: z
    .object({
      commit: z.string(),
      patch: z.object({ sha256: z.string().regex(/^[a-f0-9]{64}$/) }).optional(),
    })
    .optional(),
  calibration: z
    .object({ state: z.enum(["caught", "missed", "different", "inconclusive", "cancelled"]), check: key })
    .optional(),
  changes: changeSummary.optional(),
  trial: trialSchema.optional(),
  previous: z.string().optional(),
  isolation: z.object({ id: z.string() }).optional(),
  criteria: z.array(z.object({ outcome, checks: z.array(z.string()) })).optional(),
  unfinished: z.array(key),
  gaps: z.array(z.string()),
  concerns: z.array(z.unknown()).optional(),
  error: z.string().optional(),
  checks: z
    .array(
      z.object({
        id: key,
        outcome,
        reason: z.string(),
        attempts: z.int().positive().max(3),
        replayArtifact: replaySchema.shape.name.optional(),
        movement: testChangesSchema.optional(),
        cases,
        confirmation: z.enum(["reproduced", "consistent", "changed", "unverified"]).optional(),
        comparison: z.enum(["regression", "improved", "still-failing", "unchanged", "uncertain"]).optional(),
      }),
    )
    .min(1)
    .max(40),
  bundle: z.object({
    include: modes,
    files: z.array(attachment).max(maxFiles - 4),
    attempts: z.array(observation).min(1).max(120),
  }),
})

function consistent(result: z.infer<typeof summary>) {
  if (
    result.trial &&
    (!result.source?.patch ||
      result.source.commit !== result.reference?.commit ||
      result.trial.checks.some(
        (t) => !result.checks.some((c) => c.id === t.id) && !result.unfinished.includes(t.id),
      ) ||
      (result.verdict === "pass" && !substantiated(result.trial, result.bundle.attempts)))
  )
    return false
  if (result.calibration?.state === "caught") {
    const first = result.checks[0]
    if (
      result.verdict !== "fail" ||
      result.error ||
      result.checks.length !== 1 ||
      !first ||
      first.id !== result.calibration.check ||
      !result.source?.patch ||
      result.source.commit !== result.reference?.commit ||
      !demonstratedFault(first, result.bundle.attempts)
    )
      return false
  }
  const seen = new Set<string>()
  const totals = { passed: 0, failed: 0, skipped: 0 }
  const links = new Set<string>()
  for (const c of result.checks) {
    if (seen.has(c.id)) return false
    seen.add(c.id)
    const measurements = result.bundle.attempts.filter((a) => a.check === c.id)
    if (measurements.length !== c.attempts || measurements[0]?.kind !== "candidate") return false
    if (
      !consistentReplay(
        result,
        c.replayArtifact,
        c,
        measurements,
        result.bundle.include === "summary"
          ? undefined
          : (a) => result.bundle.files.filter((f) => f.check === c.id && f.kind === a.kind),
      )
    )
      return false
    if (c.movement && (!result.reference || !equal(c.movement, testChanges(measurements)))) return false
    const t = measurements[0].tests
    if (t) for (const k of ["passed", "failed", "skipped"] as const) totals[k] += t[k]
    if (c.outcome === "pass" && !supportsPass(c, measurements, !!result.reference, c.cases)) return false
    if (result.verdict === "pass" && (c.outcome !== "pass" || c.cases?.some((x) => x.outcome !== "pass")))
      return false
    links.add(c.id)
    for (const x of c.cases ?? []) links.add(c.id + "/" + x.id)
  }
  if (
    result.changes?.added.some((g) => !seen.has(g.check)) ||
    result.tests.failed !== totals.failed ||
    result.tests.passed !== totals.passed ||
    result.tests.skipped !== totals.skipped
  )
    return false
  if (
    result.verdict === "pass" &&
    (result.error ||
      result.changes?.review ||
      result.gaps.length ||
      result.unfinished.length ||
      result.concerns?.length ||
      result.criteria?.some(
        (c) => c.outcome !== "pass" || !c.checks.length || c.checks.some((link) => !links.has(link)),
      ))
  )
    return false
  return true
}

const safeName = (s: string) =>
  documents.includes(s) ||
  s === manifestName ||
  /^(?:evidence|logs)\/[a-z][a-z0-9-]{0,47}-(?:candidate|confirmation|reference)-\d{2}\.(?:png|txt|csv|json|log)$/.test(
    s,
  )
const pretty = (value: unknown) => Buffer.from(JSON.stringify(value, null, 2) + "\n")
const privacy = "Test names and results can contain private text. Review before sharing."
const limits = "File hashes detect changes. They do not authenticate the author."
const localPath =
  /(?<![\w./-])(?:file:\/\/)?\/(?:home|Users|(?:private\/)?(?:tmp|var\/(?:tmp|folders))|var\/home|run\/user|root)\/[^\s<>"']+/g

export const portableText = (value: string) => value.replace(localPath, "[local path]")

function portable(w: Work, include: BundleMode, files: Attachment[]) {
  const details = receipt(w)
  const attempts = w.results.flatMap((r) =>
    r.attempts.map(({ check, kind, outcome, reason, durationMs, tests, replay }) => ({
      check,
      kind,
      outcome,
      reason,
      durationMs,
      tests,
      replay,
    })),
  )
  const data = {
    ...details,
    bundle: { include, files, attempts, orderHash: hash(JSON.stringify(w.plan.order)) },
  }
  // Keep the installed configuration, command lines and excerpts out of
  // ordinary handoffs. Labels may still contain private project terminology.
  return JSON.parse(
    JSON.stringify(data, (k, v) => {
      if (k === "diagnostics" && include !== "all") return undefined
      return typeof v === "string" ? portableText(v) : v
    }),
  ) as typeof data
}
type Packet = ReturnType<typeof portable>
const count = (r: Packet) =>
  `${r.tests.passed} passed · ${r.tests.failed} failed · ${r.tests.skipped} skipped`
function scope(r: Packet) {
  const selected = new Set([...r.checks.map((c) => c.id), ...r.unfinished]).size
  return [
    selected - r.unfinished.length + " of " + selected + " selected checks completed.",
    r.source.patch
      ? "Patch trial on the base commit · " +
        r.source.patch.files +
        " changed files. This is not a commit verification."
      : (r.source.trackedChanges ? "The checkout had tracked changes. " : "") +
        "Only committed files were tested.",
    r.source.patch && "Patched tree · " + r.source.patch.tree + " / Patch SHA-256 · " + r.source.patch.sha256,
    r.source.checkout !== r.source.commit &&
      "The checkout was at a different revision · " + r.source.checkout,
    r.unfinished.length && "Unfinished checks · " + r.unfinished.join(", "),
    r.omitted.length && "Outside this run · " + r.omitted.join(", "),
    ...(r.changes ? [changeLabel(r.changes), ...changeNotes(r.changes)] : []),
    r.trial &&
      "Private trial of work " +
        r.trial.id +
        ". A committed follow-up is still required to close the original request.",
    r.trial?.reference && "Earlier comparison revision · " + r.trial.reference,
    ...r.checks.flatMap((c) => {
      if (!c.replayArtifact) return []
      const attempts = r.bundle.attempts.filter((a) => a.check === c.id)
      const input = attempts[0]?.replay
      if (!input || attempts.some((a) => !a.replay)) return [c.id + " · Input replay incomplete."]
      const action = input.from || attempts.length > 1 ? "Reused" : "Recorded"
      return [c.id + " · " + action + " " + input.name + " · SHA-256 " + input.sha256]
    }),
    r.isolation &&
      "Diagnostic run for a regression in " +
        r.isolation.check +
        " · Original work " +
        r.isolation.id +
        ". Project status stays separate.",
    ...(r.concerns ?? []).map((c) => c.check + " · " + c.reason + " Earlier work · " + c.id),
    ...(r.calibration
      ? [
          "Test calibration · " + r.calibration.state + " · " + r.calibration.reason,
          "Deliberate change · " + r.calibration.title,
          "Expected failure · " + [r.calibration.failure].flat().join(" > "),
        ]
      : []),
    r.error,
  ].filter((line): line is string => !!line)
}
function comparison(c: Packet["checks"][number]) {
  return [
    c.confirmation && "Confirmation · " + c.confirmation,
    c.comparison && "Comparison · " + c.comparison,
  ]
    .filter(Boolean)
    .join("  /  ")
}
function brief(r: Packet) {
  const lines = [
    "# " + md(r.title),
    "",
    ...(r.calibration ? ["**Test reliability · " + md(r.calibration.state) + "**", ""] : []),
    (r.calibration ? "Modified copy · " : "") + `**${md(r.verdict)}** · ${md(r.project)} · ${md(count(r))}`,
    "",
    "Work · " + md(r.id) + " · " + md(r.ended!),
    "",
    "Revision · " + md(r.source.ref) + " · " + md(r.source.commit),
    ...(r.reference ? ["", "Reference · " + md(r.reference.ref) + " · " + md(r.reference.commit)] : []),
    "",
    ...scope(r).map((s) => "- " + md(s)),
    "",
  ]
  if (r.criteria?.length)
    lines.push(
      "## Acceptance criteria",
      "",
      ...r.criteria.map(
        (c) => `- **${md(c.outcome)}** · ${md(c.text)} · ${md(c.checks.join(", ") || "No check assigned")}`,
      ),
      "",
    )
  for (const c of r.checks) {
    lines.push("## " + md(c.title) + " · " + md(c.id), "", "**" + md(c.outcome) + "** · " + md(c.reason), "")
    if (comparison(c)) lines.push(md(comparison(c)), "")
    for (const { label, names } of changeGroups(c.movement))
      for (const name of names) lines.push("- **" + label + "** · " + md(name))
    for (const t of c.cases ?? []) {
      lines.push(`- **${md(t.outcome)}** · ${md(c.id + "/" + t.id)} · ${md(t.title)}`)
      if (t.reason) lines.push("  " + md(t.reason))
      for (const f of r.bundle.files.filter(
        (f) => f.check === c.id && f.kind === "candidate" && t.artifacts?.includes(f.name),
      ))
        lines.push(`  - [${md(f.name)}](${f.path})`)
    }
    if (!c.movement) for (const name of c.failures) lines.push("- " + md(name))
    for (const f of r.bundle.files.filter((f) => f.check === c.id))
      lines.push(`- ${md(f.kind)} · [${md(f.name)}](${f.path})`)
    lines.push("")
  }
  return lines.concat(privacy, "", limits, "").join("\n")
}

const escape = (text: string) =>
  text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;")
const badge = (value: string) => `<strong class="status ${escape(value)}">${escape(value)}</strong>`
function comparisonFiles(r: Packet, check: string) {
  const attempts = r.bundle.attempts
    .filter((a) => a.check === check)
    .map((a) => ({
      kind: a.kind,
      artifacts: r.bundle.files.filter((f) => f.check === check && f.kind === a.kind),
    }))
  const pairs = pairFiles(check, attempts)
  const different = pairs.filter((p) => p.status !== "same")
  if (!different.length) return ""
  const link = (f: Attachment | undefined, label: string) =>
    f
      ? `<a href="${f.path}">${escape(label)}${f.path.endsWith(".png") ? `<img loading="lazy" src="${f.path}" alt="">` : ""}</a>`
      : `<span>${escape(label)} · No file</span>`
  const views = different.map((p) => {
    const [a, b] = sides(p.against, !!r.source.patch, !!r.calibration)
    return `<p>${escape(p.name)}</p><div class="pair">${link(p.left, a)}${link(p.right, b)}</div>`
  })
  return `<details class="pairs"><summary>Compare evidence · ${different.length} of ${pairs.length} different or unpaired</summary>
    <p class="muted">Matched by check and full filename. File differences alone do not determine the verdict.</p>${views.join("")}</details>`
}

function html(r: Packet) {
  const e = escape
  const files = (check: string, kind: Attempt["kind"]) =>
    r.bundle.files
      .filter((f) => f.check === check && f.kind === kind)
      .map(
        (f) =>
          `<a href="${f.path}">${f.path.endsWith(".png") ? `<img loading="lazy" src="${f.path}" alt="">` : ""}${e(f.name)}</a>`,
      )
      .join("")
  return `<!doctype html><html lang="en"><head><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src 'self' file:; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'">
<meta name="viewport" content="width=device-width, initial-scale=1"><title>${e(r.title)} · QA Workbench</title>
<style>
*{box-sizing:border-box}body{margin:auto;max-width:970px;padding:24px clamp(16px,5vw,56px);font:16px/1.5 system-ui,sans-serif;color:#142b36;background:#fafbf9;overflow-wrap:anywhere}
header,nav,.line{display:flex;flex-wrap:wrap;align-items:baseline;gap:8px 16px}header{justify-content:space-between;border-bottom:1px solid #bdcbc9;padding-bottom:16px}
a{color:#095e75;text-underline-offset:3px}a:hover{color:#003345}h1{font-size:clamp(26px,4vw,40px);line-height:1.15;margin:24px 0 18px;letter-spacing:-.03em}
h2{font-size:21px;margin:30px 0 10px}h3{margin:0;font-size:18px}p,ul{margin:8px 0}li+li{margin-top:5px}
code,.muted,footer,nav{color:#455e65;font-size:14px}code{font:13px ui-monospace,monospace}
.status{background:#ffefd2;color:#764600;padding:2px 9px;border-radius:4px;text-transform:uppercase;letter-spacing:.04em;font-size:13px}
.pass,.caught{background:#d9f3e8;color:#08543e}.fail,.missed{background:#fce0dd;color:#9e271e}
article{background:white;border:1px solid #cddad8;border-radius:9px;padding:18px;margin:12px 0;break-inside:avoid}
section>.line,.attempt,footer{border-top:1px solid #d5dfdd;margin-top:12px;padding-top:12px}
.files{display:flex;gap:10px 20px;align-items:start;flex-wrap:wrap}.files a{max-width:min(100%,245px);font-size:14px}
img{display:block;width:100%;max-height:200px;object-fit:contain;object-position:left top;margin:8px 0;border:1px solid #ccd7d3}
.pairs{padding:10px 12px;border-radius:6px;background:#eff5f5;margin:12px 0}.pairs summary{cursor:pointer;color:#095e75;font-weight:600}.pair{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:12px}.pair img{max-height:460px;object-position:center top;background:white}.pairs p{font-size:14px}
@media print{body{padding:0}nav{display:none}a{color:inherit}}
</style></head><body>
<header><strong>QA Workbench &nbsp; / &nbsp; ${e(r.project)}</strong><nav><a href="brief.md">Markdown</a><a href="receipt.json">Receipt</a><a href="manifest.json">File hashes</a></nav></header>
<main><h1>${e(r.title)}</h1>
${r.calibration ? `<div class="line">Test reliability ${badge(r.calibration.state)}</div><p>${e(r.calibration.reason)}</p>` : ""}
<div class="line">${r.calibration ? "Modified copy " : ""}${badge(r.verdict)}<b>${e(count(r))}</b></div>
<p class="muted">Candidate test counts · Completed ${e(r.ended!.replace("T", " ").replace(/\.\d{3}Z$/, " UTC"))}</p>
<h2>Scope</h2><p>Revision · ${e(r.source.ref)} <code>${e(r.source.commit)}</code></p>
${r.reference ? `<p>Reference · ${e(r.reference.ref)} <code>${e(r.reference.commit)}</code></p>` : ""}
${scope(r)
  .map((s) => `<p>${e(s)}</p>`)
  .join("")}
${
  r.criteria?.length
    ? `<section><h2>Acceptance criteria</h2>${r.criteria
        .map(
          (c) =>
            `<div class="line">${badge(c.outcome)}<span>${e(c.text)}</span><small>${c.checks.map((link) => `<a href="#check/${e(link)}">${e(link)}</a>`).join(", ") || "No check assigned"}</small></div>`,
        )
        .join("")}</section>`
    : ""
}
<h2>Check results</h2>
${r.checks
  .map(
    (
      c,
    ) => `<article id="check/${e(c.id)}"><div class="line">${badge(c.outcome)}<h3>${e(c.title)}</h3><code>${e(c.id)}</code></div>
<p>${e(c.reason)}</p>${comparison(c) ? `<p><b>${e(comparison(c))}</b></p>` : ""}
${changeGroups(c.movement)
  .flatMap(({ label, names }) => names.map((name) => `<p><b>${label}</b> · ${e(name)}</p>`))
  .join("")}
${(c.cases ?? [])
  .map(
    (
      t,
    ) => `<p class="line" id="check/${e(c.id + "/" + t.id)}">${badge(t.outcome)} <b>${e(t.title)}</b> <code>${e(t.id)}</code>${t.reason ? `<span>${e(t.reason)}</span>` : ""}
${r.bundle.files
  .filter((f) => f.check === c.id && f.kind === "candidate" && t.artifacts?.includes(f.name))
  .map((f) => `<a href="${f.path}">${e(f.name)}</a>`)
  .join(" ")}</p>`,
  )
  .join("")}
${comparisonFiles(r, c.id)}
${r.bundle.attempts
  .filter((a) => a.check === c.id)
  .map(
    (a) => `<div class="attempt">
<div class="line"><b>${e(a.kind)}</b><span>${e(a.outcome)} · ${e(String(a.durationMs))} ms</span></div>
${a.kind !== "candidate" ? `<p>${e(a.reason)}</p>` : ""}
${a.tests?.failures.length ? `<ul>${a.tests.failures.map((s) => `<li>${e(s)}</li>`).join("")}</ul>` : ""}
<div class="files">${files(a.check, a.kind)}</div></div>`,
  )
  .join("")}</article>`,
  )
  .join("")}
</main><footer>Work <code>${e(r.id)}</code> · ${r.bundle.files.length} of ${r.evidence} recorded files included · ${e(r.bundle.include)}
<p>${privacy} ${limits}</p></footer></body></html>`
}

export function exportBundle(w: Work, include: BundleMode = "summary"): Buffer {
  return pack(workFiles(w, include))
}
export function workFiles(w: Work, include: BundleMode) {
  if (!modes.safeParse(include).success) throw new InputError("Choose summary, evidence or all.")
  if (!w.ended || w.current || w.verdict === "queued" || w.verdict === "running")
    throw new InputError("Wait for the work to finish before exporting.")
  if (w.integrity || !auditEvidence(w).intact)
    throw new InputError("Missing or changed evidence. Check the original work before exporting.")
  const files: Record<string, Buffer> = {}
  const entries: Attachment[] = []
  let total = 22
  function add(name: string, data: Buffer) {
    if (!safeName(name) || files[name]) throw new InputError("Unexpected bundle filename.")
    total += data.length + 76 + 2 * name.length
    if (!data.length || data.length > fileLimit || total > bundleLimit)
      throw new InputError("Bundle too large. Use a smaller selection or a summary (96 MiB maximum).")
    files[name] = data
  }
  for (const result of w.results)
    for (const a of result.attempts) {
      for (const [i, artifact] of a.artifacts.entries()) {
        const log = artifact.name.endsWith(".log")
        if (include === "summary" || (include === "evidence" && log)) continue
        const ext = artifact.name.split(".").at(-1)
        const path = `${log ? "logs" : "evidence"}/${a.check}-${a.kind}-${String(i).padStart(2, "0")}.${ext}`
        add(path, evidence(w.id, a, i))
        entries.push({ ...artifact, check: a.check, kind: a.kind, path })
      }
    }
  const packet = portable(w, include, entries)
  add("receipt.json", pretty(packet))
  add("index.html", Buffer.from(html(packet)))
  add("brief.md", Buffer.from(brief(packet)))
  add(
    manifestName,
    pretty({
      format,
      id: w.id,
      include,
      files: Object.entries(files).map(([path, bytes]) => ({
        path,
        size: bytes.length,
        sha256: hash(bytes),
      })),
    }),
  )
  return files
}

export function verifyBundle(buffer: Buffer): BundleAudit {
  const audit: BundleAudit = { intact: false, checked: 0, evidence: 0, logs: 0, reasons: [] }
  try {
    const { files, seen, json, checkHeaders } = unpack(buffer, safeName)
    if (![...documents, manifestName].every((name) => seen.has(name)))
      throw new InputError("The handoff is missing a required document.")
    const listingData = json(manifestName),
      receiptData = json("receipt.json")
    // Bound the number of schema checks even for invalid, tightly packed JSON.
    if (
      listingData?.files?.length > maxFiles ||
      receiptData?.bundle?.files?.length > maxFiles ||
      receiptData?.bundle?.attempts?.length > 120 ||
      receiptData?.checks?.length > 40
    )
      throw new InputError("Too many entries in the manifest or receipt.")
    const listing = manifest.parse(listingData)
    const result = summary.parse(receiptData)
    audit.id = listing.id
    audit.include = listing.include
    if (listing.id !== result.id || listing.include !== result.bundle.include)
      throw new InputError("Receipt and manifest disagree about the work or export mode.")
    const attempts = new Set(result.bundle.attempts.map((a) => a.check + "/" + a.kind))
    if (
      !consistent(result) ||
      attempts.size !== result.bundle.attempts.length ||
      result.bundle.attempts.some((a) => !result.checks.some((c) => c.id === a.check)) ||
      result.checks.some((c) => !attempts.has(c.id + "/candidate"))
    )
      throw new InputError("The receipt has inconsistent checks or attempts.")
    const expected = new Map(result.bundle.files.map((f) => [f.path, f]))
    if (
      expected.size !== result.bundle.files.length ||
      expected.size > result.evidence ||
      (listing.include === "all" && expected.size !== result.evidence) ||
      (listing.include === "summary" && expected.size)
    )
      throw new InputError("The receipt has inconsistent file counts.")
    seen.delete(manifestName)
    for (const record of listing.files) {
      const bytes = files[record.path]
      if (
        !seen.delete(record.path) ||
        !bytes ||
        bytes.length !== record.size ||
        hash(Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength)) !== record.sha256
      )
        throw new InputError("A listed file is missing, duplicated or changed.")
      if (!documents.includes(record.path)) {
        const f = expected.get(record.path)
        const log = record.path.startsWith("logs/")
        if (
          !f ||
          (result.checks.some((c) => c.id === f.check && c.replayArtifact === f.name) &&
            !replayJSON(bytes)) ||
          f.sha256 !== record.sha256 ||
          f.size !== record.size ||
          !record.path.startsWith(`${log ? "logs" : "evidence"}/${f.check}-${f.kind}-`) ||
          !attempts.has(f.check + "/" + f.kind) ||
          (log && listing.include !== "all") ||
          log !== record.path.endsWith(".log") ||
          !f.name.endsWith("." + record.path.split(".").at(-1))
        )
          throw new InputError("An attachment does not match the receipt.")
        expected.delete(record.path)
        if (log) audit.logs++
        else audit.evidence++
      }
      audit.checked++
    }
    if (seen.size || expected.size) throw new InputError("The report contains unlisted or missing files.")
    checkHeaders()
    audit.intact = true
  } catch (error) {
    audit.reasons.push(error instanceof InputError ? error.message : "Invalid ZIP, manifest or receipt.")
  }
  return audit
}
