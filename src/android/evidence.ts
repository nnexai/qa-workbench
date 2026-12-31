import { directPath } from "./emulator/files.ts"
import { lstatSync, mkdirSync, readFileSync } from "node:fs"
import { join } from "node:path"
import { isDeepStrictEqual as equal } from "node:util"
import { z } from "zod"
import { write } from "../local.ts"
import { InputError } from "../model.ts"
import { parseJson } from "../request-json.ts"
import type { Files } from "../proof-zip.ts"
import { workDir } from "../work/artifacts.ts"
import { hash } from "../work/projects.ts"
import { overall, type Target } from "../verify/result.ts"
import { runJourney, type JourneyResult } from "./driver.ts"
import { preparedPhone, type AndroidPlan } from "./registry.ts"
import { guestReader } from "./backend.ts"
import { deviceName, emulatorOf } from "./emulator/device.ts"
import { stagedJourney } from "./staging-run.ts"
import { completeTraffic, stageProblem } from "./staging-spec.ts"

// The first target keeps the folder that every earlier report used. A later
// journey gets its own folder inside it, so equal step numbers never collide.
export function phoneDir(id: string, folder = "proof/01/") {
  const place = z.string().regex(/^proof\/[0-9]{2}\/$/).parse(folder).slice(6, 8)
  return join(workDir, "android", z.uuidv4().parse(id), place === "01" ? "" : place)
}
type Row = Target["rows"][number] & { status: JourneyResult["observations"][number]["status"] | "cancelled" }
type Screen = NonNullable<Row["screen"]>
const invalid = () => new InputError("The original Android observations or screenshots are missing or changed.")

export async function measurePhone(
  id: string, plan: AndroidPlan, folder: string, progress: (message: string) => void, signal?: AbortSignal,
  allowCommit = false,
) {
  const app = preparedPhone(plan)
  const output = phoneDir(id, folder)
  mkdirSync(output, { recursive: true, mode: 0o700 })
  if (plan.staging) return stagedJourney(plan.staging, allowCommit,
    (gateway) => runJourney({ ...app, output, progress, signal, gateway }), progress, signal)
  return runJourney({ ...app, output, progress, signal, readGuestJson: plan.guest && guestReader(plan.guest) })
}

// The result in the verification ledger binds the build, the ordered steps,
// their observations and each individual image. A report remains usable even
// after an APK is replaced or its registration is removed.
export function phoneReceipt(id: string, item: Target) {
  return {
    format: "qa.android.receipt/v1", verification: id, name: item.id, title: item.title,
    android: item.android, verdict: item.verdict, rows: item.rows, issues: item.issues,
  }
}

function evidence(id: string, folder: string, file: string, maximum: number) {
  const path = join(phoneDir(id, folder), file)
  const stat = lstatSync(path)
  if (!directPath(path) || !stat.isFile() || stat.nlink !== 1 || !stat.size || stat.size > maximum)
    throw invalid()
  return readFileSync(path)
}

export function intactScreen(screen: Screen, data: Buffer) {
  return data.length === screen.size && data.length >= 24 && data.length <= 3 * 1024 * 1024 &&
    data.subarray(0, 8).toString("hex") === "89504e470d0a1a0a" &&
    data.readUInt32BE(16) === 540 && data.readUInt32BE(20) === 1140 && hash(data) === screen.sha256
}

export function readScreen(id: string, folder: string, screen: Screen) {
  try {
    if (!/^(?:0[1-9]|1\d|2[0-4])\.png$/.test(screen.file)) throw invalid()
    const bytes = evidence(id, folder, screen.file, screen.size)
    if (!intactScreen(screen, bytes)) throw invalid()
    return bytes
  } catch {
    throw invalid()
  }
}

export function phoneScreens(id: string, item: Target) {
  const { folder } = item.proof!
  const receipt = parseJson(evidence(id, folder, "receipt.json", 128 * 1024).toString("utf8"))
  if (!equal(receipt, JSON.parse(JSON.stringify(phoneReceipt(id, item))))) throw invalid()
  const images: Files = {}
  for (const row of item.rows) if (row.screen) images[row.screen.file] = readScreen(id, folder, row.screen)
  return images
}

export function phoneResult(
  id: string, plan: AndroidPlan, result: JourneyResult, folder: string, cancelled = false,
  // Last change to the verdict before the receipt is written.
  link?: (target: Target) => void,
) {
  const { observations, error } = result
  const issues: string[] = []
  if (error) issues.push(error)
  const guest = plan.guest && { ...plan.guest, ...(result.guest ?? { requests: 0, delivered: 0, bytes: 0 }) }
  if (guest && (!guest.delivered || guest.requests !== guest.delivered || !guest.bytes) && !error)
    issues.push("The app did not complete its approved JSON reads.")
  if (!guest && result.guest) throw invalid()
  const { staging } = result
  if (!!staging !== !!plan.staging) throw invalid()
  if (staging && plan.staging) {
    for (const k of Object.keys(plan.staging) as (keyof typeof plan.staging)[])
      if (!equal(plan.staging[k], staging[k])) throw invalid()
    if (staging.blocked) issues.push("The phone made a request outside the reviewed staging policy.")
    if (staging.errors) issues.push("An approved staging request did not complete successfully.")
    if (!completeTraffic(staging) && !staging.errors && !staging.blocked)
      issues.push("The app did not complete every required staging request.")
    const problem = stageProblem(staging)
    if (problem) issues.push(problem)
    if (staging.verification === "mismatch")
      issues.push("The backend returned a different result from the expected staging state.")
    if (staging.verification === "unavailable") issues.push("The staging result could not be checked on the backend.")
    if (staging.cleanup === "unconfirmed") issues.push("Cleanup is unconfirmed. Run qa android cleanup " + staging.run + " --plan.")
  }
  if (observations.length > plan.steps.length) throw invalid()
  let finished = false
  const rows = plan.steps.map((step, index): Row => {
    const n = String(index + 1).padStart(2, "0")
    const row = { id: "step-" + n, title: step.title }
    const observed = observations[index]
    if (!observed)
      return {
        ...row,
        status: cancelled ? "cancelled" : "inconclusive",
        reason: cancelled ? "Stopped before completing this step." :
          finished ? "Not run after an earlier step stopped the journey." : "The phone returned no observation.",
      }
    if (finished || observed.index !== index || observed.title !== step.title) throw invalid()
    if (observed.status !== "pass") finished = true
    let screen: Screen | undefined
    if (observed.image) {
      if (observed.image !== n + ".png") throw invalid()
      const bytes = evidence(id, folder, observed.image, 3 * 1024 * 1024)
      screen = { file: observed.image, sha256: hash(bytes), size: bytes.length }
    } else if (observed.status !== "inconclusive" && (!staging || staging.policy.screenshots)) throw invalid()
    // A denied or undelivered request can itself explain a missing
    // confirmation. Preserve the observation but don't blame the build.
    if (observed.status === "fail" && staging && (staging.blocked || staging.errors))
      return { ...row, status: "inconclusive",
        reason: observed.reason + " A staging request was blocked or failed during this journey.", screen }
    return { ...row, status: observed.status, reason: observed.reason, screen }
  })
  const verdict = cancelled ? "cancelled" : overall([
    ...rows.map((step) => step.status),
    ...(staging?.verification === "mismatch" ? ["fail" as const] : []),
    ...(issues.length || rows.length !== observations.length ? ["inconclusive" as const] : []),
  ])
  const target: Target = {
    kind: "android", id: plan.name, title: plan.title, verdict, rows, issues,
    view: "#runs/android/" + plan.name,
    android: {
      package: plan.package, version: plan.version, sha256: plan.sha256, identity: plan.identity,
      size: plan.size,
      device: deviceName(emulatorOf(plan), staging ? "staging" : guest ? "guest JSON" : "offline"),
      steps: plan.steps.length, ...(guest && { guest }), ...(staging && { staging }),
      ...(result.bootRetry && { bootRetry: true }),
    },
    proof: { folder, verified: rows.filter((r) => r.screen).length },
    next: staging?.cleanup === "unconfirmed" ? "Recover the pending cleanup before repeating this journey." :
      staging?.verification === "mismatch" ? "Compare the expected backend state with the app result." :
      staging && (staging.blocked || staging.errors)
      ? "Review the staging routes and backend availability before repeating the journey." :
      staging && !staging.policy.screenshots && verdict === "fail"
      ? "Compare the first failing step with the expected app behavior, then repeat against the next APK." :
      verdict === "pass" ? undefined : verdict === "fail"
      ? "Compare the first failing step with its screen, then repeat against the next APK."
      : "Check the emulator setup and repeat the unfinished journey.",
  }
  link?.(target)
  write(join(phoneDir(id, folder), "receipt.json"), phoneReceipt(id, target))
  return { target, proof: { folder, android: phoneScreens(id, target) } }
}
