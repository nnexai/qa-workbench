import { explain, type Outcome } from "../model.ts"
import { latestRecords } from "../verify/records.ts"
import { sensitivities } from "./calibrate.ts"
import { source } from "./git.ts"
import { fingerprint, project, projectList } from "./projects.ts"
import { requestStatus } from "./requests.ts"
import { selection as suite } from "./summary.ts"
import { unresolved } from "./history.ts"
import { pending, recent, recordedWork, reviewContext } from "./store.ts"
import type { CheckResult, Summary, Work } from "./types.ts"

type ProjectEntry = ReturnType<typeof projectList>["projects"][number]
type Lesson = {
  kind: "inconsistent" | "reproduced" | "failure" | "blocked" | "review" | "recovered" | "stale" | "changed"
  title: string
  action: string
  references: string[]
}
type Sample = { item: Work; result: CheckResult }

function selection({ item, result }: Sample) {
  return suite(item, result)
}

type Review = ReturnType<typeof reviewContext>
function insight(latest: Sample, prior: Sample[], context: Review): Lesson | undefined {
  const { item, result } = latest
  const a = result.attempts[0]!
  const refs = [item.id]
  if (result.attempts.some((t) => t.tests?.hookFailures)) {
    return {
      kind: "blocked",
      title: "A test hook failed.",
      action: "Inspect setup and cleanup before treating this as a product regression.",
      references: refs,
    }
  }
  if (result.recordedOutcome || result.outcome === "inconclusive" || result.outcome === "review") {
    const repeats = prior.filter(
      (p) => p.result.reason === result.reason && p.result.outcome === result.outcome,
    )
    return {
      kind: result.outcome === "review" ? "review" : "blocked",
      title: result.reason,
      action: repeats.length
        ? "Resolve the repeated evidence gap before spending another run on this check."
        : result.comparison === "uncertain"
          ? "Compare the test names, counts and setup on both revisions."
          : "Check setup logs, skipped tests and required files before rerunning.",
      references: refs.concat(repeats.slice(0, 9).map((r) => r.item.id)),
    }
  }
  if (result.outcome === "fail" && result.confirmation === "changed") {
    return {
      kind: "inconsistent",
      title: "The confirmation gave a different result.",
      action: "Compare the two clean runs for timing or state differences.",
      references: refs,
    }
  }
  // An unrelated passing test or changed selection cannot close an issue.
  const signature = selection(latest)
  const comparable = prior.filter(
    (p) =>
      signature &&
      selection(p) === signature &&
      ["pass", "fail"].includes(p.result.outcome) &&
      !p.result.attempts.some((t) => t.tests?.hookFailures) &&
      !p.result.recordedOutcome,
  )
  const conflict = comparable.find(
    ({ item: past, result: r }) =>
      past.plan.source.commit === item.plan.source.commit && r.outcome !== result.outcome,
  )
  if (conflict) {
    return {
      kind: "inconsistent",
      title: "The same tests passed and failed on this commit.",
      action: "Compare the runs before relying on the latest result.",
      references: conflict.item.removed ? refs : refs.concat(conflict.item.id),
    }
  }
  if (result.outcome === "fail") {
    const repeats = comparable.filter(
      ({ result: r }) => a.tests?.failuresHash && r.attempts[0]?.tests?.failuresHash === a.tests.failuresHash,
    )
    const reproduced =
      result.confirmation === "reproduced" ||
      repeats.some((p) => p.item.plan.source.commit === item.plan.source.commit)
    return {
      kind: reproduced ? "reproduced" : "failure",
      title: a.tests?.diagnostics?.[0]?.message ?? a.tests?.failures[0] ?? result.reason,
      action: reproduced
        ? "Use the failing example as a regression check on the next change."
        : "Inspect the first failure and repeat it on the same revision.",
      references: refs.concat(repeats.slice(0, 9).map((p) => p.item.id)),
    }
  }
  const previous = unresolved(
    [item, ...prior.map((p) => p.item)],
    result.id,
    context.failed(item.plan.order.project),
    context.later,
  )[0]
  if (previous) {
    return {
      kind: previous.kind === "mixed" ? "inconsistent" : "changed",
      title: previous.reason,
      action: "Compare the test selection with the earlier failure before treating it as resolved.",
      references: previous.removed ? refs : refs.concat(previous.id),
    }
  }
  if (result.comparison === "improved" || comparable[0]?.result.outcome === "fail") {
    return {
      kind: "recovered",
      title: "The matching tests now pass on a different commit.",
      action: "Keep these checks in the regression suite.",
      references:
        comparable[0]?.result.outcome === "fail" && !comparable[0].item.removed
          ? refs.concat(comparable[0].item.id)
          : refs,
    }
  }
}

// A more recent interrupted verification supersedes an older green check
// even if interruption happened before the first attempt was recorded.
function sample(item: Work, id: string): CheckResult | undefined {
  if (!item.plan.checks.some((c) => c.id === id)) return
  const existing = item.results.find((r) => r.id === id)
  if (
    existing &&
    (existing.outcome !== "pass" || (!item.error && (!item.plan.reference || existing.comparison)))
  )
    return existing
  return {
    id,
    title: item.plan.checks.find((c) => c.id === id)!.title,
    outcome: "inconclusive",
    reason: item.error ?? "This check did not finish.",
    attempts: existing?.attempts ?? [],
  }
}

// A raw pass can still be under review. Until this check runs at the tip,
// look for a matching fix on the path to that tip, not on another branch.
function stale(
  earlier: Sample,
  matches: Work[],
  head: string | undefined,
  context: Review,
): Lesson | undefined {
  const { item, result } = earlier
  const concern =
    result.outcome === "pass" &&
    matches.some((w) => w.results.some((r) => r.id === result.id && r.outcome === "fail"))
      ? unresolved(
          matches.map(context.observe),
          result.id,
          context.failed(item.plan.order.project),
          context.later,
          head,
        )[0]
      : undefined
  if (result.outcome === "pass" && !concern) return
  return {
    kind: "stale",
    title: concern?.reason ?? result.title,
    references: concern && !concern.removed && concern.id !== item.id ? [item.id, concern.id] : [item.id],
    action: concern
      ? "Run the matching tests on this revision before treating the failure as resolved."
      : "This check needed attention at " +
        item.plan.source.commit.slice(0, 9) +
        ". Verify it on the current revision.",
  }
}

function inspect(entry: ProjectEntry, active: Summary[], read: (w: Work) => Work, context: Review) {
  const history = context.history(entry.id)
  const visible = history.filter((w) => !w.removed && !w.plan.control && !w.plan.isolation)
  let controls: ReturnType<typeof sensitivities> = []
  const defaults = entry.defaults ?? entry.checks.map((c) => c.id)
  let current: ReturnType<typeof source> | undefined, profile: string | undefined, problem: string | undefined
  try {
    const p = project(entry.id)
    current = source(p.root, p.ref)
    profile = fingerprint(p)
    controls = sensitivities(p, current.commit, history)
  } catch (e) {
    problem = explain(e)
  }
  const eligible = history.filter(
    (w) =>
      (w.ended || w.removed) &&
      !w.plan.source.patch &&
      !w.plan.isolation &&
      !w.plan.control &&
      w.verdict !== "cancelled" &&
      w.plan.profile === profile,
  )
  const commit = current?.commit
  const checks = entry.checks.map((check) => {
    const matches = eligible.filter((item) => item.plan.checks.some((c) => c.id === check.id))
    const currentIndex = matches.findIndex((w) => !w.removed && w.plan.source.commit === commit)
    const observe = (w: Work) => {
      const item = read(w)
      return { item, result: sample(item, check.id)! }
    }
    const last = currentIndex >= 0 ? observe(matches[currentIndex]!) : undefined
    const prior = matches.find((w) => !w.removed)
    const earlier = !last && prior ? observe(prior) : undefined
    const previous = last ? matches.slice(currentIndex + 1).map(observe) : []
    const lesson: Lesson | undefined = last
      ? insight(last, previous, context)
      : earlier
        ? stale(earlier, matches, commit, context)
        : matches.some((w) => w.removed && w.results.some((r) => r.id === check.id && r.outcome === "fail"))
          ? {
              kind: "stale",
              title: check.title,
              action: "The earlier failure report was removed. Verify this check on the current revision.",
              references: [],
            }
          : undefined
    const outcome: Outcome | undefined =
      (lesson?.kind === "inconsistent" || lesson?.kind === "changed") && last?.result.outcome === "pass"
        ? "review"
        : last?.result.outcome
    return {
      ...check,
      required: defaults.includes(check.id),
      outcome,
      work: last?.item.id,
      lesson,
      earlier: earlier
        ? { id: earlier.item.id, commit: earlier.item.plan.source.commit, outcome: earlier.result.outcome }
        : undefined,
    }
  })
  const scope = checks.filter((c) => c.required)
  const passed = scope.filter((c) => c.outcome === "pass").length
  const missing = scope.filter((c) => !c.outcome).map((c) => c.id)
  // An untouched optional check does not block a project. Once it shows a
  // problem, keep it visible through default-only runs and the next commit.
  const attention = checks
    .filter((c) => (c.outcome ? c.outcome !== "pass" : c.required || c.lesson?.kind === "stale"))
    .map((c) => c.id)
  function status(selection: typeof checks): Outcome | "untested" {
    if (selection.some((c) => c.outcome === "fail")) return "fail"
    if (problem || selection.some((c) => c.outcome === "inconclusive")) return "inconclusive"
    if (missing.length) return "untested"
    return selection.some((c) => c.outcome === "review" || c.lesson?.kind === "stale") ? "review" : "pass"
  }
  return {
    ...entry,
    current,
    problem,
    profile,
    checks,
    defaults,
    passed,
    defaultVerdict: status(scope),
    verdict: status(checks),
    attention,
    missing,
    active: active.filter((w) => w.project === entry.id).map((w) => w.id),
    controls,
    attempts: visible.length,
    latest: visible[0]?.id,
  }
}

export function activity(limit = 20) {
  const records = latestRecords(limit)
  const linked = records.flatMap((r) => r.targets.flatMap((t) => (t.work ? [t.work] : [])))
  const reports = records.map(({ id, title, started, phase, recorded, targets }) => ({
    id,
    title,
    started,
    status: recorded ?? phase,
    targets: targets.map(({ kind, id, title }) => ({ kind, id, title })),
  }))
  const projects = recordedWork(linked, limit).map((w) => ({
    id: w.id,
    title: w.title,
    started: w.submitted,
    status: w.stopped && !w.ended ? ("stopping" as const) : w.verdict,
    project: w.name || w.project,
    commit: w.commit.slice(0, 9),
    trial: !!w.patch,
  }))
  return [...reports, ...projects].sort((a, b) => b.started.localeCompare(a.started)).slice(0, limit)
}
export type Activity = ReturnType<typeof activity>

export function board(limit = 60, context = reviewContext()) {
  const active = pending()
  const found = projectList()
  const read = context.observe
  const history = recent(undefined, limit, read, false, context)
  const projects = found.projects.map((p) => inspect(p, active, read, context))
  return {
    format: "qa.projects/v1" as const,
    projects,
    unavailable: found.unavailable,
    active,
    history,
    report: latestRecords(1)[0],
    ...requestStatus(undefined, read, context),
  }
}
export type Board = ReturnType<typeof board>
export type ProjectStatus = Board["projects"][number]

export function projectStatus(p: ProjectStatus) {
  const { id, current, verdict, defaultVerdict, attention, missing, active } = p
  return { id, commit: current?.commit, verdict, defaultVerdict, attention, missing, active }
}
