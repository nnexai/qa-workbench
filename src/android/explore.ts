import { existsSync, mkdirSync, mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { z } from "zod"
import { cliArgs } from "../cli-input.ts"
import { InputError, key } from "../model.ts"
import { code } from "../results.ts"
import { execute, prepareJob } from "../verify/jobs.ts"
import { inspectApk, runJourney, snapshotApk, type JourneyOptions } from "./driver.ts"
import { editorStart, reviewJourney, saveJourney } from "./editor.ts"
import { exploration, selector } from "./explore-agent.ts"
import { discoveryAccess, discoverOnStaging } from "./explore-staging.ts"
import { openingCheck } from "./opening.ts"
import { build, configFile, configured, describe, registerAndroid } from "./registry.ts"
import { journeySchema } from "./spec.ts"

async function selectedBuild(file: string | undefined, name: string | undefined, temp: string, signal: AbortSignal, staged: boolean) {
  if (file !== undefined) {
    // Keep the original bytes pinned until the proposal has been saved.
    const apk = join(temp, "app.apk")
    const { sha256 } = await snapshotApk(file, apk, signal)
    const info = await inspectApk(apk, signal)
    if (info.sha256 !== sha256) throw new InputError("The Android build changed while opening it.")
    return { apk, info }
  }
  const registered = configured(key.parse(name))
  if (staged) {
    if (!registered.staging) throw new InputError("Choose an Android app registered with a staging policy.")
    return { apk: build(registered), info: registered.info, registered }
  }
  if (registered.staging) throw new InputError("For staging discovery, list the permitted button labels with --may-tap and review with --plan.")
  const { source } = editorStart(registered.name)
  const app = configured(source.name)
  if (app.guest || app.staging || describe(app).identity !== source.identity || app.info.sha256 !== source.sha256)
    throw new InputError("Choose an unchanged, offline Android app to explore.")
  return { apk: build(app), info: app.info, source }
}

export async function discoverOffline(
  options: Pick<JourneyOptions, "apk" | "sha256" | "journey" | "output" | "signal">,
  limit: number, goal: string, model?: string,
) {
  const explore = exploration(limit, selector(goal, model, options.signal))
  const attempt = await runJourney({ ...options, explore })
  const path = explore.path
  if (attempt.error || !path) return { error: attempt.error ?? "No route was confirmed." }
  const { journey } = options
  return { journey: journeySchema.parse({ ...journey, steps: [...path, ...journey.steps] }) }
}

export async function exploreCommand(args: string[]) {
  const { p, v } = cliArgs(args,
    ["apk", "visible", "visible-id", "title", "hint", "max-steps", "model", "save-as",
      "environment", "staging", "may-tap", "expect"], ["agent", "plan", "allow-commit"])
  if (p.length !== (v.apk === undefined ? 1 : 0) || !v.agent)
    throw new InputError("Use qa android explore with NAME or --apk FILE.apk, --agent and --visible TEXT or --visible-id ID.")
  const title = "Find " + (v.visible ?? v["visible-id"] ?? "")
  const expected = openingCheck({ label: v.visible, id: v["visible-id"],
    title: v.title ?? (title.length <= 160 ? title : "Find the expected screen") })
  const limit = z.string().regex(/^(?:[1-9]|1[0-2])$/, "Use 1 to 12 actions.").parse(v["max-steps"] ?? "6")
  const hint = z.string().trim().min(1).max(160).regex(/^[^\p{C}\u2028\u2029]+$/u).optional().parse(v.hint)
  const name = key.optional().parse(v["save-as"])
  if (name && existsSync(configFile(name))) throw new InputError("That journey already exists. Choose a new --save-as name.")
  const goal = [hint, v.visible ?? v["visible-id"]].filter(Boolean).join(" ")
  const access = discoveryAccess(v)
  const controller = new AbortController()
  const { signal } = controller
  const stop = () => controller.abort()
  const temp = mkdtempSync(join(tmpdir(), "qa-explore-"))
  process.on("SIGHUP", stop)
  process.on("SIGINT", stop)
  process.on("SIGTERM", stop)
  try {
    const { apk, info, source, registered } = await selectedBuild(v.apk, p[0], temp, signal, !!access)
    const journey = journeySchema.parse({ ...expected, package: info.package })
    const output = join(temp, "evidence")
    mkdirSync(output, { mode: 0o700 })
    if (access) {
      const result = await discoverOnStaging({ apk, info, registered, name, journey, hint, limit: Number(limit), output, signal }, access)
      if ("reason" in result) {
        process.exitCode = result.status === "cancelled" ? 130 : 2
        if (result.staging.cleanup === "unconfirmed") {
          const next = " Before trying again, review the pending cleanup with qa android cleanup " + result.staging.run + " --plan."
          return { ...result, reason: result.reason + next }
        }
      }
      return result
    }
    const attempt = await discoverOffline({ apk, sha256: info.sha256, journey, output, signal }, Number(limit), goal, v.model)
    if (!attempt.journey) {
      process.exitCode = signal.aborted ? 130 : 2
      return { status: signal.aborted ? "cancelled" : "inconclusive",
        reason: attempt.error ?? "No route was confirmed.", saved: false }
    }
    const candidate = attempt.journey
    if (!name) return { status: "proposed", journey: candidate, sha256: info.sha256,
      note: "No test saved or verified yet. Use --save-as NEW_NAME to save and replay on a fresh phone." }

    // Only the new offline registration may be saved or replayed. A changing
    // APK, concurrent editor or later replacement must never change this run.
    signal.throwIfAborted()
    if (source) {
      const input = { source, name, title: candidate.title, steps: candidate.steps }
      const { expect } = reviewJourney(input)
      await saveJourney({ ...input, expect }, signal)
    } else await registerAndroid(name, apk, candidate)
    signal.throwIfAborted()
    const job = { input: { format: "qa.verify/v1", android: name } }
    const preview = await prepareJob(job)
    const s = preview.subjects[0]
    const identity = describe({ name, info, journey: candidate }).identity
    if (preview.subjects.length !== 1 || s?.kind !== "android" || !("plan" in s) ||
        s.plan.sha256 !== info.sha256 || s.plan.identity !== identity)
      throw new InputError("The saved journey changed before replay. Review it before running.")
    const { result } = await execute({ ...job, expect: preview.stamp }, { signal })
    process.exitCode = code(result.verdict)
    return { status: "replayed", name, journey: candidate, sha256: info.sha256,
      id: result.id, verdict: result.verdict, view: "#runs/report/" + result.id, report: "qa verify --result " + result.id + " --brief" }
  } finally {
    controller.abort()
    process.off("SIGHUP", stop)
    process.off("SIGINT", stop)
    process.off("SIGTERM", stop)
    rmSync(temp, { recursive: true, force: true })
  }
}
