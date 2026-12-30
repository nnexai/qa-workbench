import { saveFile, localFile } from "../cli-files.ts"
import { z } from "zod"
import { cliArgs, count, csv, jsonInput, objectInput, readText } from "../cli-input.ts"
import { init } from "../local.ts"
import { InputError, key } from "../model.ts"
import { code } from "../results.ts"
import { attemptFor, auditEvidence, evidence } from "./artifacts.ts"
import { retry, submit, submitTrial, wait, wake } from "./dispatch.ts"
import { projectDoctor } from "./doctor.ts"
import { compareEvidence } from "./compare.ts"
import { bundleLimit, exportBundle, verifyBundle } from "./export.ts"
import { patchLimit } from "./git.ts"
import {
  project,
  projectInfo,
  projectList,
  inspectProject,
  installProject,
  forgetProject,
  prepareWork,
  projectSchemaDocument,
} from "./projects.ts"
import { deleteWork, patchFor, pending, recent, stopWork, work } from "./store.ts"
import { receipt } from "./summary.ts"
import { draft } from "./intake.ts"
import { assign, openRequests, revise } from "./requests.ts"
import { board } from "./insights.ts"
import { sweep } from "./sweep.ts"
import { sweepBrief } from "./sweep-brief.ts"
import { calibrate } from "./calibrate.ts"
import { isolate } from "./isolate.ts"
import { prepareTrial } from "./trial.ts"
import { followup } from "./followup.ts"
import { orderSchema, refName, summary, type Work } from "./types.ts"

export function projectCommand(args: string[]) {
  const { p, v, only } = cliArgs(
    args,
    ["id", "file", "ref", "node", "bun", "flutter", "pub", "fixtures", "numpy", "controls"],
    ["replace", "schema", "android"],
  )
  if (!p.length && v.schema) {
    only("schema")
    return projectSchemaDocument()
  }
  const [op, dir] = p
  if (op === "doctor" && p.length <= 2) {
    only()
    const data = projectDoctor(dir)
    if (!data.available) process.exitCode = 2
    return data
  }
  if (op === "list" && p.length === 1) {
    only()
    return projectList()
  }
  if (dir && p.length === 2) {
    if (op === "show") {
      only()
      return projectInfo(project(dir))
    }
    if (op === "remove") {
      only()
      return forgetProject(dir)
    }
    if (op === "add" || op === "inspect") {
      only(
        "id",
        "file",
        "ref",
        "node",
        "bun",
        "flutter",
        "pub",
        "fixtures",
        "numpy",
        "android",
        "controls",
        ...(op === "add" ? ["replace" as const] : []),
      )
      const inspected = inspectProject(dir, {
        id: v.id,
        ref: v.ref,
        node: v.node,
        bun: v.bun,
        flutter: v.flutter,
        pub: v.pub,
        fixtures: v.fixtures,
        numpy: v.numpy,
        android: v.android,
        controls: v.controls === undefined ? undefined : jsonInput(v.controls),
        profile: v.file === undefined ? undefined : objectInput(v.file),
      })
      if (op === "add") {
        init()
        installProject(inspected.project, v.replace)
      }
      return { registered: op === "add", ...inspected, project: projectInfo(inspected.project) }
    }
  }
  throw new InputError("Use qa project inspect PATH or qa project --help.")
}

function result(w: Work, compact?: boolean) {
  process.exitCode = w.verdict === "queued" ? 2 : code(w.verdict)
  return compact ? receipt(w) : w
}

function localChange(tracked?: boolean, patch?: string) {
  if (tracked && patch !== undefined) throw new InputError("Choose either --tracked or --patch FILE.")
  if (tracked) return "tracked" as const
  if (patch !== undefined) return { origin: "file" as const, bytes: localFile(patch, patchLimit) }
}

export async function workCommand(args: string[]) {
  const { p, v, only } = cliArgs(
    args,
    [
      "ref",
      "since",
      "against",
      "title",
      "checks",
      "key",
      "file",
      "budget",
      "project",
      "last",
      "timeout",
      "check",
      "attempt",
      "name",
      "out",
      "mode",
      "include",
      "patch",
      "from-trial",
      "assign",
      "requirement",
      "expect",
      "controls",
      "limit",
    ],
    ["no-confirm", "summary", "schema", "background", "tracked", "open", "plan", "again", "affected", "brief"],
  )
  const [op, id] = p
  if (!op && v.schema) {
    only("schema")
    return z.toJSONSchema(orderSchema, { io: "input" })
  }
  if (p.length > 2) throw new InputError("See qa work --help.")
  if (op === "board" && !id) {
    only()
    return board()
  }
  if (op === "calibrate") {
    only("controls", "again", "background", "plan", "expect")
    if (v.plan && v.background) throw new InputError("A calibration preview does not start work.")
    const data = await calibrate(
      {
        project: id,
        controls: v.controls === undefined ? undefined : csv(v.controls),
        again: v.again,
        plan: v.plan,
        expect: v.expect,
      },
      !!v.background,
    )
    const states = data.items.map((w) => w.calibration.state)
    process.exitCode = states.includes("cancelled")
      ? 130
      : states.includes("missed") || states.includes("different")
        ? 1
        : !data.total || data.blocked.length || states.includes("inconclusive")
          ? 2
          : 0
    return data
  }
  if (op === "sweep" && !id) {
    only("mode", "project", "background", "plan", "expect", "brief")
    if (v.brief && v.json) throw new InputError("Choose either --brief or --json.")
    if (v.plan && v.background) throw new InputError("A sweep preview does not start work.")
    const projects = v.project !== undefined ? csv(v.project) : undefined
    const data = await sweep(
      {
        mode: v.mode,
        plan: v.plan,
        expect: v.expect,
        projects,
      },
      !!v.background,
    )
    const statuses = [
      ...data.items,
      ...(data.mode === "requests" ? [] : (data.status ?? [])),
      ...(data.remaining ?? []),
      ...(data.held ?? []),
    ].map((w) => w.verdict)
    process.exitCode = statuses.includes("cancelled")
      ? 130
      : statuses.includes("fail")
        ? 1
        : data.blocked.length ||
            statuses.includes("inconclusive") ||
            statuses.includes("untested") ||
            (data.mode !== "requests" && data.status?.some((p) => p.active.length)) ||
            data.remaining?.some((r) => r.verdict !== "review")
          ? 2
          : statuses.includes("review")
            ? 3
            : 0
    return v.brief ? sweepBrief(data, projects, process.exitCode) : data
  }
  if (op === "list" && !id) {
    only("project", "last", "open")
    if (v.open)
      return openRequests(v.project === undefined ? undefined : key.parse(v.project)).slice(
        0,
        count(v.last, 50, 500),
      )
    return recent(v.project === undefined ? undefined : key.parse(v.project), count(v.last, 50, 500))
  }
  if (op === "resume" && !id) {
    only()
    await wake()
    return pending()
  }
  if (op === "draft" && id) {
    only("requirement", "ref")
    if (!v.requirement) throw new InputError("Supply the request with --requirement FILE or --requirement -.")
    return draft({ project: id, brief: readText(v.requirement) }, refName.optional().parse(v.ref))
  }
  if (op === "run" || op === "submit" || op === "plan") {
    const flags = [
      "patch",
      "tracked",
      ...(op === "plan" ? [] : ["expect" as const]),
      ...(op === "run" ? ["summary" as const] : []),
    ] as const
    let input: unknown
    if (v.file !== undefined && !id) {
      only("file", ...flags)
      input = objectInput(v.file)
    } else if (id && v.file === undefined) {
      only(
        "title",
        "checks",
        "ref",
        "against",
        "key",
        "no-confirm",
        "budget",
        "requirement",
        "affected",
        "since",
        ...flags,
      )
      const story =
        v.requirement === undefined
          ? undefined
          : draft({ project: id, brief: readText(v.requirement) }, v.ref).order
      input = {
        ...story,
        project: id,
        title: v.title ?? story?.title,
        ref: v.ref,
        against: v.against,
        since: v.since,
        affected: v.affected,
        key: v.key,
        checks: v.checks === undefined ? story?.checks : csv(v.checks),
        budget: v.budget === undefined ? undefined : Number(v.budget),
        confirm: !v["no-confirm"],
      }
    } else throw new InputError("Choose a project ID or --file ORDER.json.")
    const change = localChange(v.tracked, v.patch)
    if (op === "plan") return prepareWork(input, change).plan
    const w = await submit(input, undefined, op === "run", change, v.expect)
    if (op === "submit") return summary(w)
    return result(w, v.summary)
  }
  if (op === "verify" && !id && v.file) {
    only("file")
    const audit = verifyBundle(localFile(v.file, bundleLimit))
    if (!audit.intact) process.exitCode = 2
    return audit
  }
  if (!id) throw new InputError("Choose a work ID. See qa work --help.")
  if (op === "trial") {
    if (v.plan) only("patch", "tracked", "from-trial", "plan", "budget")
    else if (v.background) only("patch", "tracked", "from-trial", "budget", "expect", "background")
    else only("patch", "tracked", "from-trial", "budget", "expect", "summary")
    const reuse = v["from-trial"]
    if (reuse !== undefined && (v.tracked || v.patch !== undefined))
      throw new InputError("Choose just one source for the private fix.")
    const change =
      reuse === undefined ? localChange(v.tracked, v.patch) : { fromTrial: z.uuidv4().parse(reuse) }
    if (!change) throw new InputError("Choose a private fix with --tracked, --patch FILE or --from-trial ID.")
    const budget = v.budget === undefined ? undefined : count(v.budget, 1800, 14400)
    if (v.plan) return prepareTrial(id, change, budget).plan
    const item = await submitTrial(id, change, { budget, background: v.background, expect: v.expect })
    return v.background ? summary(item) : result(item, v.summary)
  }
  if (op === "isolate") {
    only("limit", "check", "plan", "expect")
    const report = await isolate(id, {
      check: v.check,
      limit: v.limit === undefined ? undefined : count(v.limit, 6, 16),
      plan: v.plan,
      expect: v.expect,
    })
    process.exitCode =
      report.status === "cancelled" ? 130 : ["planned", "isolated"].includes(report.status) ? 0 : 2
    return report
  }
  if (op === "revise") {
    if (v.plan) only("file", "assign", "plan")
    else only("file", "assign", "summary", "background", "expect")
    if ((v.file === undefined) === (v.assign === undefined))
      throw new InputError("Choose either --assign 1=check,2=check/case or --file FILE.")
    const { order, previous } =
      v.assign === undefined ? revise(id, objectInput(v.file!)) : assign(id, csv(v.assign))
    if (v.plan) return prepareWork(order).plan
    const item = await submit(order, previous, !v.background, undefined, v.expect)
    return v.background ? summary(item) : result(item, v.summary)
  }
  if (op === "wait") {
    only("timeout", "summary")
    return result(await wait(id, { timeout: v.timeout ? count(v.timeout, 60, 86400) : undefined }), v.summary)
  }
  if (op === "show") {
    only("summary")
    const w = work(id)
    return { ...(v.summary ? receipt(w) : w), followup: followup(w) }
  }
  if (op === "retry") {
    only("ref", "against", "summary")
    return result(await retry(id, v.ref, v.against, true), v.summary)
  }
  if (op === "stop") {
    only()
    return stopWork(id)
  }
  if (op === "remove") {
    only()
    return deleteWork(id)
  }
  if (op === "verify") {
    only()
    const audit = auditEvidence(work(id))
    if (!audit.intact) process.exitCode = 2
    return audit
  }
  if (op === "export") {
    only("out", "include")
    if (!v.out) throw new InputError("Choose a new ZIP file with --out FILE.zip.")
    const w = work(id)
    const mode = z.enum(["summary", "evidence", "all"]).parse(v.include ?? "summary")
    const bytes = exportBundle(w, mode)
    return { ...saveFile(w.id, v.out, bytes), include: mode }
  }
  if (op === "patch") {
    only("out")
    if (!v.out) throw new InputError("Choose a new file with --out FILE.patch.")
    const w = work(id)
    return saveFile(w.id, v.out, patchFor(w).bytes)
  }
  if (op === "compare") {
    only("check","attempt","name")
    return compareEvidence(work(id),v)
  }
  if (op === "evidence") {
    only("check", "attempt", "name", "out")
    const w = work(id)
    if (!v.check && !v.name && !v.out && !v.attempt)
      return w.results.flatMap((r) =>
        r.attempts.map(({ check, kind, artifacts }) => ({ check, kind, artifacts })),
      )
    if (!v.check || !v.name || !v.out)
      throw new InputError("Choose --check ID --name FILE --out PATH and optionally --attempt KIND.")
    const a = attemptFor(w, v.check, v.attempt ?? "candidate")
    const bytes = evidence(
      w.id,
      a,
      a.artifacts.findIndex((art) => art.name === v.name),
    )
    return saveFile(w.id, v.out, bytes)
  }
  throw new InputError("See qa work --help.")
}
