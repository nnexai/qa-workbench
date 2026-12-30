import { isDeepStrictEqual as equal } from "node:util"
import { z } from "zod"
import { intactScreen, phoneReceipt } from "../android/evidence.ts"
import { summarizeSite } from "./site-summary.ts"
import { collectionFiles, savedAssessment, savedTestsSchema } from "../collection-handoff.ts"
import { InputError } from "../model.ts"
import { parseJson } from "../request-json.ts"
import { bundleLimit, fileLimit, maxFiles, pack, unpack, type Files } from "../proof-zip.ts"
import { portableText, verifyBundle, workFiles } from "../work/export.ts"
import { isolationProblem, regression } from "../work/isolation-proof.ts"
import { sameReplay } from "../work/replay.ts"
import type { CheckResult, Attempt } from "../work/types.ts"
import { hash } from "../work/projects.ts"
import { checkedResult, type Verification, type Target as Subject } from "./result.ts"
import type { Verified } from "./run.ts"
import { brief, overview } from "./view.ts"

const names = ["index.html", "brief.md", "verification.json"]
const manifest = "manifest.json"
const format = "qa.verification.bundle/v1"
const include = z.enum(["summary", "evidence"])
const digest = z.string().regex(/^[a-f0-9]{64}$/)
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
const proofRoot = /^(?:proof\/[0-9]{2}\/|(?:controls|probes)\/[0-9]{2}\/[0-9]{2}\/)/
function safe(name: string) {
  if (names.includes(name) || name === manifest) return true
  const root = proofRoot.exec(name)?.[0]
  if (!root) return false
  const path = name.slice(root.length)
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
    /^runs\/[0-9a-f-]{36}\/(?:brief\.md|findings(?:\.schema)?\.json|shot-\d+\.png)$/.test(path) ||
    /^(?:0[1-9]|1\d|2[0-4])\.png$/.test(path)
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
  const clean = portable(checkedResult(result))
  // Several journeys can hold more screenshots than one ZIP. Say so before
  // copying them, and name what still works.
  const screens = clean.items.flatMap((s) => s.rows).reduce((n, r) => n + (r.screen?.size ?? 0), 0)
  if (mode === "evidence" && screens > bundleLimit)
    throw new InputError(
      "The screenshots need " + Math.ceil(screens / 1024 ** 2) +
        " MiB and an evidence ZIP holds 96 MiB. Export a summary, or split the Android journeys into two suites. The screenshots stay in the local report.",
    )
  add("verification.json", pretty(clean))
  add("index.html", Buffer.from(overview(clean, mode === "evidence")))
  add("brief.md", Buffer.from(brief(clean)))
  for (const proof of proofs) {
    if ("android" in proof) {
      const item = clean.items.find((t) => t.kind === "android" && t.proof?.folder === proof.folder)
      check(item)
      add(proof.folder + "receipt.json", pretty(phoneReceipt(clean.id, item)))
      for (const row of item.rows) if (row.screen) {
        const file = proof.android[row.screen.file]
        check(file && intactScreen(row.screen, bytes(file)))
        if (mode === "evidence") add(proof.folder + row.screen.file, file)
      }
      continue
    }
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
      equal(r.changes, s.changes) &&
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
            equal(row.movement, observed.movement) &&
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

function checkChallenge(s: Subject, main: Files, subset: (folder: string) => Files, mode: Inclusion) {
  if (!s.challenge) return
  const baseline = parse(main["receipt.json"])
  check(baseline.profile === s.challenge.profile)
  for (const f of s.challenge.faults) {
    if (!f.proof) continue
    const trial = subset(f.proof.folder)
    const audit = verifyBundle(pack(trial))
    check(audit.intact && audit.id === f.work && audit.include === mode)
    const r = parse(trial["receipt.json"])
    const c = r.calibration
    check(
      r.project === s.id &&
        r.profile === s.challenge.profile &&
        r.source?.commit === s.commit &&
        r.reference?.commit === s.commit &&
        r.source?.patch?.sha256 === f.patch &&
        r.patchIntact === true &&
        r.evidence === f.proof.verified &&
        c?.id === f.id &&
        c.check === f.check &&
        c.state === f.state &&
        c.reason === f.reason &&
        c.title === f.title &&
        c.fingerprint === f.fingerprint,
    )
    if (["caught", "missed", "different"].includes(f.state)) {
      const clean = baseline.bundle.attempts.find(
        (a: { check: string; kind: string }) => a.check === f.check && a.kind === "candidate",
      )
      check(
        clean?.outcome === "pass" &&
          !!clean?.tests?.namesHash &&
          clean.tests.namesHash === r.bundle.attempts[0]?.tests?.namesHash &&
          sameReplay(clean, r.bundle.attempts[0], baseline.id),
      )
    }
  }
}
// An offline packet can establish agreement of the measured test identities,
// outcomes, step order and linked receipts. Git ancestry is checked locally.
function checkInvestigation(s: Subject, main: Files, subset: (folder: string) => Files, mode: Inclusion) {
  const d = s.investigation
  if (!d || !("probes" in d)) return
  const original = parse(main["receipt.json"])
  const first = original.checks.find((r: CheckResult) => r.id === d.check)
  const attempts = original.bundle.attempts.filter((a: Attempt) => a.check === d.check)
  check(original.verdict === "fail" && !original.error && first?.attempts === 3)
  const match = regression({ ...first, attempts })
  check(match)
  let run: string | undefined
  for (const [i, p] of d.probes.entries()) {
    const files = subset(p.proof.folder)
    const audit = verifyBundle(pack(files))
    check(audit.intact && audit.include === mode && audit.id === p.id)
    const r = parse(files["receipt.json"])
    if (!i) run = z.uuidv4().parse(r.isolation?.run)
    const claim = r.checks[0]
    check(
      r.project === s.id &&
        r.profile === original.profile &&
        r.source?.commit === p.commit &&
        !r.source?.patch &&
        !r.reference &&
        !r.calibration &&
        !r.trial &&
        !r.error &&
        !r.unfinished?.length &&
        r.evidence === p.proof.verified &&
        r.verdict === p.outcome &&
        equal(r.isolation, {
          id: s.work,
          check: d.check,
          limit: d.limit,
          stamp: d.stamp,
          run,
          step: i + 1,
        }) &&
        r.checks.length === 1 &&
        claim?.id === d.check &&
        !claim.comparison &&
        claim.outcome === p.outcome &&
        claim.attempts === 2 &&
        sameReplay(attempts[0], r.bundle.attempts[0], original.id) &&
        !isolationProblem({ ...claim, attempts: r.bundle.attempts }, match.target),
    )
  }
}

function checkCollection(s: Subject, nested: Files, mode: Inclusion, window?: Verification["releaseWindow"]) {
  const body = parse(nested["findings.json"])
  check(body?.tests?.length <= 10000 && body?.results?.length <= 10000)
  const saved = savedTestsSchema.parse(body)
  const assessment = savedAssessment(saved.tests, saved.missingSummaries)
  check(saved.ready === assessment.ready && equal(saved.summary, assessment.summary))
  check(saved.tests.length === s.rows.length && saved.results.length === s.proof?.verified)
  const expected = new Set(["brief.md", "findings.json", "findings.schema.json"])
  const ids = new Set<string>()
  for (const { folder, result } of saved.results) {
    if (s.release) {
      check(s.release.before.status === "match" && Date.parse(s.release.before.at) <= Date.parse(result.run.started))
      if (s.release.after && result.run.ended)
        check(Date.parse(s.release.after.at) >= Date.parse(result.run.ended))
    }
    // The suite-wide readings must surround every run, not only guarded sites.
    for (const { before, after } of window?.checks ?? []) {
      check(before && Date.parse(before.at) <= Date.parse(result.run.started))
      if (after && result.run.ended) check(Date.parse(after.at) >= Date.parse(result.run.ended))
    }
    const id = result.run.id
    check(folder === "runs/" + id + "/" && !ids.has(id))
    ids.add(id)
    check(s.rows.some((row) => row.run === id && row.status === result.run.verdict))
    check(!result.correction && result.run.effect !== "commit")
    if (s.kind === "environment") check(result.run.environment === s.id)
    const observations = result.passed.flatMap((g) => g.observations)
    check(
      result.passed.every((g) => g.status === "pass" && g.observations.length > 0) &&
        observations.every((o) => o.status === "pass"),
    )
    if (result.run.verdict === "pass") {
      const { required, reached, missing, gaps } = result.coverage
      const refs = new Set(observations.map((o) => o.ref))
      check(
        !result.findings.length &&
          required > 0 &&
          required === reached &&
          required <= observations.length &&
          !missing.length &&
          !gaps.length &&
          !result.criteria?.some(
            (c) =>
              !c.results.length || c.results.some((r) => r.status !== "pass" || !r.ref || !refs.has(r.ref)),
          ),
      )
    }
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
    if (row.site) {
      const proof = saved.results.find((p) => p.result.run.id === row.run)
      check(proof && equal(row.site, summarizeSite(proof.result)))
    }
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
    const v = checkedResult(result)
    check(entry.id === v.id)
    const folders = new Set<string>()
    const subset = (folder: string) => {
      check(!folders.has(folder))
      folders.add(folder)
      return Object.fromEntries(
        Object.entries(files)
          .filter(([name]) => name.startsWith(folder))
          .map(([name, value]) => [name.slice(folder.length), value]),
      )
    }
    for (const s of v.items) {
      if (!s.proof) {
        check(!s.challenge?.faults.some((f) => f.proof))
        continue
      }
      const nested = subset(s.proof.folder)
      if (s.kind === "project") {
        checkProject(s, nested, entry.include)
        checkChallenge(s, nested, subset, entry.include)
        checkInvestigation(s, nested, subset, entry.include)
      } else if (s.kind === "android") {
        check(equal(parse(nested["receipt.json"]), phoneReceipt(v.id, s)))
        let expected = 1
        if (entry.include === "evidence") {
          for (const r of s.rows) if (r.screen) {
            const file = nested[r.screen.file]
            check(file && intactScreen(r.screen, bytes(file)), "An Android screenshot is missing or changed.")
            expected++
          }
        }
        check(Object.keys(nested).length === expected)
      } else checkCollection(s, nested, entry.include, v.releaseWindow)
    }
    check(
      Object.keys(files).every((name) => {
        const root = proofRoot.exec(name)?.[0]
        return !root || folders.has(root)
      }),
    )
    checkHeaders()
    Object.assign(audit, {
      intact: true,
      id: v.id,
      verdict: v.verdict,
      ready: v.ready,
      include: entry.include,
    })
  } catch (e) {
    audit.reasons.push(e instanceof InputError ? e.message : "Not an intact QA verification bundle.")
  }
  return audit
}
