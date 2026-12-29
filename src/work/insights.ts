import { explain, type Outcome } from "../model.ts"
import { assessed } from "./artifacts.ts"
import { source } from "./git.ts"
import { fingerprint, project, projectList } from "./projects.ts"
import { openRequests } from "./requests.ts"
import { selection as suite } from "./summary.ts"
import { pending, projectHistory, recent } from "./store.ts"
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

// Walk backwards until each failure has a newer passing measurement of its
// own test selection. Ten passes with a replacement suite are still not a
// measurement of a removed example.
function unresolved(latest: Sample, prior: Sample[]) {
  const passed = new Set<string>()
  for (const sample of [latest, ...prior]) {
    const name = selection(sample)
    if (sample.result.outcome === "pass" && name) passed.add(name)
    if (sample.result.outcome === "fail" && (!name || !passed.has(name))) return sample
  }
}

function insight(latest: Sample, prior: Sample[]): Lesson | undefined {
  const { item, result } = latest
  const a = result.attempts[0]!
  const refs = [item.id]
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
      references: refs.concat(conflict.item.id),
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
  const previous = unresolved(latest, prior)
  if (previous) {
    return {
      kind: "changed",
      title: "An earlier failure used different or unnamed tests.",
      action: "Compare the test selection with the earlier failure before treating it as resolved.",
      references: refs.concat(previous.item.id),
    }
  }
  if (result.comparison === "improved" || comparable[0]?.result.outcome === "fail") {
    return {
      kind: "recovered",
      title: "The matching tests now pass on a different commit.",
      action: "Keep these checks in the regression suite.",
      references: comparable[0]?.result.outcome === "fail" ? refs.concat(comparable[0].item.id) : refs,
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

function inspect(entry: ProjectEntry, active: Summary[], read: (w: Work) => Work) {
  const history = projectHistory(entry.id)
  const defaults = entry.defaults ?? entry.checks.map((c) => c.id)
  let current: ReturnType<typeof source> | undefined, profile: string | undefined, problem: string | undefined
  try {
    const p = project(entry.id)
    current = source(p.root, p.ref)
    profile = fingerprint(p)
  } catch (e) {
    problem = explain(e)
  }
  const eligible = history.filter(
    (w) => w.ended && !w.plan.source.patch && w.verdict !== "cancelled" && w.plan.profile === profile,
  )
  const commit = current?.commit
  const checks = entry.checks.map((check) => {
    const matches = eligible.filter((item) => item.plan.checks.some((c) => c.id === check.id))
    const currentIndex = matches.findIndex((w) => w.plan.source.commit === commit)
    const observe = (w: Work) => {
      const item = read(w)
      return { item, result: sample(item, check.id)! }
    }
    const last = currentIndex >= 0 ? observe(matches[currentIndex]!) : undefined
    const earlier = !last && matches[0] ? observe(matches[0]) : undefined
    const previous = last ? matches.slice(currentIndex + 1).map(observe) : []
    const lesson: Lesson | undefined = last
      ? insight(last, previous)
      : earlier && earlier.result.outcome !== "pass"
        ? {
            kind: "stale",
            title: check.title,
            references: [earlier.item.id],
            action:
              "This check needed attention at " +
              earlier.item.plan.source.commit.slice(0, 9) +
              ". Verify it on the current revision.",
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
  const verdict: Outcome | "untested" = scope.some((c) => c.outcome === "fail")
    ? "fail"
    : problem || scope.some((c) => c.outcome === "inconclusive")
      ? "inconclusive"
      : missing.length
        ? "untested"
        : scope.some((c) => c.outcome === "review")
          ? "review"
          : "pass"
  return {
    ...entry,
    current,
    problem,
    profile,
    checks,
    defaults,
    passed,
    verdict,
    missing,
    active: active.filter((w) => w.project === entry.id).map((w) => w.id),
    attempts: history.length,
    latest: history[0]?.id,
  }
}

export function board() {
  const active = pending()
  const found = projectList()
  const verified = new Map<string, Work>()
  function read(w: Work) {
    if (!verified.has(w.id)) verified.set(w.id, assessed(w))
    return verified.get(w.id)!
  }
  const history = recent(undefined, 60, read)
  const projects = found.projects.map((p) => inspect(p, active, read))
  return {
    format: "qa.projects/v1" as const,
    projects,
    unavailable: found.unavailable,
    active,
    history,
    requests: openRequests(undefined, read),
  }
}
export type Board = ReturnType<typeof board>
export type ProjectStatus = Board["projects"][number]
