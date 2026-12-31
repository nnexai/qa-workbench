import { isDeepStrictEqual as equal } from "node:util"
import { z } from "zod"
import { InputError, key } from "../model.ts"
import { packageSchema } from "../android/spec.ts"
import { guestBinding } from "../android/backend.ts"
import { deviceNames, readDevice } from "../android/emulator/device.ts"
import { completeTraffic, stagingProof } from "../android/staging-spec.ts"
import { siteSummary } from "./site-summary.ts"
import { maxPhones, maxSites } from "./deployments.ts"
import { releasePlanSchema, releaseSampleSchema, releaseSchema } from "./release-guard.ts"
import { releaseWindowSchema, validWindow } from "./release-window-types.ts"
import { changeSummary, testChangesSchema } from "../work/change-types.ts"
import { challengeSchema, challengeVerdict, validChallenge } from "./challenge-types.ts"
import { investigationSchema, validInvestigation } from "./investigation-types.ts"

// The position of a target names its proof in the report and the ZIP.
export const proofFolder = (index: number) => "proof/" + String(index + 1).padStart(2, "0") + "/"

const digest = z.string().regex(/^[a-f0-9]{64}$/)
const commit = z.string().regex(/^[a-f0-9]{40}(?:[a-f0-9]{24})?$/)
const label = z.string().max(4096)
const verdict = z.enum(["pass", "fail", "review", "cancelled", "inconclusive"])
const counts = { passed: z.int().nonnegative(), failed: z.int().nonnegative() }
const criterion = z.strictObject({
  text: label,
  outcome: z.enum(["pass", "fail", "review", "inconclusive"]),
  checks: z.array(label),
})
const subject = z.strictObject({
  id: key,
  kind: z.enum(["project", "collection", "environment", "android"]),
  title: label,
  verdict,
  work: z.uuidv4().optional(),
  view: label.optional(),
  release: z.strictObject({
    plan: releasePlanSchema,
    before: releaseSampleSchema,
    attempts: z.int().positive().max(61),
    after: releaseSampleSchema.optional(),
  }).optional(),
  android: z.strictObject({
    package: packageSchema,
    version: z.string().min(1).max(128),
    sha256: digest,
    identity: digest,
    size: z.int().positive().max(160 * 1024 * 1024),
    device: z.enum(deviceNames),
    staging: stagingProof.optional(),
    guest: guestBinding.extend({
      requests: z.int().min(0).max(8), delivered: z.int().min(0).max(8), bytes: z.int().min(0).max(8 * 256 * 1024),
    }).optional(),
    steps: z.int().min(1).max(24),
    // Absent unless a second phone was launched after a stalled cold boot.
    bootRetry: z.literal(true).optional(),
  }).optional(),
  commit: commit.optional(),
  checkout: commit.optional(),
  trackedChanges: z.boolean().optional(),
  patchOrigin: z.enum(["tracked", "file"]).optional(),
  reference: commit.optional(),
  changes: changeSummary.optional(),
  challenge: challengeSchema.optional(),
  investigation: investigationSchema.optional(),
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
      site: siteSummary.optional(),
      screen: z.strictObject({
        file: z.string().regex(/^(?:0[1-9]|1\d|2[0-4])\.png$/),
        size: z.int().positive().max(4 * 1024 * 1024),
        sha256: digest,
      }).optional(),
      simulated: z.literal(true).optional(),
      failures: z.array(z.string()).optional(),
      movement: testChangesSchema.optional(),
      comparison: label.optional(),
      confirmation: label.optional(),
    }),
  ),
})
export type Target = z.infer<typeof subject>
const previous = z.strictObject({
  id: z.uuidv4(),
  verdict,
  targets: z
    .array(subject.pick({ kind: true, id: true, verdict: true, commit: true }).extend({
      apk: digest.optional(), release: releaseSchema.shape.expected.optional(),
    }))
    .min(1)
    .max(40),
})
export type Previous = z.infer<typeof previous>
const envelope = z.strictObject({
  format: z.literal("qa.verification/v1"),
  id: z.uuidv4(),
  title: label,
  stamp: digest,
  started: z.iso.datetime(),
  ended: z.iso.datetime(),
  verdict,
  ready: z.boolean(),
  previous: previous.optional(),
  releaseWindow: releaseWindowSchema.optional(),
  summary: z.strictObject({
    ...counts,
    targets: z.int().positive(),
    review: z.int().nonnegative(),
    inconclusive: z.int().nonnegative(),
    cancelled: z.int().nonnegative(),
  }),
  items: z.array(subject).min(1).max(40),
})

export type Verification = z.infer<typeof envelope>
type Verdict = Verification["verdict"]

export function overall(statuses: Verdict[]): Verdict {
  if (!statuses.length) return "inconclusive"
  for (const s of ["cancelled", "fail", "inconclusive", "review"] as const) if (statuses.includes(s)) return s
  return statuses.every((s) => s === "pass") ? "pass" : "inconclusive"
}
export function totals(items: Pick<Target, "verdict">[]) {
  const count = (v: Verdict) => items.filter((i) => i.verdict === v).length
  const verdict = overall(items.map((i) => i.verdict))
  return {
    verdict,
    ready: verdict === "pass",
    summary: {
      targets: items.length,
      passed: count("pass"),
      failed: count("fail"),
      inconclusive: count("inconclusive"),
      review: count("review"),
      cancelled: count("cancelled"),
    },
  }
}
// Stored results and portable reports obey the same rules. Validate the
// recorded decision before a fresh evidence check can recalculate totals.
export function checkedResult(input: unknown) {
  const v = envelope.parse(input)
  const prior = v.previous
  if (
    prior &&
    (prior.id === v.id ||
      prior.targets.length !== v.items.length ||
      prior.verdict !== overall(prior.targets.map((t) => t.verdict)) ||
      prior.targets.some((t, i) => t.kind !== v.items[i]?.kind || t.id !== v.items[i]?.id || (t.apk && t.kind !== "android")))
  )
    throw new InputError("The previous report does not match these targets.")
  const expected = totals(v.items)
  if (expected.verdict !== v.verdict || expected.ready !== v.ready || !equal(expected.summary, v.summary))
    throw new InputError("The reported totals or verdict disagree with the individual results.")
  const subjects = new Set<string>()
  const mismatch = () => {
    throw new InputError("The reported target does not match its rows and proof.")
  }
  // A suite holds deployments only. No browser run or release reading can
  // count for two sites, and the phones keep the first places. One app has one
  // build, so a pass can never combine journeys from two releases of it. One
  // computer runs them all, so they also share one kind of emulator.
  const sites = v.items.filter((s) => s.kind === "environment")
  const phones = v.items.filter((s) => s.kind === "android").length
  const builds = v.items.flatMap((s) => (s.android ? [s.android] : []))
  if (sites.length || phones) {
    const runs = sites.flatMap((s) => s.rows.flatMap((r) => (r.run ? [r.run] : [])))
    const bindings = sites.flatMap((s) => (s.release ? [s.release.plan.binding] : []))
    if (
      sites.length + phones !== v.items.length ||
      sites.length > maxSites ||
      phones > maxPhones ||
      v.items.slice(0, phones).some((s) => s.kind !== "android") ||
      builds.some((a) => builds.some((b) => a.package === b.package && a.sha256 !== b.sha256)) ||
      new Set(builds.map((a) => readDevice(a.device).emulator)).size > 1 ||
      new Set(runs).size !== runs.length ||
      new Set(bindings).size !== bindings.length
    )
      mismatch()
  }
  for (const [i, s] of v.items.entries()) {
    const id = s.kind + "/" + s.id
    if (subjects.has(id) || new Set(s.rows.map((r) => r.id)).size !== s.rows.length) mismatch()
    subjects.add(id)
    if (s.release) {
      const { before, after } = s.release
      if (s.kind !== "environment" ||
          (before.status !== "match" && (after || s.rows.some((r) => r.run))) ||
          (before.status === "match" && before.http !== 200) ||
          (after?.status === "match" && after.http !== 200) ||
          (s.verdict === "pass" && (before.status !== "match" || after?.status !== "match")) ||
          Date.parse(before.at) < Date.parse(v.started) || Date.parse(before.at) > Date.parse(v.ended) ||
          (after && (Date.parse(after.at) < Date.parse(before.at) || Date.parse(after.at) > Date.parse(v.ended))))
        mismatch()
    }
    if (s.kind !== "android" && (s.android || s.rows.some((r) => r.screen))) mismatch()
    if (s.investigation && !validInvestigation(s, i)) mismatch()
    if (s.proof && s.proof.folder !== proofFolder(i)) mismatch()
    for (const row of s.rows) {
      if (row.site && (s.kind !== "environment" || !row.run || !s.proof ||
        (row.status === "pass" && (row.site.reached !== row.site.required || !row.site.reached ||
          row.site.counts.review || row.site.counts.fail || row.site.counts.inconclusive)))) mismatch()
      if (!row.movement) continue
      const { nowPassing, stillFailing, newFailures } = row.movement
      const failed = [...stillFailing, ...newFailures]
      if (
        s.kind !== "project" ||
        !s.proof ||
        !s.reference ||
        !equal(failed.sort(), [...(row.failures ?? [])].sort()) ||
        (!nowPassing.length && !failed.length) ||
        new Set([...nowPassing, ...failed]).size !== nowPassing.length + failed.length ||
        (failed.length ? row.status !== "fail" || row.confirmation !== "reproduced" : row.status !== "pass")
      )
        mismatch()
    }
    if (s.kind === "project") {
      if (
        s.challenge &&
        (s.patch ||
          !s.commit ||
          !s.work ||
          !validChallenge(
            s.challenge,
            s.rows.map((r) => r.id),
            i,
          ) ||
          overall([s.verdict, challengeVerdict(s.challenge)]) !== s.verdict)
      )
        mismatch()
      if (s.changes?.added.some((g) => !s.rows.some((r) => r.id === g.check))) mismatch()
      if ((s.proof && (!s.work || !s.commit)) || s.rows.some((r) => !!r.run)) mismatch()
    } else {
      const runs = s.rows.flatMap((r) => (r.run ? [r.run] : []))
      if (
        s.work ||
        s.commit ||
        s.patch ||
        s.criteria ||
        s.tests ||
        s.reference ||
        s.changes ||
        s.challenge ||
        new Set(runs).size !== runs.length
      )
        mismatch()
      if (s.kind === "android") {
        const guest = s.android?.guest
        const stage = s.android?.staging
        const network = s.android && readDevice(s.android.device).network
        if (s.android?.bootRetry && !s.proof) mismatch()
        if (!!stage !== (network === "staging")) mismatch()
        if (stage && (
          stage.traffic.length !== stage.policy.routes.length ||
          stage.traffic.some((row, i) => row.delivered > row.received || row.received > stage.policy.routes[i]!.limit) ||
          (stage.verification !== "not requested") !== !!stage.policy.verify ||
          (stage.cleanup !== "not requested") !== !!stage.policy.cleanup ||
          stage.cleanup === "pending" ||
          (stage.cleanup !== "not requested" && !stage.requiresCommit) ||
          (stage.verification === "mismatch" && !["fail", "cancelled"].includes(s.verdict)) ||
          (!stage.policy.screenshots && s.rows.some((r) => r.screen)) ||
          (s.verdict === "pass" && (!completeTraffic(stage) ||
            (stage.policy.verify && stage.verification !== "matched") ||
            (stage.policy.cleanup && stage.cleanup !== "verified")))
        )) mismatch()
        if (!!guest !== (network === "guest JSON") ||
            (guest && (guest.delivered > guest.requests || guest.bytes > guest.delivered * 256 * 1024 ||
             guest.bytes < guest.delivered || (s.verdict === "pass" &&
               (!guest.delivered || guest.requests !== guest.delivered))))) mismatch()
        const screens = s.rows.filter((r) => r.screen)
        if (runs.length || (s.proof && (!s.android || s.proof.verified !== screens.length)) ||
            (s.android ? s.rows.length !== s.android.steps : s.rows.length) ||
            s.rows.some((r, n) => {
              const label = String(n + 1).padStart(2, "0")
              return r.id !== "step-" + label || !["pass", "fail", "inconclusive", "cancelled"].includes(r.status) ||
                !!r.simulated || !r.reason || (r.screen && r.screen.file !== label + ".png") ||
                ((r.status === "pass" || r.status === "fail") && !r.screen && (!stage || stage.policy.screenshots))
            })) mismatch()
      } else if (s.proof && s.proof.verified !== runs.length) mismatch()
    }
    if (s.rows.some((r) => r.status === "fail") && !["fail", "cancelled"].includes(s.verdict)) mismatch()
    if (
      s.verdict === "pass" &&
      (s.issues.length ||
        s.changes?.review ||
        (!s.proof?.verified && !(s.proof && s.android?.staging && !s.android.staging.policy.screenshots)) ||
        !s.rows.length ||
        s.rows.some(
          (r) =>
            r.status !== "pass" || r.failures?.length ||
            ((s.kind === "collection" || s.kind === "environment") && (!r.run || r.reason)),
        ) ||
        s.criteria?.some((c) => c.outcome !== "pass" || !c.checks.length) ||
        (s.kind === "project" && (!s.tests || s.tests.failed || s.tests.skipped)))
    )
      mismatch()
  }
  if (!validWindow(v)) mismatch()
  return v
}
