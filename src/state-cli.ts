import { setTimeout as delay } from "node:timers/promises"
import { z } from "zod"
import { cliArgs, count, csv } from "./cli-input.ts"
import { memberships } from "./collections.ts"
import { withScreenshots } from "./handoff.ts"
import { changeSummary } from "./insights.ts"
import { evaluationHint } from "./lab-summary.ts"
import { runId } from "./library-cli.ts"
import { connect, live } from "./live.ts"
import { getRun, init } from "./local.ts"
import { getMarker } from "./marker.ts"
import { measures, qualityStats } from "./metrics.ts"
import { InputError, type Catalog, type Run } from "./model.ts"
import { overview } from "./overview.ts"
import type { Preparation } from "./preparation.ts"
import { pendingOrigin } from "./redirect.ts"
import { withSummary } from "./reporter.ts"
import { code, summary } from "./results.ts"
import { active, removeRun } from "./run.ts"
import { blockers, simulated } from "./run-context.ts"
import { observationRef } from "./scopes.ts"
import { scratchFiles } from "./scratch.ts"
import { catalog } from "./workspace.ts"

function approval(id?: string) {
  const request = id && pendingOrigin(id)
  if (request) return { id, origin: request.origin, until: request.until }
  return null
}

async function workspace(port?: string, full = false, last?: string) {
  const { projectList } = await import("./work/projects.ts")
  const { pending, recent } = await import("./work/store.ts")
  const { openRequests } = await import("./work/requests.ts")
  const projects = projectList()
  const projectWork = full ? (await import("./work/insights.ts")).board() : {
    view: "#projects", registered: projects.projects.map((p) => p.id), unavailable: projects.unavailable,
    active: pending(), recent: recent(undefined, count(last, 5, 500), undefined, false),
    requests: openRequests().slice(0, count(last, 5, 500)),
  }
  const server = await connect(port, true)
  const { catalog: c, ...transient } = server
    ? await server.api<{ catalog: Catalog } & Record<string, unknown>>("state")
    : { catalog: catalog() }
  const common = {
    format: "qa.workspace/v1",
    projectWork,
    server: server
      ? { online: true, port: server.port, url: "http://127.0.0.1:" + server.port }
      : { online: false },
    active: c.active ?? null,
    approval: approval(c.active),
    planning: c.planning ?? null,
    signIn: null,
    reviews: [],
    sessions: [],
    previews: [],
    ...transient,
    batches: c.collections.flatMap((g) =>
      g.batch && !g.batch.ended && !g.batch.error ? [{ ...g.batch, collection: g.id }] : [],
    ),
  }
  if (full) return { ...c, ...common }
  return {
    ...common,
    pi: c.pi,
    defaultModel: c.defaultModel,
    models: c.models,
    counts: {
      environments: c.environments.length,
      cases: c.cases.length,
      collections: c.collections.length,
      runs: c.runs.length,
    },
    environments: c.environments.map((e) => e.name),
    unavailableCases: c.unavailableCases,
    collections: c.collections.map(({ id, title, status }) => ({ id, title, ...status.summary })),
    recent: c.runs
      .slice(0, count(last, 5, 500))
      .map(({ id, target, started, verdict, behavior, saved, mark }) => ({
        id,
        target,
        started,
        verdict,
        behavior,
        saved,
        title: mark?.title,
        correction: mark?.correction,
      })),
  }
}

// A stable, small receipt for agents. The detailed requirement-by-requirement
// transport is still export --json. This view also works during execution.
export function receipt(run: Run) {
  const { goal, ...item } = summary(run)
  const mark = getMarker(run.id)
  const display = run.ended ? overview(withSummary(run)) : undefined
  return {
    format: "qa.run-status/v1",
    ...item,
    summary: display && (display.lead || display.fallback || display.rest || undefined),
    view: "#runs/" + run.id,
    title: mark?.title,
    correction: mark?.correction,
    collections: memberships({ run: run.id }),
    stopReason: run.stopReason,
    simulated: simulated(run),
    blockedBy: blockers(run),
    gaps: run.plan.coverageGaps,
    quality: qualityStats(run),
    attention: run.rows.filter((r) => r.status !== "pass").map(observationRef),
    usage: measures(run).usage,
    approval: run.ended ? null : approval(run.id),
    progress: run.ended ? undefined : { last: run.events.at(-1), activity: run.activity?.at(-1) },
    evaluation: evaluationHint(run),
  }
}

function inspect(run: Run, section?: string) {
  switch (section) {
    case undefined:
      return run
    case "plan":
      return run.plan
    case "checks":
      return run.rows.map((row) => ({ ...row, ref: observationRef(row) }))
    case "quality":
      return {
        ...qualityStats(run),
        rows: run.rows.filter((row) => row.quality).map((row) => ({ ...row, ref: observationRef(row) })),
      }
    case "timeline":
      return run.events
    case "activity":
      return run.activity ?? []
    case "trace":
      return run.trace ?? []
    case "summary": {
      const o = overview(withSummary(run))
      return {
        ...receipt(run),
        lead: o.lead,
        rest: o.rest,
        fallback: o.fallback,
        coverageText: o.gaps,
        byWidth: Array.from(o.byWidth),
      }
    }
    case "comparison":
      return changeSummary(run) ?? null
    case "evaluation":
      return evaluationHint(run)
    case "recordings":
      return run.recordings ?? {}
    default:
      throw new InputError("Choose a section listed in qa show --help.")
  }
}

export async function stateCommand(command: string, args: string[]) {
  const { p, v, only } = cliArgs(args, ["port", "timeout", "last", "section", "confirm", "finding"], ["full"])
  init()
  if (command === "state" && !p.length) {
    only("port", "full", "last")
    if (v.last !== undefined && v.full)
      throw new InputError("Use --last only with the compact workspace state.")
    return workspace(v.port, v.full, v.last)
  }
  if (p.length > 1 || (!p.length && command !== "status" && command !== "wait"))
    throw new InputError("Choose one run ID or latest.")
  const id = runId(p[0] ?? active())
  if (command === "remove") {
    only("confirm")
    const run = getRun(id)
    if (v.confirm === undefined)
      return { ...summary(run), removed: false, confirm: id, collections: memberships({ run: id }) }
    if (v.confirm !== id) throw new InputError("Confirm the exact run ID returned by qa remove ID.")
    removeRun(id)
    return { id, removed: true }
  }
  if (command === "show") {
    if (v.finding !== undefined) {
      only("finding")
      const run = getRun(id)
      const rows = run.rows.filter(
        (row) =>
          observationRef(row) === v.finding ||
          (row.id === "restricted" &&
            row.title === "Network scope" &&
            v.finding === "restricted@" + (row.width ?? "run")),
      )
      if (!rows.length) throw new InputError("Choose an observation ref from qa show ID --section checks.")
      return { id, ref: v.finding, rows }
    }
    only("section")
    return inspect(getRun(id), v.section)
  }
  if (command === "wait") {
    only("timeout")
    const until = Date.now() + count(v.timeout, 3600, 86400) * 1000
    for (;;) {
      active() // recover a crashed worker before inspecting its last snapshot
      const run = getRun(id)
      const pending = !run.ended && approval(id)
      if (run.ended || pending || Date.now() >= until) {
        process.exitCode = code(run.verdict)
        return { ...receipt(run), timedOut: (!run.ended && !pending) || undefined }
      }
      await delay(400)
    }
  }
  only("full")
  active()
  const run = getRun(id)
  const status = receipt(run)
  if (!v.full) return status
  return {
    ...status,
    run: withScreenshots(withSummary(run)),
    mark: getMarker(id),
    comparison: changeSummary(run) ?? null,
    scratch: scratchFiles(id),
  }
}

export async function sessionCommand(command: string, args: string[]) {
  const { p, v, only } = cliArgs(
    args,
    ["port", "timeout", "collection"],
    ["replace", "fresh", "allow-commit", "allow-simulation", "none"],
  )
  const [op, arg] = p
  if (command === "planning" || command === "preview") {
    if (p.length !== 2 || !arg) throw new InputError("Choose an action and ID from qa state.")
    const id = z.uuidv4().parse(arg)
    if (command === "planning" && op === "wait") only("port", "timeout")
    else only("port")
    const api = await live(v.port)
    if (command === "preview") {
      if (op === "show") return api("previews/" + id)
      if (op === "discard") return api("discard", { token: id })
      throw new InputError("Use preview show TOKEN or preview discard TOKEN.")
    }
    if (op === "cancel" || op === "stop") return api("stop-planning", { id })
    if (op !== "show" && op !== "wait") throw new InputError("Use planning show|wait|cancel ID.")
    const until = Date.now() + count(v.timeout, 1800, 86400) * 1000
    for (;;) {
      const job = await api<Preparation>("preparations/" + id)
      if (op === "show") return job
      if (job.stage !== "inspecting" && job.stage !== "planning") {
        process.exitCode =
          job.stage === "started" ? 0 : job.stage === "cancelled" ? 130 : job.stage === "review" ? 3 : 2
        return job
      }
      if (Date.now() >= until) {
        process.exitCode = 2
        return { ...job, timedOut: true }
      }
      await delay(400)
    }
  }
  if (v.collection !== undefined && v.none) throw new InputError("Choose --collection or --none.")
  const ids = v.none ? [] : v.collection === undefined ? undefined : csv(v.collection)
  if (command === "save" && p.length === 2) {
    only("port", "collection", "none", "replace")
    return (await live(v.port))("save", { token: op, name: arg, overwrite: v.replace, collections: ids })
  }
  if (command === "start" && p.length === 1) {
    only("port", "collection", "none", "fresh", "allow-commit", "allow-simulation")
    if (v["allow-commit"] && v["allow-simulation"]) throw new InputError("Simulations cannot submit.")
    return (await live(v.port))("start", {
      token: op,
      fresh: v.fresh,
      allowCommit: v["allow-commit"],
      allowSimulation: v["allow-simulation"],
      collections: ids,
    })
  }
  throw new InputError("Use start TOKEN or save TOKEN NAME with a preview obtained from qa state.")
}
