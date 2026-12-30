import { randomUUID } from "node:crypto"
import { measurePhone, phoneResult } from "../android/evidence.ts"
import type { JourneyResult } from "../android/driver.ts"
import type { Files } from "../proof-zip.ts"
import { beginBatch, beginDeployment, previewBatch, previewDeployment } from "../batch.ts"
import { getCollection } from "../collections.ts"
import { getMarker } from "../marker.ts"
import { savedTestsHandoff, savedTestsCode } from "../collection-handoff.ts"
import { explain, InputError, type Batch } from "../model.ts"
import { auditEvidence } from "../work/artifacts.ts"
import { submit, wait } from "../work/dispatch.ts"
import { prepareWork } from "../work/projects.ts"
import { forSignoff, work } from "../work/store.ts"
import { receipt } from "../work/summary.ts"
import { challenge, checkChallenge, unchangedControls, type Challenging } from "./challenge.ts"
import { challengeVerdict, type Challenge } from "./challenge-types.ts"
import { investigate, checkInvestigation, lostInvestigation, type Investigating } from "./investigation.ts"
import type { Investigation } from "./investigation-types.ts"
import { boundary } from "./investigation-notes.ts"
import type { Work, WorkPlan } from "../work/types.ts"
import {
  previewVerification,
  readyTests,
  type Change,
  type History,
  type Preview,
  type Subject,
} from "./plan.ts"

import { overall, proofFolder, totals, type Target, type Verification } from "./result.ts"
import { summarizeSite } from "./site-summary.ts"
import { awaitRelease, linkRelease } from "./release-check.ts"
import { sampleRelease } from "./release-guard.ts"
import { closeWindow, heldReason, linkPhone, linkWindow, openWindow } from "./release-window.ts"
import { opened, phoneCheck, type ReleaseWindow } from "./release-window-types.ts"
export type { Target, Verification } from "./result.ts"

type Verdict = Verification["verdict"]
type Project = Extract<Subject, { plan: WorkPlan }>
type Suite = Extract<Subject, { kind: "collection" | "environment"; plan: unknown }>
type Saved = ReturnType<typeof savedTestsHandoff>
type Row = Target["rows"][number]
type Proof = { folder: string; work: Work } | { folder: string; saved: Saved } | { folder: string; android: Files }
export type Verified = { result: Verification; proofs: Proof[] }
export type Progress = {
  id: string
  started: string
  title: string
  stamp: string
  // Set while the suite waits for its release checks.
  releaseWindow?: string
  targets: {
    kind: Subject["kind"]
    id: string
    title: string
    // The app of an Android journey. The name can later belong to another one.
    package?: string
    phase: "pending" | "running" | "measured" | "blocked" | "cancelled"
    work?: string
    challenging?: Challenging
    investigating?: Investigating
    runs?: string[]
    browser?: { test: string; run: string; position: number; total: number }
    phone?: string
    rollout?: string
    issue?: string
  }[]
}
export type Options = {
  expect?: string
  allowCommit?: boolean
  change?: Change
  signal?: AbortSignal
  history?: History
  progress?: (p: Progress, selection?: Preview) => void
}
type Measured = {
  subject: Subject
  challenge?: Challenge
  investigation?: Investigation
  id?: string
  observation?: Work["verdict"]
  batch?: Batch
  phone?: JourneyResult
  release?: Target["release"]
  error?: string
  cancelled?: boolean
}

function rest(s: Subject, reason: string, cancelled = false): Target {
  return {
    kind: s.kind,
    id: s.id,
    title: s.title,
    verdict: cancelled ? "cancelled" : "inconclusive",
    rows: [],
    issues: [reason],
    next: cancelled
      ? "Run the unfinished scope again."
      : "Resolve the blocker and preview this target again.",
  }
}

async function measureSuite(s: Suite, onStop: (callback: () => void) => void, publish: (state: Batch) => void) {
  const tests = readyTests(s.plan)
  if (!tests.length) return
  const queue = s.kind === "environment"
    ? await beginDeployment(s.plan, publish)
    : await beginBatch({ id: s.id, revision: s.plan.revision, tests })
  onStop(queue.stop)
  return queue.done
}

function projectResult(
  s: Project,
  id: string,
  change: Change | undefined,
  proofs: Proof[],
  folder: string,
  index: number,
  trials?: Challenge,
  search?: Investigation,
): Target {
  const observed = work(id)
  const w = observed.request ? observed : forSignoff(observed)
  if (w.plan.stamp !== s.plan.stamp || w.plan.order.project !== s.id || w.plan.isolation || w.plan.control)
    throw new InputError("The recorded work does not match the reviewed selection.")
  if (!w.ended || w.verdict === "running" || w.verdict === "queued")
    throw new InputError("This verification has not finished.")
  const data = receipt(w)
  const audit = auditEvidence(w)
  const issues: string[] = []
  const rows: Row[] = s.plan.checks.map((c) => {
    const measured = data.checks.find((r) => r.id === c.id)
    if (!measured)
      return { id: c.id, title: c.title, status: "inconclusive", reason: "The check did not run." }
    return {
      id: c.id,
      title: c.title,
      status: measured.outcome,
      reason: measured.reason,
      failures: measured.failures,
      movement: audit.intact ? measured.movement : undefined,
      comparison: measured.comparison,
      confirmation: measured.confirmation,
    }
  })
  if (w.error) issues.push(w.error)
  if (!audit.intact) issues.push("The proof is missing, incomplete or changed.")
  if (data.gaps.length)
    issues.push(
      "No assigned proof for " +
        data.gaps.length +
        " acceptance " +
        (data.gaps.length === 1 ? "criterion." : "criteria."),
    )
  // A branch or local diff can move while earlier work is finishing. Keep
  // its measurement and link, but never certify a different working state.
  try {
    if (prepareWork(s.plan.order, change).plan.stamp !== s.plan.stamp)
      issues.push("The selected revision, profile or edits changed while work was running.")
  } catch {
    issues.push("The original selection could not be verified again after execution.")
  }
  const other: Verdict[] = []
  if (s.challenge) {
    if (!trials) throw new InputError("The requested deliberate faults were not measured.")
    try {
      unchangedControls(s.plan, s.challenge)
    } catch (e) {
      issues.push(explain(e))
    }
    proofs.push(...checkChallenge(trials, w, index))
    other.push(challengeVerdict(trials))
  }
  if (issues.length || rows.some((r) => r.status === "inconclusive")) other.push("inconclusive")
  for (const concern of w.concerns ?? []) issues.push(concern.check + " · " + concern.reason)
  const verdict = overall([w.verdict, ...other])
  if (audit.intact) proofs.push({ folder, work: w })
  let investigation: Investigation | undefined
  if (search) {
    if (audit.intact) {
      const checked = checkInvestigation(search, w, index)
      proofs.push(...checked.proofs)
      investigation = checked.detail
    } else investigation = lostInvestigation(search)
  }
  const reproduced = rows.find((r) => r.confirmation === "reproduced" && r.comparison === "regression")
  let next =
    verdict === "pass"
      ? undefined
      : !audit.intact
        ? "Restore the original proof or submit a new measurement."
        : w.results.some((r) => r.attempts.some((a) => a.tests?.hookFailures))
          ? "Inspect the failed test hook before treating this as a product defect."
          : verdict === "fail" && reproduced && !s.plan.source.patch
            ? "Compare the first failing revision with its parent for " + reproduced.id + "."
            : verdict === "fail"
              ? "Inspect the failing examples and compare the fix against this revision."
              : data.gaps.length
                ? "Assign checks to the uncovered criteria and verify the request again."
                : trials && !trials.faults.length
                  ? "Install a reviewed profile with controls for these checks, then start a new challenge."
                  : trials && challengeVerdict(trials) !== "pass"
                    ? "Inspect the deliberate faults. Strengthen the check or correct the fault and verify again."
                    : data.changes?.review
                      ? "Review the changed tests and areas outside this selection before accepting the result."
                      : verdict === "review"
                        ? "Compare test coverage and any contradictory results before accepting this work."
                        : "Resolve the setup or evidence gap and run the unfinished checks again."
  if (investigation && data.reference) {
    const range = boundary(investigation, data.reference.commit, data.source.commit)
    if (range)
      next =
        range.remaining === 1
          ? "Review the change from " +
            range.passing.slice(0, 12) +
            " to " +
            range.failing.slice(0, 12) +
            " for " +
            investigation.check +
            "."
          : "Inspect the remaining " + range.remaining + " commits for " + investigation.check + "."
    else if (reproduced && audit.intact)
      next = "Inspect the original failure. No verified change boundary is available."
  }
  return {
    kind: s.kind,
    id: s.id,
    title: s.title,
    view: data.view,
    work: w.id,
    commit: data.source.commit,
    checkout: data.source.checkout,
    trackedChanges: data.source.trackedChanges,
    patchOrigin: data.source.patch?.origin,
    reference: data.reference?.commit,
    changes: data.changes,
    challenge: trials,
    investigation,
    patch: data.source.patch?.sha256,
    verdict,
    rows,
    issues,
    next,
    omitted: data.omitted,
    criteria: data.criteria,
    tests: data.tests,
    proof: audit.intact ? { folder, verified: audit.checked } : undefined,
  }
}

function missingProof(row: Pick<Row, "id" | "title" | "simulated">, actual?: Batch["items"][number]): Row {
  const run = actual?.run
  const recorded = actual?.verdict
  let withdrawn = false
  try {
    withdrawn = !!(run && getMarker(run)?.correction)
  } catch {
    // This is the fallback for corrupt or missing evidence. A damaged
    // marker must not discard observations from the rest of the batch.
  }
  return {
    ...row,
    run,
    recorded,
    status: withdrawn
      ? "withdrawn"
      : recorded === "fail"
        ? "fail"
        : recorded === "cancelled"
          ? "cancelled"
          : "inconclusive",
    reason: withdrawn
      ? "This expectation was withdrawn. Check its correction."
      : "No intact current record matches this attempt. Review the saved test and its evidence.",
  }
}

async function browserResult(
  s: Suite,
  batch: Batch | undefined,
  proofs: Proof[],
  folder: string,
): Promise<Target> {
  const group = s.kind === "collection" ? getCollection(s.id) : undefined
  const current = s.kind === "environment"
    ? await previewDeployment(s.id, s.plan.selected)
    : await previewBatch(s.id, group!.revision)
  // Deployment checks have no collection. Only this verification's browser
  // attempts may supply proof, even if a different release has a later pass.
  const saved = savedTestsHandoff(group ?? {
    tests: s.plan.tests.map((t) => t.name),
    runs: batch?.items.flatMap((t) => t.run ? [t.run] : []) ?? [],
  })
  const issues: string[] = []
  if (batch?.error) issues.push(batch.error)
  if (!s.plan.tests.length) issues.push("No saved tests in this selection.")
  if (s.kind === "environment" && !s.plan.selected && s.plan.unreadable)
    issues.push("Some saved tests are unreadable. Their environments could not be identified.")
  if (JSON.stringify(s.plan.tests) !== JSON.stringify(current.tests))
    issues.push("The saved test selection or its setup changed during verification.")
  if (saved.missingSummaries) issues.push("Some recorded run summaries are missing.")
  const rows = s.plan.tests.map((test): Row => {
    const row = { id: test.name, title: test.name, simulated: test.simulated }
    if (test.status !== "ready")
      return {
        ...row,
        status: test.status,
        reason:
          test.reason ??
          (test.status === "separate"
            ? "Run this submission separately."
            : "This test requires a separate model run."),
      }
    const actual = batch?.items.find((i) => i.test === test.name)
    const proof = saved.tests.find((t) => t.name === test.name)
    if (actual?.verdict === "cancelled") return { ...row, status: "cancelled", run: actual.run }
    if (
      !actual?.run ||
      !proof ||
      !("run" in proof) ||
      proof.run !== actual.run ||
      proof.status !== actual.verdict
    )
      return missingProof(row, actual)
    return {
      ...row,
      status: proof.status,
      run: proof.run,
      reason: proof.needsRecheck ? "Review the outstanding evidence for this test." : undefined,
    }
  })
  const code = savedTestsCode(saved)
  const observed: Verdict[] = rows.map((r) =>
    r.status === "pass" || r.status === "fail" || r.status === "review" || r.status === "cancelled"
      ? r.status
      : "inconclusive",
  )
  if (batch?.cancelled) observed.push("cancelled")
  if (issues.length || !batch || code === 2) observed.push("inconclusive")
  if (code === 3) {
    observed.push("review")
    issues.push("Review the outstanding evidence before accepting this result.")
  }
  // Never bundle proof for a different run, including a previous pass when
  // the current attempt was blocked. The local saved report remains separate.
  const currentOnly =
    saved.tests.length === rows.length &&
    saved.tests.every(
      (t) => !("run" in t) || rows.some((r) => r.id === t.name && r.run === t.run && r.status === t.status),
    ) &&
    saved.results.every((proof) => rows.some((r) => r.run === proof.result.run.id)) &&
    rows.every((r) => !r.run || saved.results.some((proof) => r.run === proof.result.run.id))
  if (currentOnly) {
    proofs.push({ folder, saved })
    if (s.kind === "environment") for (const row of rows) {
      const current = saved.results.find((p) => p.result.run.id === row.run)
      if (current) row.site = summarizeSite(current.result)
    }
  }
  else {
    observed.push("inconclusive")
    issues.push(
      "The current saved proof no longer matches these attempts. No supporting files from another run are attached.",
    )
  }
  const verdict = overall(observed)
  return {
    kind: s.kind,
    id: s.id,
    title: s.title,
    view: s.kind === "environment" ? "#runs/deployment/" + s.id : "#collections/" + s.id,
    verdict,
    rows,
    issues,
    next:
      verdict === "pass"
        ? undefined
        : verdict === "fail"
          ? "Inspect the failed saved tests and recheck them after a fix."
          : verdict === "review"
            ? "Inspect the flagged observations and their screenshots before accepting this release."
            : "Review any blocked tests, changes to setup and missing proof.",
    proof: currentOnly ? { folder, verified: saved.results.length } : undefined,
  }
}

// Work applications and raw browser results can be large. Keep only the IDs
// while executing. Re-read all proof at the end so a file that disappeared
// during another check cannot be reported as verified.
export async function verify(raw: unknown, options: Options = {}): Promise<Verified> {
  const preview = await previewVerification(raw, options.change, options.history)
  if (options.expect !== undefined && preview.stamp !== options.expect)
    throw new InputError("The reviewed verification changed. Preview it again before submitting.")
  // A grant belongs to this invocation and exact preview. It is never a
  // property of a saved request, downloadable file or previous report.
  const changes = preview.subjects.some((s) =>
    s.kind === "android" && "plan" in s && s.plan.staging?.requiresCommit)
  if (changes && !(options.allowCommit === true && options.expect === preview.stamp))
    throw new InputError("Review the staging changes. Start with --expect STAMP --allow-commit to approve them for this run.")
  if (options.allowCommit && !changes)
    throw new InputError("Only a reviewed Android staging change can use --allow-commit in verification.")
  const id = randomUUID()
  const started = new Date().toISOString()
  const progress: Progress = {
    id,
    started,
    title: preview.title,
    stamp: preview.stamp,
    targets: preview.subjects.map((s) => {
      const app = s.kind !== "android" ? undefined : "plan" in s ? s.plan.package : s.package
      return { kind: s.kind, id: s.id, title: s.title, ...(app && { package: app }), phase: "pending" }
    }),
  }
  options.progress?.(progress, preview)
  const results: Measured[] = []
  let stopped = !!options.signal?.aborted
  let stop: (() => void) | undefined
  function cancel() {
    stopped = true
    stop?.()
  }
  options.signal?.addEventListener("abort", cancel, { once: true })
  const onStop = (fn: () => void) => {
    stop = fn
    if (stopped) stop()
  }
  let window: ReleaseWindow | undefined
  const checking = (message?: string) => {
    progress.releaseWindow = message
    options.progress?.(progress)
  }
  try {
    if (preview.releaseWindow) {
      window = await openWindow(preview.releaseWindow, checking, options.signal)
      checking()
    }
    for (const [i, subject] of preview.subjects.entries()) {
      const state = progress.targets[i]!
      const measured: Measured = { subject }
      results.push(measured)
      if ("blocked" in subject) {
        state.phase = "blocked"
        state.issue = measured.error = subject.blocked
        options.progress?.(progress)
        continue
      }
      if (stopped) {
        measured.cancelled = true
        state.phase = "cancelled"
        state.issue = measured.error = "Stopped before this target started."
        options.progress?.(progress)
        continue
      }
      if (window && !opened(window)) {
        state.phase = "blocked"
        state.issue = measured.error = heldReason(window, subject)
        options.progress?.(progress)
        continue
      }
      state.phase = "running"
      options.progress?.(progress)
      try {
        if (subject.kind === "project") {
          // Record the challenge before the clean work can start. A pass in
          // the product queue alone cannot teach the next ticket a mapping.
          const tested = subject.challenge?.faults.map((f) => f.check)
          const item = await submit(
            subject.plan.order,
            subject.previous,
            false,
            options.change,
            {
              stamp: subject.plan.stamp,
              challenge: tested && {
                verification: id,
                checks: tested.length ? [...new Set(tested)] : subject.plan.checks.map((c) => c.id),
              },
            },
            options.signal,
          )
          state.work = measured.id = item.id
          options.progress?.(progress)
          const w = item.ended ? item : await wait(item.id, { signal: options.signal })
          measured.observation = w.verdict
          if (w.verdict === "cancelled") stopped = true
          if (subject.challenge) {
            measured.challenge = await challenge(
              w,
              subject.challenge,
              (detail) => {
                state.challenging = detail
                options.progress?.(progress)
              },
              options.signal,
            )
            delete state.challenging
            if (challengeVerdict(measured.challenge) === "cancelled") stopped = true
          }
          if (subject.investigation && !stopped) {
            measured.investigation = await investigate(
              w,
              subject.investigation,
              i,
              (detail) => {
                state.investigating = detail
                options.progress?.(progress)
              },
              options.signal,
            )
            delete state.investigating
            if (measured.investigation.status === "cancelled") stopped = true
          }
        } else if (subject.kind === "android") {
          measured.phone = await measurePhone(id, subject.plan, proofFolder(i), (message) => {
            state.phone = message
            options.progress?.(progress)
          }, options.signal, options.allowCommit)
          measured.cancelled = stopped
        } else {
          if (subject.kind === "environment" && subject.release && readyTests(subject.plan).length) {
            // The suite already waited. A retry here would hide a change since then.
            const wait = window ? undefined : subject.waitSeconds
            measured.release = await awaitRelease(subject.id, subject.release, wait, (message) => {
              state.rollout = message
              options.progress?.(progress)
            }, options.signal)
            delete state.rollout
            if (stopped || measured.release.before.status !== "match") {
              state.phase = stopped ? "cancelled" : "blocked"
              state.issue = measured.error = stopped ? "Stopped while checking the release." :
                "Before testing · " + measured.release.before.reason
              measured.cancelled = stopped
              continue
            }
          }
          measured.batch = await measureSuite(subject, onStop, (batch) => {
            const index = batch.items.findIndex((t) => t.verdict === "running")
            const active = batch.items[index]
            state.runs = batch.items.flatMap((r) => r.run ? [r.run] : [])
            state.browser = active?.run
              ? { test: active.test, run: active.run, position: index + 1, total: batch.items.length }
              : undefined
            options.progress?.(progress)
          })
          state.runs = measured.batch?.items.flatMap((r) => (r.run ? [r.run] : []))
          if (measured.batch?.cancelled) stopped = true
          if (measured.release && !stopped) {
            state.rollout = "Checking the release after testing"
            options.progress?.(progress)
            measured.release.after = await sampleRelease(subject.id, measured.release.plan, options.signal)
            delete state.rollout
          }
          // A stop can arrive in the queue's final progress update, after
          // it has finished. Keep that measurement unless the site still
          // needs a release reading. The next target stays stopped.
          const finished = measured.batch && !measured.batch.cancelled && !measured.release
          measured.cancelled = stopped && !finished
        }
        state.phase = (measured.cancelled ?? stopped) ? "cancelled" : "measured"
      } catch (e) {
        state.issue = measured.error = explain(e)
        state.phase = stopped ? "cancelled" : "blocked"
        measured.cancelled = stopped
      } finally {
        stop = undefined
        delete state.phone
        options.progress?.(progress)
      }
    }
    if (window && opened(window) && !stopped) {
      checking("Checking every release ID after the suite")
      await closeWindow(window, options.signal)
      checking()
    }
  } finally {
    options.signal?.removeEventListener("abort", cancel)
  }
  const items: Target[] = []
  const proofs: Proof[] = []
  for (const [
    i,
    { subject, id: workId, observation, batch, phone, release, error, cancelled, challenge: trials, investigation },
  ] of results.entries()) {
    if (error || "blocked" in subject) {
      const target = rest(subject, error ?? "Blocked.", cancelled)
      // Name each planned test that never started. Skip this if any run was
      // recorded, since the target did not simply fail to start.
      if (subject.kind === "environment" && "plan" in subject && !progress.targets[i]!.runs?.length) {
        target.view = "#runs/deployment/" + subject.id
        target.rows = subject.plan.tests.map(({ name }) => ({
          id: name, title: name, status: cancelled ? "cancelled" : "inconclusive",
          reason: "Not run. " + (release ? "The release was not confirmed."
            : window && !opened(window) && !cancelled ? "The suite did not start." : error),
        }))
      }
      items.push(linkRelease(target, release, cancelled))
      continue
    }
    const folder = proofFolder(i)
    try {
      if (subject.kind === "android") {
        const { target, proof } = phoneResult(id, subject.plan, phone!, folder, cancelled, (item) => {
          if (!window) return
          const site = phoneCheck(window, item.android!)?.environment
          linkPhone(item, window, results.find((r) => r.subject.kind === "environment" && r.subject.id === site)?.release, stopped)
        })
        proofs.push(proof)
        items.push(target)
        continue
      }
      items.push(
        subject.kind === "project"
          ? projectResult(subject, workId!, options.change, proofs, folder, i, trials, investigation)
          : linkRelease(await browserResult(subject, batch, proofs, folder), release, cancelled),
      )
    } catch (e) {
      const target = rest(subject, phone
        ? "The original Android observations or screenshots could not be verified."
        : explain(e), cancelled)
      if (phone) {
        const stage = phone.staging
        if (!cancelled && (stage?.verification === "mismatch" ||
            (!stage?.blocked && !stage?.errors && phone.observations.some((o) => o.status === "fail"))))
          target.verdict = "fail"
        // The obligation survives even if we cannot publish a receipt.
        // Never attach unverifiable measurements or their file paths.
        if (stage?.cleanup === "unconfirmed") {
          target.issues.unshift("Cleanup is unconfirmed.")
          target.next = "Before repeating the journey, review cleanup with qa android cleanup " + stage.run + " --plan."
        }
      }
      if (batch) {
        target.rows = batch.items.map((row) => missingProof({ id: row.test, title: row.test }, row))
        if (target.rows.some((r) => r.status === "fail")) target.verdict = "fail"
        if (batch.cancelled) target.verdict = "cancelled"
      }
      if (observation === "fail" || observation === "cancelled") target.verdict = observation
      items.push(linkRelease(target, release, cancelled))
    }
  }
  if (window) linkWindow(items, window, stopped)
  const result: Verification = {
    format: "qa.verification/v1",
    id,
    title: preview.title,
    stamp: preview.stamp,
    started,
    ended: new Date().toISOString(),
    previous: preview.previous,
    ...(window && { releaseWindow: window }),
    ...totals(items),
    items,
  }
  return { result, proofs }
}
