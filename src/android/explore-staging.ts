import { emulatorId } from "./emulator/profile.ts"
import { csv, objectInput } from "../cli-input.ts"
import { InputError } from "../model.ts"
import { hash } from "../work/projects.ts"
import { runJourney, type ApkInfo } from "./driver.ts"
import { permittedLabels, stagedExplorer } from "./explore-agent.ts"
import { checkBuild, configured, definition, revision, saveInspectedJourney, type Definition } from "./registry.ts"
import { journeySchema, type Journey } from "./spec.ts"
import { bindStaging, checkStaging } from "./staging.ts"
import { stagedJourney } from "./staging-run.ts"
import { completeTraffic, stageProblem } from "./staging-spec.ts"

type Flags = Partial<Record<"apk" | "staging" | "environment" | "may-tap" | "model" | "expect", string> &
  Record<"plan" | "allow-commit", boolean>>

export function discoveryAccess(v: Flags) {
  if (v.staging === undefined && v.environment === undefined && v["may-tap"] === undefined &&
      !v.plan && v.expect === undefined && !v["allow-commit"]) return
  if (v.model !== undefined) throw new InputError("Staging discovery uses local selection only. Remove --model.")
  if (!v["may-tap"]) throw new InputError("For staging discovery, list exact allowed button labels with --may-tap TEXT,TEXT.")
  const mayTap = permittedLabels.parse(csv(v["may-tap"]))
  if (v.apk === undefined ? v.staging !== undefined || v.environment !== undefined : !v.staging || !v.environment)
    throw new InputError("Choose a registered staging app or use --apk with both --environment and --staging.")
  if (v.plan ? v.expect !== undefined || v["allow-commit"] : !v.expect)
    throw new InputError("Preview the discovery with --plan, then start with --expect STAMP and any required --allow-commit.")
  const pin = v.staging ? bindStaging({ environment: v.environment!, staging: objectInput(v.staging) }) : undefined
  return { pin, mayTap, expect: v.expect, plan: !!v.plan, allowCommit: !!v["allow-commit"] }
}

type Request = {
  apk: string; info: ApkInfo; registered?: Definition; name?: string; journey: Journey
  hint?: string; limit: number; output: string; signal: AbortSignal
}

// Separate discovery from replay. Even a route that reaches the goal and
// passes its backend check needs a second, independently reviewed run.
export async function discoverOnStaging(
  { apk, info, registered, name, journey, hint, limit, output, signal }: Request,
  { pin, mayTap, expect, plan, allowCommit }: NonNullable<ReturnType<typeof discoveryAccess>>,
) {
  const staging = checkStaging(pin ?? registered!.staging!)
  if (registered) checkBuild(registered)
  const review = {
    format: "qa.android.discovery/v1", emulator: emulatorId(), package: info.package, version: info.version, sha256: info.sha256,
    ...(registered && { source: registered.name, revision: revision(registered) }),
    title: journey.title, goal: journey.steps[0]!, hint, mayTap, limit, saveAs: name, staging,
  }
  const stamp = hash(JSON.stringify(review))
  if (plan) return { ...review, stamp,
    note: "Local discovery can tap each listed label once, in any order. It starts at launch and saves no screenshots. " +
      (staging.requiresCommit ? "This can change staging data. To approve discovery only, use --expect STAMP --allow-commit." :
        "Use --expect STAMP to approve discovery only.") }
  if (expect !== stamp) throw new InputError("The Android discovery plan changed. Review it again with --plan.")
  if (staging.requiresCommit !== allowCommit)
    throw new InputError(staging.requiresCommit ? "Approve these staging changes with --expect STAMP --allow-commit." :
      "This plan needs no change approval. Remove --allow-commit.")
  const goal = review.goal
  if (goal.action !== "visible") throw new InputError("Choose a native visible goal for staging discovery.")
  const agent = stagedExplorer(limit, [hint, goal.label ?? goal.id].filter(Boolean).join(" "), mayTap, staging)
  const attempt = await stagedJourney(staging, allowCommit, (gateway) =>
    runJourney({ apk, sha256: info.sha256, journey, output, signal, gateway, explore: agent }),
    () => {}, signal, () => !!agent.path)
  const proof = attempt.staging
  const path = agent.path
  const result = { stamp, sha256: info.sha256, staging: proof }
  // Keep the cause of the original stop even if release also needs attention.
  const reason = signal.aborted ? "Discovery was cancelled."
    : stageProblem(proof) ?? attempt.error ?? (!path ? "The goal was not confirmed."
      : !completeTraffic(proof) ? "The app did not complete the required staging requests."
      : staging.policy.verify && proof.verification !== "matched" ? "The expected backend result was not confirmed."
      : proof.cleanup === "unconfirmed" ? "The app reached the goal. Cleanup was still unconfirmed when the search ended."
      : undefined)
  if (reason || !path) {
    return { ...result, status: signal.aborted ? "cancelled" : "inconclusive", reason: reason ?? "No route was confirmed.", saved: false }
  }
  // Match Staged.read's 30-second screen budget. A valid but slow staging
  // transition must not immediately fail replay's usual 12-second wait.
  const steps = [...path, goal].map((step) => ({ ...step, timeoutMs: 30_000 }))
  const candidate = journeySchema.parse({ ...journey, steps })
  if (!name) return { ...result, status: "proposed", journey: candidate, saved: false,
    note: "No test saved or verified. Review the proposed steps before registering a journey." }
  const next = definition.parse({ name, info, journey: candidate, staging })
  await saveInspectedJourney(apk, next, signal, () => {
    if (registered && revision(configured(registered.name)) !== review.revision)
      throw new InputError("The source Android journey changed during discovery. Nothing was saved.")
  })
  return { ...result, status: "saved", saved: true, name, journey: candidate, view: "#runs/android/" + name,
    note: "Route saved. Review a fresh run to verify it. Discovery approval does not carry over.",
    replay: "qa verify --android " + name + " --plan" }
}
