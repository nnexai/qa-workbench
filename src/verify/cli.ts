import { accessSync, constants, lstatSync, realpathSync, statSync } from "node:fs"
import { basename, dirname, join, resolve } from "node:path"
import { z } from "zod"
import { saveFile, localFile } from "../cli-files.ts"
import { cliArgs, count, csv, objectInput, readText } from "../cli-input.ts"
import { explain, InputError } from "../model.ts"
import { bundleLimit } from "../proof-zip.ts"
import { code } from "../results.ts"
import { patchLimit } from "../work/git.ts"
import { projectList } from "../work/projects.ts"
import { makeBundle, verifyPackage } from "./bundle.ts"
import { brief } from "./brief.ts"
import { followups } from "./followups.ts"
import { isDeployment } from "./site-notes.ts"
import { currentProject, previewGaps, verificationSchema, type Change } from "./plan.ts"
import { background, execute, open, prepareJob } from "./jobs.ts"
import { junit, unfinishedJunit, type Junit } from "./junit.ts"
import { latestRecords, forget, requestStop } from "./records.ts"
import { historySubjects, releaseHistory } from "./release-history.ts"
import type { Progress, Verified } from "./run.ts"

// Refuse existing outputs before running a large selection. The final write
// is still exclusive in case another process created it in the meantime.
function destination(file: string) {
  const parent = dirname(resolve(file))
  try {
    if (lstatSync(file, { throwIfNoEntry: false }) || !statSync(parent).isDirectory() || !file.trim())
      throw new Error()
    accessSync(parent, constants.X_OK | constants.W_OK)
  } catch {
    throw new InputError("Choose a new file in an existing writable directory.")
  }
  return join(realpathSync(parent), basename(resolve(file)))
}

export async function verifyCommand(args: string[]) {
  const { p, v, only } = cliArgs(
    args,
    [
      "collection",
      "environment",
      "android",
      "release",
      "release-source",
      "release-path",
      "wait-seconds",
      "tests",
      "file",
      "title",
      "checks",
      "against",
      "since",
      "ref",
      "budget",
      "requirement",
      "patch",
      "out",
      "junit",
      "include",
      "expect",
      "audit",
      "result",
      "repeat",
      "remove",
      "stop",
      "last",
    ],
    [
      "all",
      "schema",
      "tracked",
      "plan",
      "list",
      "wait",
      "background",
      "affected",
      "challenge",
      "add-controls",
      "allow-commit",
      "investigate",
      "brief",
      "history",
    ],
  )
  if (v.brief && (v.json || v.plan || v.background))
    throw new InputError("Use --brief for a finished verification without --json, --plan or --background.")
  if (v.schema && !p.length) {
    only("schema")
    return z.toJSONSchema(verificationSchema, { io: "input" })
  }
  if (v.audit !== undefined && !p.length) {
    only("audit", "expect")
    const report = verifyPackage(localFile(v.audit, bundleLimit), v.expect)
    if (!report.intact) process.exitCode = 2
    return report
  }
  if (v.history && !p.length) {
    only("history", "environment", "android")
    if (v.environment !== undefined && v.android !== undefined)
      throw new InputError("Choose either --environment or --android with --history.")
    if (v.environment !== undefined) return releaseHistory({ kind: "environment", id: v.environment })
    return v.android !== undefined ? releaseHistory({ kind: "android", id: v.android }) : historySubjects()
  }
  if (v.list && !p.length) {
    only("list", "last")
    return latestRecords(count(v.last, 50, 500)).map((r) => ({ ...r, view: view(r.id, r.targets) }))
  }
  if (v.stop !== undefined && !p.length) {
    only("stop")
    return requestStop(v.stop)
  }
  if (v.remove !== undefined && !p.length) {
    only("remove")
    return forget(v.remove)
  }
  const reporting = ["out", "junit", "include", "plan", "expect", "background", "brief"] as const
  const saving = v.out !== undefined || v.junit !== undefined
  if (v.background && (v.plan || saving))
    throw new InputError(
      "Use --background to start a verification, then --result ID --wait with --out FILE.zip or --junit FILE.xml to collect it.",
    )
  if (v.plan && (v.expect !== undefined || saving))
    throw new InputError("Use --plan alone to preview. Run the reviewed plan with --expect, --out or --junit.")
  if (v.include !== undefined && v.out === undefined)
    throw new InputError("Use --include with --out FILE.zip.")
  const mode = z.enum(["summary", "evidence"]).parse(v.include ?? "summary")
  const files = [v.out, v.junit].flatMap((file) => (file === undefined ? [] : [destination(file)]))
  if (new Set(files).size !== files.length) throw new InputError("Use different files for --out and --junit.")
  const saveJunit = (id: string, make: () => Junit) =>
    v.junit === undefined ? undefined : writeJunit(id, v.junit, make)
  function report(verified: Verified) {
    const result = deliver(verified, mode, v.out)
    const xml = saveJunit(result.id, () => junit(verified))
    if (xml && !xml.saved && result.verdict !== "cancelled") process.exitCode = 2
    return v.brief ? brief(result) + junitNote(xml) : { ...result, junit: xml }
  }
  if (v.result !== undefined && !p.length) {
    only("result", "out", "junit", "include", "wait", "brief")
    const { verified, progress } = await open(v.result, v.wait).catch((e) => {
      const known = v.junit === undefined ? undefined : listed(v.result!)
      if (known) saveJunit(known.id, () => unfinishedJunit(known, explain(e)))
      throw e
    })
    if (verified) return report(verified)
    process.exitCode = 2
    const xml = saveJunit(progress.id, () => {
      if (!progress.ended) throw new InputError("The verification is still running. Add --wait to collect it.")
      return unfinishedJunit(progress, progress.error ?? "Verification ended without a result.")
    })
    if (v.brief)
      return (
        "# QA · " +
        progress.phase +
        "\n\nNo verified result yet. See `qa verify --result " +
        progress.id +
        (progress.ended ? "`." : " --wait --brief`.") +
        "\n" +
        junitNote(xml)
      )
    return { ...progress, view: view(progress.id, progress.targets), junit: xml }
  }
  let input: unknown
  let change: Change | undefined
  if (v.repeat !== undefined) {
    only("repeat", "add-controls", "release", "allow-commit", ...reporting)
    if (p.length) throw new InputError("Use --repeat with a completed report ID and no other targets.")
  } else if (v.file !== undefined) {
    only("file", "allow-commit", ...reporting)
    if (p.length) throw new InputError("Specify targets in the file or on the command line.")
    input = objectInput(v.file)
  } else if (v.android !== undefined) {
    only("android", "title", "allow-commit", ...reporting)
    if (p.length) throw new InputError("Choose Android journeys without other targets.")
    const journeys = csv(v.android)
    input = {
      format: "qa.verify/v1", title: v.title,
      ...(journeys.length > 1 ? { deployments: journeys.map((android) => ({ android })) } : { android: v.android }),
    }
  } else if (v.environment !== undefined) {
    only("environment", "tests", "title", "release", "release-source", "release-path", "wait-seconds", ...reporting)
    if (p.length) throw new InputError("Choose one deployment without other targets.")
    if (v.release === undefined && (v["release-source"] !== undefined || v["release-path"] !== undefined || v["wait-seconds"] !== undefined))
      throw new InputError("Use --release with the public build identifier to check.")
    input = {
      format: "qa.verify/v1",
      environment: v.environment,
      release: v.release === undefined ? undefined : {
        source: v["release-source"] ?? "entry",
        path: v["release-path"] ?? "/version",
        expected: v.release,
      },
      waitSeconds: v["wait-seconds"] === undefined ? undefined : count(v["wait-seconds"], 1, 600),
      tests: v.tests === undefined ? undefined : csv(v.tests),
      title: v.title,
    }
  } else {
    const common = [
      "collection",
      "title",
      "affected",
      "since",
      "challenge",
      "investigate",
      ...reporting,
    ] as const
    if (v.all) {
      only("all", ...common)
      if (p.length) throw new InputError("Choose explicit project IDs or --all.")
    }
    const collections = v.collection === undefined ? [] : csv(v.collection)
    let projects: string[]
    if (v.all) {
      const registered = projectList()
      projects = [...registered.projects.map((e) => e.id), ...registered.unavailable]
    } else {
      projects = (p.length || collections.length ? p : ["."]).map((id) =>
        id === "." ? currentProject() : id,
      )
    }
    if (projects.length !== 1 || collections.length) only(...common, ...(v.all ? ["all" as const] : []))
    else if (!v.all) only(...common, "ref", "against", "budget", "checks", "requirement", "patch", "tracked")
    if ((v.affected || v.since !== undefined) && !projects.length)
      throw new InputError("Choose a project to check changed files.")
    if (v.since !== undefined && (v.patch !== undefined || v.tracked))
      throw new InputError("A private change uses its base commit. Omit --since.")
    if (v.tracked && v.patch !== undefined) throw new InputError("Choose either --tracked or --patch FILE.")
    if (v.tracked) change = "tracked"
    if (v.patch !== undefined) change = { origin: "file", bytes: localFile(v.patch, patchLimit) }
    if (v.challenge && !projects.length) throw new InputError("Choose a project to test deliberate faults.")
    if (v.challenge && change) throw new InputError("Use a committed revision to test deliberate faults.")
    if (v.investigate && (!projects.length || change))
      throw new InputError("Choose a committed project to investigate a regression.")
    const selection = {
      investigate: v.investigate,
      challenge: v.challenge,
      ref: v.ref,
      against: v.against,
      affected: v.affected,
      since: v.since,
      budget: v.budget === undefined ? undefined : count(v.budget, 1800, 14400),
      checks: v.checks === undefined ? undefined : csv(v.checks),
      brief: v.requirement === undefined ? undefined : readText(v.requirement),
    }
    input = {
      format: "qa.verify/v1",
      title: v.title,
      projects: projects.map((project) => ({ project, ...selection })),
      collections,
    }
  }
  if (v["allow-commit"] && (!v.expect || v.plan))
    throw new InputError("Review with --plan first. Use --allow-commit only with --expect STAMP when starting the run.")
  const job =
    v.repeat !== undefined
      ? { repeat: v.repeat, expect: v.expect, addControls: v["add-controls"], release: v.release, allowCommit: v["allow-commit"] }
      : { input, expect: v.expect, change, allowCommit: v["allow-commit"] }
  if (v.plan) {
    const preview = await prepareJob(job)
    if (previewGaps(preview)) process.exitCode = 2
    else if (
      preview.subjects.some(
        (s) =>
          "plan" in s && s.kind === "project" && (s.plan.changes?.review || s.challenge?.faults.length === 0),
      )
    )
      process.exitCode = 3
    return preview
  }
  if (v.background) {
    const progress = await background(job)
    return { ...progress, view: view(progress.id, progress.targets) }
  }
  const ctrl = new AbortController()
  const cancel = () => ctrl.abort()
  process.on("SIGHUP", cancel)
  process.on("SIGINT", cancel)
  process.on("SIGTERM", cancel)
  let admitted: Progress | undefined
  try {
    return report(await execute(job, { signal: ctrl.signal, admitted: (progress) => (admitted = progress) }))
  } catch (e) {
    const started = admitted
    if (started) saveJunit(started.id, () => unfinishedJunit(started, explain(e)))
    throw e
  } finally {
    process.off("SIGHUP", cancel)
    process.off("SIGINT", cancel)
    process.off("SIGTERM", cancel)
  }
}

const view = (id: string, targets: { kind: string }[]) =>
  (isDeployment(targets[0]) ? "#runs/report/" : "#projects/verify/") + id
// A CI job still needs a red report when a known record was changed. An
// unknown ID is a mistake in the command and leaves no file.
function listed(id: string) {
  try {
    const records = latestRecords(-1)
    return id === "latest" ? records[0] : records.find((r) => r.id === id)
  } catch {
    return
  }
}
function writeJunit(id: string, file: string, make: () => Junit) {
  try {
    const { xml, ...counts } = make()
    const { path, bytes } = saveFile(id, file, Buffer.from(xml))
    return { saved: true as const, path, bytes, ...counts }
  } catch (e) {
    const error = e instanceof InputError ? e.message : "The JUnit file could not be created."
    return { saved: false as const, error }
  }
}
function junitNote(file: ReturnType<typeof writeJunit> | undefined) {
  if (!file) return ""
  if (!file.saved) return "\n**JUnit file unavailable.** " + file.error + "\n"
  const { tests, failures, errors, skipped } = file
  const counts = [tests + (tests === 1 ? " case" : " cases"), failures + " failed", errors + " unverified", skipped + " not run"]
  return "\nJUnit XML saved · " + counts.join(" · ") + "\n"
}
function deliver(verified: Verified, mode: "summary" | "evidence", out?: string) {
  const result = { ...verified.result, view: view(verified.result.id, verified.result.items), followups: followups(verified) }
  process.exitCode = code(result.verdict)
  if (out === undefined) return result
  try {
    const data = makeBundle(verified, mode)
    const checked = verifyPackage(data)
    if (!checked.intact) throw new InputError(checked.reasons[0] ?? "Could not verify the exported report.")
    const saved = saveFile(result.id, out, data)
    return { ...result, bundle: { ...saved, ...checked } }
  } catch (e) {
    if (result.verdict !== "cancelled") process.exitCode = 2
    return {
      ...result,
      bundle: {
        intact: false,
        error: e instanceof InputError ? e.message : "The report could not be packaged.",
      },
    }
  }
}
