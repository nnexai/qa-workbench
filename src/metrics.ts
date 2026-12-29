import { blockers, simulated } from "./run-context.ts"
import { followUp, signals } from "./signals.ts"
import { recheck } from "./recheck.ts"
import { interruption } from "./interruption.ts"
import { observationRef } from "./scopes.ts"
import type { Listing, Plan, Role, Run, Row, RunMode, Verdict } from "./model.ts"

export type Usage = {
  input: number
  output: number
  cacheRead: number
  cacheWrite: number
  reasoning?: number
  total: number
  usd?: number
  pricing?: "provider" | "estimate"
}
export type BrowserTiming = { lcpMs?: number; cls?: number; interactionMs?: number }
export type Span = {
  kind: "role" | "model" | "tool" | "action" | "check"
  at: number
  ms: number
  ok: boolean
  role?: Role
  model?: string
  thinking?: string
  width?: number
  attempt?: number
  name?: string
  problem?:
    | "cancelled"
    | "timeout"
    | "limit"
    | "provider"
    | "invalid_reply"
    | "tool_error"
    | "browser"
    | "source"
    | "scope"
    | "aborted"
    | "interrupted"
  firstTokenMs?: number
  usage?: Usage
  receipt?: string
  httpErrors?: Record<string, number>
  quality?: { samples: number; missed: number; points?: { key: string; warnings: string[] }[] }
  timing?: BrowserTiming
}
export type RecordSpan = (span: Span) => void
const tokens = (n: unknown) => (typeof n === "number" && Number.isSafeInteger(n) && n >= 0 ? n : 0)
export function normalizeUsage(raw: unknown): Usage | undefined {
  if (!raw || typeof raw !== "object") return
  const u = raw as Record<string, unknown>
  const input = tokens(u.input),
    output = tokens(u.output),
    cacheRead = tokens(u.cacheRead),
    cacheWrite = tokens(u.cacheWrite)
  const total = tokens(u.totalTokens) || input + output + cacheRead + cacheWrite
  if (!total) return
  const usage: Usage = { input, output, cacheRead, cacheWrite, total }
  // Reasoning is a subset of output. Never add it again.
  if (typeof u.reasoning === "number") usage.reasoning = tokens(u.reasoning)
  const cost = u.cost as { total?: number; totalFromProvider?: boolean } | undefined
  if (
    typeof cost?.total === "number" &&
    Number.isFinite(cost.total) &&
    cost.total >= 0 &&
    (cost.total > 0 || cost.totalFromProvider === true)
  ) {
    usage.usd = cost.total
    usage.pricing = cost.totalFromProvider === true ? "provider" : "estimate"
  }
  return usage
}

export function usageTotals(spans: Span[]) {
  const models = spans.filter((s) => s.kind === "model")
  const known = models.flatMap((s) => (s.usage ? [s.usage] : []))
  const priced = known.filter((s) => s.usd !== undefined)
  const estimates = priced.filter((s) => s.pricing === "estimate").length
  const sum = (field: "input" | "output" | "cacheRead" | "cacheWrite" | "reasoning" | "total" | "usd") =>
    known.reduce((n, u) => n + (u[field] ?? 0), 0)
  return {
    calls: models.length,
    metered: known.length,
    priced: priced.length,
    input: sum("input"),
    output: sum("output"),
    cacheRead: sum("cacheRead"),
    cacheWrite: sum("cacheWrite"),
    reasoning: known.some((u) => u.reasoning !== undefined) ? sum("reasoning") : undefined,
    total: sum("total"),
    usd: priced.length ? Math.round(sum("usd") * 1e9) / 1e9 : undefined,
    pricing:
      priced.length === 0
        ? "unavailable"
        : estimates === 0
          ? "provider"
          : estimates === priced.length
            ? "estimate"
            : "mixed",
  } as const
}
function distribution(values: number[]) {
  const sorted = [...values].sort((a, b) => a - b)
  const at = (p: number) => sorted[Math.ceil(p * sorted.length) - 1]
  return { samples: values.length, p50: at(0.5), p95: at(0.95) }
}
const totalMs = (spans: Span[]) => spans.reduce((sum, t) => sum + t.ms, 0)
export function breakdown(spans: Span[]) {
  const keys = [...new Set(spans.filter((s) => s.role).map((s) => s.role!))]
  return keys.map((role) => {
    const local = spans.filter((s) => s.role === role)
    const calls = local.filter((s) => s.kind === "model")
    const tools = local.filter((s) => s.kind === "tool")
    const attempts = local.filter((s) => s.kind === "role")
    return {
      role,
      model: local.find((s) => s.model)?.model,
      thinking: local.find((s) => s.thinking)?.thinking,
      elapsedMs: totalMs(attempts) + totalMs(local.filter((s) => s.name === "survey")),
      attempts: attempts.length,
      retries: attempts.filter((s) => (s.attempt ?? 1) > 1).length,
      modelMs: totalMs(calls),
      toolMs: totalMs(tools),
      toolCalls: tools.length,
      firstTokenMs: distribution(
        calls.flatMap((s) => (s.firstTokenMs === undefined ? [] : [s.firstTokenMs])),
      ),
      usage: usageTotals(calls),
    }
  })
}
export function runMode(plan: Plan): RunMode {
  if (plan.retestFrom) return "retest"
  if (plan.agent) return "agent"
  return plan.request?.recording ? "recording" : "checks"
}
// Incidental findings can raise a pass to review. They can never override
// a missing, failed, cancelled or still-running requirement.
export function behaviorVerdict(rows: Row[], verdict: Verdict): Verdict {
  if (
    verdict === "review" &&
    rows.some((row) => row.quality) &&
    !rows.some((row) => !row.quality && row.status === "review")
  )
    return "pass"
  return verdict
}

export function qualityStats(r: Pick<Run, "rows" | "trace">) {
  const scans = (r.trace ?? []).flatMap((s) => (s.kind === "check" && s.quality ? [s.quality] : []))
  const refs = r.rows.filter((row) => row.quality).map(observationRef)
  if (!scans.length && !refs.length) return undefined
  return {
    samples: scans.reduce((n, scan) => n + scan.samples, 0),
    missed: scans.reduce((n, scan) => n + scan.missed, 0),
    refs,
  }
}

export function browserTimings(run: Pick<Run, "trace">) {
  return (run.trace ?? []).flatMap((s) =>
    s.kind === "check" && s.width && s.timing && Object.keys(s.timing).length
      ? [{ width: s.width, ...s.timing }]
      : [],
  )
}

export function timingSummary(t: BrowserTiming) {
  return [
    t.lcpMs !== undefined && `Largest Contentful Paint ${t.lcpMs} ms`,
    t.cls !== undefined && `Layout shift ${t.cls.toFixed(3)}`,
    t.interactionMs !== undefined && `Slowest interaction ${t.interactionMs} ms`,
  ]
    .filter(Boolean)
    .join(" · ")
}

export function measures(r: Run, now = Date.now()) {
  const trace = r.trace ?? []
  const roles = breakdown(trace)
  const planningMs = roles.find((a) => a.role === "planner")?.elapsedMs ?? 0
  const executionMs = Math.max(0, (r.ended ? Date.parse(r.ended) : now) - Date.parse(r.started))
  const actions = trace.filter((s) => s.kind === "action")
  const httpErrors: Record<string, number> = {}
  for (const s of trace)
    if (s.kind === "check")
      for (const [code, n] of Object.entries(s.httpErrors ?? {})) {
        if (/^[45]\d\d$/.test(code)) httpErrors[code] = (httpErrors[code] ?? 0) + n
      }
  const issues = trace.flatMap((s) => (s.problem ? [s.problem] : []))
  const stop = interruption(r)
  if (stop) issues.push(stop.reason === "timeout" ? "timeout" : "interrupted")
  const unique = (rows: Row[]) => [...new Set(rows.map((r) => r.check + "/" + r.id))]
  const blocked = [...new Set(r.rows.flatMap((row) => row.blockedDetails ?? []))]
  return {
    id: r.id,
    verdict: r.verdict,
    behavior: behaviorVerdict(r.rows, r.verdict),
    quality: qualityStats(r),
    browserTimings: browserTimings(r),
    version: r.version,
    revision: r.plan.revision,
    mode: runMode(r.plan),
    durationMs: planningMs + executionMs,
    planningMs,
    executionMs,
    coverage: r.coverage,
    coverageGaps: r.plan.coverageGaps.length,
    roles,
    usage: usageTotals(trace),
    actions: actions.length,
    actionMs: totalMs(actions),
    scripts: (r.activity ?? []).filter((s) => s.tool === "script").length,
    retries: roles.reduce((sum, t) => sum + t.retries, 0),
    followUps: (r.activity ?? []).filter((s) => s.tool === "follow_up").length,
    reusedWidths: [
      ...new Set((r.activity ?? []).flatMap((s) => (s.tool === "reuse" && s.width ? [s.width] : []))),
    ],
    failed: unique(r.rows.filter((row) => row.status === "fail")),
    needsReview: unique(r.rows.filter((row) => row.status === "review")),
    unverified: unique(r.rows.filter((row) => row.status === "inconclusive")),
    blocked,
    blockers: blockers(r),
    simulated: simulated(r),
    skills: r.skills?.map(({ name, kind, status, ms }) => ({ name, kind, status, ms })),
    issues: [...new Set(issues)],
    interruption: stop,
    ...(Object.keys(httpErrors).length ? { httpErrors } : {}),
    toolErrors: trace.filter((t) => t.kind === "tool" && !t.ok).length,
    actionErrors: actions.filter((t) => !t.ok).length,
    bottlenecks: trace
      .filter((s) => s.kind === "model" || s.kind === "tool")
      .sort((a, b) => b.ms - a.ms)
      .slice(0, 5)
      .map(({ kind, role, name, ms, at }) => ({ kind, role, name, ms, at })),
  }
}

export function checkpointKey(row: Row) {
  return observationRef({ ...row, check: ["recording", "agent"].includes(row.check) ? "browser" : row.check })
}
export function compare(before: Run, after: Run) {
  const first = measures(before),
    last = measures(after)
  const index = (r: Run) =>
    new Map(r.rows.filter((o) => o.source !== "completion").map((o) => [checkpointKey(o), o]))
  const a = index(before),
    b = index(after)
  const partial = first.interruption?.usageMayBeIncomplete || last.interruption?.usageMayBeIncomplete
  const changes = [...new Set([...a.keys(), ...b.keys()])]
    .filter((k) => a.get(k)?.status !== b.get(k)?.status)
    .map((key) => ({
      key,
      before: a.get(key)?.status ?? "missing",
      after: b.get(key)?.status ?? "missing",
      title: (b.get(key) ?? a.get(key))!.title,
    }))
  return {
    before: first,
    after: last,
    recheck: recheck(before, after, a, b),
    sameGoal: before.plan.goal === after.plan.goal,
    sameTarget: before.plan.target === after.plan.target,
    sameEnvironmentRevision:
      (before.plan.contextRevision ?? before.plan.revision) ===
      (after.plan.contextRevision ?? after.plan.revision),
    sameWidths: [...before.plan.widths].sort().join() === [...after.plan.widths].sort().join(),
    durationDeltaMs: last.durationMs - first.durationMs,
    tokenDelta:
      !partial && first.usage.calls === first.usage.metered && last.usage.calls === last.usage.metered
        ? last.usage.total - first.usage.total
        : undefined,
    usdDelta:
      !partial &&
      first.usage.calls === first.usage.priced &&
      last.usage.calls === last.usage.priced &&
      first.usage.priced + last.usage.priced > 0
        ? Math.round(((last.usage.usd ?? 0) - (first.usage.usd ?? 0)) * 1e9) / 1e9
        : undefined,
    estimated: [first, last].some((r) => r.usage.priced > 0 && r.usage.pricing !== "provider"),
    changes,
  }
}
export function aggregate(runs: Run[], listings: Pick<Listing, "id" | "mark">[] = []) {
  const done = [...new Map(runs.filter((r) => r.ended && r.verdict !== "running").map((r) => [r.id, r])).values()]
  const withdrawn = new Set(listings.filter((r) => r.mark?.correction).map((r) => r.id))
  const stats = done.map((r) => measures(r))
  const verdicts = ["pass", "fail", "review", "inconclusive", "cancelled"] as const
  const recurrences = new Map<string, { issue: string; target?: string; runs: Set<string> }>()
  for (const [index, s] of stats.entries()) {
    const add = (issue: string, target?: string) => {
      const key = JSON.stringify([target, issue])
      const group = recurrences.get(key) ?? { issue, target, runs: new Set<string>() }
      group.runs.add(s.id)
      recurrences.set(key, group)
    }
    if (s.verdict === "cancelled") continue
    // Infrastructure issues span environments. Check IDs and paths are local.
    for (const issue of s.issues) add(issue)
    if (withdrawn.has(s.id)) continue
    const target = done[index]!.plan.target
    for (const path of s.blocked) add("blocked · " + path, target)
    for (const id of s.failed) add("failed · " + id, target)
    for (const id of s.unverified) add("unverified · " + id, target)
  }
  const metrics = (items: typeof stats) => ({
    samples: items.length,
    verdicts: Object.fromEntries(verdicts.map((v) => [v, items.filter((r) => r.verdict === v).length])),
    durationMs: distribution(items.map((r) => r.durationMs)),
    tokens: distribution(items.filter((s) => s.usage.metered > 0).map((r) => r.usage.total)),
    fullCoverage: items.filter(
      (s) =>
        s.verdict !== "cancelled" &&
        !s.coverageGaps &&
        !s.unverified.length &&
        s.coverage.required > 0 &&
        s.coverage.required === s.coverage.reached,
    ).length,
    withRetries: items.filter((s) => s.retries > 0).length,
    withToolErrors: items.filter((s) => s.toolErrors || s.actionErrors).length,
    withNetworkBlocks: items.filter((s) => s.blocked.length).length,
    withSimulation: items.filter((s) => s.simulated).length,
    blockedBy: Object.fromEntries(
      (["workbench", "setup", "input", "dependency"] as const).map((reason) => [
        reason,
        items.filter((s) => s.blockers.includes(reason)).length,
      ]),
    ),
  })
  return {
    ...metrics(stats),
    followUp: followUp(done, withdrawn),
    signals: signals(done.filter((r) => !withdrawn.has(r.id))),
    usage: usageTotals(done.flatMap((r) => r.trace ?? [])),
    byVersion: [...new Set(stats.map((s) => s.version ?? "unknown"))].map((version) => ({
      version,
      ...metrics(stats.filter((s) => (s.version ?? "unknown") === version)),
    })),
    byMode: [...new Set(stats.map((s) => s.mode))].map((mode) => ({
      mode,
      ...metrics(stats.filter((s) => s.mode === mode)),
      usage: usageTotals(done.flatMap((r, i) => (stats[i]!.mode === mode ? (r.trace ?? []) : []))),
    })),
    recurring: [...recurrences.values()]
      .filter(({ runs }) => runs.size >= 2)
      .map(({ issue, target, runs }) => ({ issue, ...(target && { target }), count: runs.size, runs: [...runs] }))
      .sort((a, b) => b.count - a.count),
  }
}
