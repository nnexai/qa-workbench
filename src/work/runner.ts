import { mkdirSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { explain, InputError, type Verdict } from "../model.ts"
import { collect } from "./artifacts.ts"
import { cleanDirectory } from "./cleanup.ts"
import { materialize } from "./git.ts"
import { fingerprint, project } from "./projects.ts"
import { replayInput } from "./replay-input.ts"
import { judge } from "./reports.ts"
import { execute } from "./sandbox.ts"
import { acceptance } from "./summary.ts"
import { matchesOriginal } from "./trial-proof.ts"
import { checkpoint, claim, patchFor, scratch, stopping } from "./store.ts"
import type { Attempt, CheckResult, CheckSpec, Project, Work } from "./types.ts"

const hookIssue = "A test hook failed. Check setup and cleanup before attributing the result to the product."

function installed(w: Work) {
  const p = project(w.plan.order.project)
  if (fingerprint(p) !== w.plan.profile)
    throw new InputError(
      "Project setup changed after submission. Review the current profile and submit again.",
    )
  return p
}

async function attempt(
  w: Work,
  p: Project,
  spec: CheckSpec,
  dir: string,
  kind: Attempt["kind"],
  signal: AbortSignal,
  until: number,
): Promise<Attempt> {
  const start = Date.now()
  const current = { check: spec.id, kind, started: new Date(start).toISOString() }
  w.current = current
  checkpoint(w)
  const proof = join(dir, spec.id + "-" + kind)
  const { commit, patch } = kind === "reference" ? w.plan.reference! : w.plan.source
  try {
    if (w.stopped || signal.aborted) throw new InputError("Stop requested.")
    mkdirSync(proof, { mode: 0o700 })
    const input = replayInput(w, spec, kind, dir)
    const result = await execute(
      p,
      spec,
      join(dir, patch?.tree ?? commit),
      proof,
      signal,
      until - Date.now(),
      input?.path,
    )
    const { exit, stdout, stderr, blocked } = result
    const receipt = collect(w.id, current, proof, result, spec, commit, patch, input?.proof)
    const judgment =
      exit === null || blocked
        ? { outcome: "inconclusive" as const, reason: blocked ?? "No command exit code." }
        : judge(spec, exit, stdout, stderr, w.plan.control?.failure)
    if (judgment.tests?.hookFailures) receipt.issues = [...(receipt.issues ?? []), hookIssue]
    if (receipt.issues && judgment.outcome !== "fail") {
      judgment.outcome = "inconclusive"
      judgment.reason = receipt.issues.join(" ")
    }
    return {
      ...current,
      durationMs: Date.now() - start,
      exit,
      signal: result.signal,
      ...judgment,
      ...receipt,
    }
  } catch (e) {
    return {
      ...current,
      durationMs: Date.now() - start,
      outcome: "inconclusive",
      reason: explain(e),
      exit: null,
      artifacts: [],
    }
  } finally {
    delete w.current
    // Keep the measured attempt even when early cleanup fails. The entire
    // scratch directory is retried and checked when work ends.
    try {
      cleanDirectory(proof)
    } catch {}
  }
}

// A passing retry never erases a failure. Only the matching failed tests
// support a reproduction claim. A new suite is not proof of a previous fix.
function addAttempt(r: CheckResult, a: Attempt) {
  const first = r.attempts[0]!
  r.attempts.push(a)
  if (first.tests?.hookFailures || a.tests?.hookFailures) {
    if (a.kind === "confirmation") r.confirmation = a.outcome === "pass" ? "changed" : "unverified"
    else r.comparison = "uncertain"
    if (r.outcome === "pass") r.outcome = "inconclusive"
    r.reason = hookIssue
    return
  }
  // Keep the measured failure, but never claim reproduction or improvement
  // from an attempt that did not supply its required proof.
  if (first.issues?.length || a.issues?.length || first.tests?.skipped || a.tests?.skipped) {
    if (a.kind === "confirmation") {
      r.confirmation = "unverified"
      if (first.outcome === "pass") {
        r.outcome = "inconclusive"
        r.reason = "The repeat skipped tests or did not supply the required evidence."
      }
    } else {
      r.comparison = "uncertain"
      if (r.outcome === "pass") {
        const partial = !!a.tests?.skipped && !a.issues?.length
        r.outcome = partial ? "review" : "inconclusive"
        r.reason = partial
          ? "Candidate passed, but the reference skipped tests."
          : "Candidate passed, but the reference is missing required evidence."
      }
    }
    return
  }
  const comparable =
    (!first.tests && !a.tests) || (!!first.tests?.namesHash && first.tests.namesHash === a.tests?.namesHash)
  const sameFailures =
    comparable && !!first.tests?.failuresHash && first.tests.failuresHash === a.tests?.failuresHash
  if (a.kind === "confirmation") {
    if (first.outcome === "pass") {
      r.confirmation =
        a.outcome === "pass" && comparable ? "consistent" : a.outcome === "fail" ? "changed" : "unverified"
      if (r.confirmation !== "consistent") {
        r.outcome = r.confirmation === "changed" ? "review" : "inconclusive"
        r.reason =
          r.confirmation === "changed"
            ? "The repeat failed after an initial pass."
            : "The repeat did not produce comparable evidence."
      }
      return
    }
    r.confirmation =
      a.outcome === "fail" && sameFailures
        ? "reproduced"
        : a.outcome === "pass" || (a.outcome === "fail" && first.tests?.failuresHash && a.tests?.failuresHash)
          ? "changed"
          : "unverified"
    return
  }
  if (
    !comparable ||
    r.confirmation === "changed" ||
    r.confirmation === "unverified" ||
    !["pass", "fail"].includes(a.outcome) ||
    !["pass", "fail"].includes(first.outcome)
  ) {
    r.comparison = "uncertain"
    if (r.outcome === "pass") {
      r.outcome = a.outcome === "inconclusive" ? "inconclusive" : "review"
      r.reason = "Candidate passed, but the reference did not produce comparable evidence."
    }
    return
  }
  r.comparison =
    first.outcome === "pass"
      ? a.outcome === "pass"
        ? "unchanged"
        : "improved"
      : a.outcome === "pass"
        ? "regression"
        : sameFailures
          ? "still-failing"
          : "uncertain"
}

export function verdict(w: Work): Verdict {
  if (w.stopped) return "cancelled"
  if (w.results.some((r) => r.outcome === "fail")) return "fail"
  if (
    w.error ||
    w.plan.gaps.length ||
    !w.results.length ||
    w.results.length !== w.plan.checks.length ||
    w.results.some((r) => r.outcome === "inconclusive") ||
    (w.plan.reference && w.results.some((r) => !r.comparison))
  )
    return "inconclusive"
  const criteria = acceptance(w)
  if (criteria?.some((c) => c.outcome === "inconclusive")) return "inconclusive"
  return w.plan.changes?.review ||
    w.results.some((r) => r.outcome === "review") ||
    criteria?.some((c) => c.outcome === "review")
    ? "review"
    : "pass"
}

async function run(w: Work, shutdown: AbortSignal) {
  const dir = scratch(w.id)
  const end = Date.now() + w.plan.order.budget * 1000
  const cancel = new AbortController()
  const signal = AbortSignal.any([cancel.signal, shutdown])
  const poll = setInterval(() => {
    try {
      if (stopping(w.id)) cancel.abort()
    } catch {
      cancel.abort()
    }
  }, 200)
  function ready() {
    if (w.stopped || signal.aborted || stopping(w.id)) return false
    if (Date.now() >= end) throw new InputError("Work budget exhausted. Unfinished checks remain unverified.")
    return true
  }
  async function measure(id: string, kind: Attempt["kind"]) {
    const p = installed(w)
    const spec = p.profile.checks.find((s) => s.id === id)!
    const a = await attempt(w, p, spec, dir, kind, signal, end)
    if (kind === "candidate") {
      w.results.push({ id, title: spec.title, outcome: a.outcome, reason: a.reason, attempts: [a] })
    } else {
      const r = w.results.find((r) => r.id === id)!
      addAttempt(r, a)
      const original = kind === "reference" && w.plan.trial?.checks.find((c) => c.id === id)
      if (original && !matchesOriginal(original, a)) {
        r.comparison = "uncertain"
        if (r.outcome === "pass") {
          r.outcome = "review"
          r.reason = "The patch passed, but the fresh reference could not reproduce the original observation."
        }
      }
    }
    checkpoint(w)
  }
  try {
    const p = installed(w)
    mkdirSync(dir, { recursive: true, mode: 0o700 })
    if (p.fixtures) {
      mkdirSync(join(dir, "fixtures"), { mode: 0o700 })
      for (const [name, text] of Object.entries(p.fixtures))
        writeFileSync(join(dir, "fixtures", name), text, { flag: "wx", mode: 0o600 })
    }
    const { source, reference, checks, order } = w.plan
    const input = source.patch && { tree: source.patch.tree, bytes: patchFor(w).bytes }
    if (ready())
      materialize(p.root, source.commit, join(dir, source.patch?.tree ?? source.commit), end, ready, input)
    // Give each chosen check a first look before spending time on follow-ups.
    for (const check of checks) {
      if (!ready()) break
      await measure(check.id, "candidate")
    }
    if (order.confirm)
      for (const r of w.results) {
        if (!ready()) break
        if (r.outcome === "fail" || ((w.plan.control || w.plan.isolation) && r.outcome === "pass"))
          await measure(r.id, "confirmation")
      }
    if (reference && ready()) {
      materialize(p.root, reference.commit, join(dir, reference.commit), end, ready)
      for (const r of w.results) {
        if (!ready()) break
        await measure(r.id, "reference")
      }
    }
    // The final attempt can consume the whole remaining budget, including
    // when neither comparison nor confirmation follows the candidate.
    ready()
    installed(w)
    if (signal.aborted && !stopping(w.id)) throw new InputError("Worker interrupted.")
  } catch (e) {
    w.error = explain(e)
  } finally {
    clearInterval(poll)
    try {
      cleanDirectory(dir)
    } catch {
      w.error ??= "Could not remove the temporary project copy."
    }
    w.ended = new Date().toISOString()
    w.verdict = verdict(w)
    checkpoint(w)
  }
}

export async function drain(shutdown: AbortSignal, started?: () => void) {
  while (!shutdown.aborted) {
    const next = claim()
    started?.()
    started = undefined
    if (!next) return
    await run(next, shutdown)
  }
}
