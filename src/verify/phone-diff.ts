import { readDevice } from "../android/emulator/device.ts"
import { InputError } from "../model.ts"
import type { Files } from "../proof-zip.ts"
import { movement, outcomeChanged, suiteNote, type Movement } from "./phone-diff-notes.ts"
import { record, repeatsOf, reportAvailable } from "./records.ts"
import { releaseConfirmed } from "./release-window-types.ts"
import { reopen } from "./reopen.ts"
import type { Target, Verification } from "./result.ts"

type Verdict = Verification["verdict"]
type Status = "pass" | "fail" | "inconclusive" | "cancelled"
type Observed = { status: Status; reason?: string; screen?: string }
export type PhoneStep = { id: string; title: string; movement: Movement; before: Observed; after: Observed }
export type ScreenChange = {
  id: string
  // Counts exclude the status bar unless they are in "status".
  app: number
  status: number
  percent: number
  area?: { left: number; top: number; right: number; bottom: number }
  issue?: string
}
export type PhoneRun = {
  id: string
  title: string
  // The registered name and the title of the compared journey.
  name: string
  journey: string
  started: string
  // The Android journey only. A suite keeps its own verdict below.
  verdict: Verdict
  recorded: Verdict
  verified: boolean
  suite?: {
    targets: number
    recorded: Verdict
    // Set once the evidence of every other target was checked again.
    verdict?: Verdict
    // Other targets that did not pass.
    open: { kind: Target["kind"]; id: string; verdict: Verdict }[]
  }
  build?: { package: string; version: string; sha256: string; size: number }
}
// One sentence about the rest of a suite, so a journey that passes cannot
// be read as a suite that passes.
type Links = {
  later: ReturnType<typeof repeatsOf>
  after: PhoneRun
  scope?: string
  // Set when the later report has several journeys. Each has its own comparison.
  journeys?: string[]
}
export type PhoneDiff = Links &
  (
    | { format: "qa.android.comparison/v1"; state: "unavailable"; reason: string; previous?: { id: string; verdict: Verdict; suite?: Verdict; available: boolean } }
    | {
        format: "qa.android.comparison/v1"
        state: "compared" | "unverified"
        before: PhoneRun
        earlier?: string
        build: "same" | "changed"
        first?: string
        steps: PhoneStep[]
        notes: string[]
      }
  )

// Recheck the receipt and every image of the journey without reading the
// evidence of the other targets. The stored record stays as it was.
export function reopenPhone(original: Verification, name?: string) {
  const index = journeyIndex(original.items, name)
  const { result, proofs: [proof] } = reopen(original, index)
  return { index, item: result.items[index]!, images: proof && "android" in proof ? proof.android : {} }
}

/** Find one journey. Without a name, a report with several is never guessed. */
export function journeyIndex(targets: { kind: string; id: string }[], name?: string) {
  const names = journeyNames(targets)
  if (!names.length) throw new InputError("This report has no Android journey. Choose an Android report to compare.")
  if (name === undefined && names.length > 1)
    throw new InputError("This suite has several Android journeys. Name one of them · " + names.join(", "))
  if (name !== undefined && !names.includes(name))
    throw new InputError("This report has no Android journey with that name. Choose from " + names.join(", ") + ".")
  return targets.findIndex((t) => t.kind === "android" && t.id === (name ?? names[0]))
}
const journeyNames = (targets: { kind: string; id: string }[]) =>
  targets.flatMap((t) => (t.kind === "android" ? [t.id] : []))

function phone(id: string, name?: string, whole = false) {
  const { result, progress } = record(id)
  const names = journeyNames(progress.targets)
  journeyIndex(progress.targets, name)
  const inSuite = progress.targets.length > 1
  if (!result)
    throw new InputError(progress.ended
      ? "This " + (inSuite ? "suite" : "Android run") + " was interrupted and has no result to compare."
      : "Wait for this " + (inSuite ? "suite" : "Android run") + " to finish before comparing it.")
  const { index, item, images } = reopenPhone(result, name)
  const current = inSuite && whole ? reopen(result).result : undefined
  const build = item.android
  const run: PhoneRun = {
    id: result.id, title: result.title, name: item.id, journey: item.title, started: result.started,
    verdict: item.verdict, recorded: result.items[index]!.verdict, verified: !!item.proof,
    suite: inSuite ? {
      targets: result.items.length, recorded: result.verdict, verdict: current?.verdict,
      open: (current ?? result).items.filter((t, i) => i !== index && t.verdict !== "pass")
        .map(({ kind, id, verdict }) => ({ kind, id, verdict })),
    } : undefined,
    build: build && { package: build.package, version: build.version, sha256: build.sha256, size: build.size },
  }
  return { result, index, item, run, images, journeys: names.length > 1 ? names : undefined }
}
type Phone = ReturnType<typeof phone>

// Other targets in a suite still run when the phone cannot start.
function notStarted({ run, item, journeys }: Phone, side?: "previous") {
  const reason = run.suite
    ? (journeys ? item.id : "Android") + " did not start in " + (side ? "the previous" : "this") + " suite. " + (item.issues[0] ?? "")
    : (side ? "The previous" : "This") + " run stopped before the phone started."
  return reason.trim() + " There are no steps to compare."
}

function observed(row: Target["rows"][number], verified: boolean): Observed {
  return {
    status: (verified ? row.status : row.recorded ?? row.status) as Status,
    reason: row.reason,
    screen: verified ? row.screen?.file : undefined,
  }
}

// The saved link names one report and every target in it. Anything that no
// longer agrees ends the comparison. A similar run is never used in its place,
// and a journey checked alone cannot stand in for one in a suite.
function mismatch(before: Phone, after: Phone) {
  const { verdict, targets } = after.result.previous!
  const { result } = before
  const a = before.item, b = after.item
  if (a.id !== b.id || verdict !== result.verdict || targets.length !== result.items.length ||
      targets.some((t, i) => {
        const item = result.items[i]!
        return t.kind !== item.kind || t.id !== item.id || t.verdict !== item.verdict || t.apk !== item.android?.sha256
      }))
    return "The previous report does not match the one this run was linked to."
  if (!a.android) return notStarted(before, "previous")
  if (a.android.package !== b.android!.package) return "The two reports cover different Android packages."
  if (a.android.identity !== b.android!.identity || a.rows.length !== b.rows.length ||
      a.rows.some((row, i) => row.id !== b.rows[i]!.id || row.title !== b.rows[i]!.title))
    return "The journey changed between these reports, so their steps cannot be matched."
  // Another processor and system image can change an outcome on their own.
  const was = readDevice(a.android.device), now = readDevice(b.android!.device)
  if (was.emulator !== now.emulator)
    return "The two runs used different emulators · " + was.platform + " before and " + now.platform +
      " now. A changed outcome or screen could come from the platform, so they are not compared."
}

function buildNotes(before: PhoneRun, after: PhoneRun, changed: boolean) {
  const a = before.build!, b = after.build!
  if (a.sha256 === b.sha256)
    return [changed
      ? "Both runs used the same APK. A changed outcome points to timing, data or the phone and cannot come from a new build."
      : "Both runs used the same APK. This checks repeatability and says nothing about a new build."]
  return [a.version === b.version
    ? "Both APKs report version " + a.version + " but their contents differ. Confirm that you imported the build you meant to test."
    : "The version changed from " + a.version + " to " + b.version + ". Screens may differ by design."]
}

// "whole" also rechecks the other targets of the later suite, which can only
// weaken its verdict. Images need the journey alone.
export function comparePhones(id: string, name?: string, whole = true): { diff: PhoneDiff; images?: { before: Files; after: Files } } {
  const after = phone(id, name, whole)
  const common = {
    format: "qa.android.comparison/v1" as const, after: after.run, later: repeatsOf(after.run.id, after.index),
    scope: suiteNote(after.run, after.journeys), journeys: after.journeys,
  }
  const link = after.result.previous
  const unavailable = (reason: string, available = false) => ({
    diff: {
      ...common, state: "unavailable" as const, reason,
      previous: link && {
        id: link.id, verdict: link.targets[after.index]!.verdict, suite: link.targets.length > 1 ? link.verdict : undefined, available,
      },
    },
  })
  if (!link) return unavailable("This run was not started as a repeat, so it has no previous report.")
  if (!reportAvailable(link.id)) return unavailable("The previous report and its screenshots were removed.")
  if (!after.item.android)
    return unavailable(notStarted(after), true)
  let before: Phone
  try {
    before = phone(link.id, after.item.id)
  } catch {
    return unavailable("The previous report could not be read. Its record may have changed.")
  }
  const reason = mismatch(before, after)
  if (reason) return unavailable(reason, true)

  const verified = before.run.verified && after.run.verified
  const stop = after.item.rows.findIndex((r) => r.status !== "pass")
  const steps = after.item.rows.map((row, i): PhoneStep => {
    const a = observed(before.item.rows[i]!, before.run.verified)
    const b = observed(row, after.run.verified)
    return {
      id: row.id, title: row.title, before: a, after: b,
      movement: verified ? movement(a.status, b.status, stop !== -1 && i > stop) : "unverified",
    }
  })
  const first = steps.find(outcomeChanged)?.id
  const prior = before.result.previous
  const moved = [!releaseConfirmed(before.result, before.item) && "previous", !releaseConfirmed(after.result, after.item) && "later"]
    .filter(Boolean).join(" and ")
  const lost = [!before.run.verified && "previous", !after.run.verified && "later"].filter(Boolean).join(" and ")
  return {
    images: { before: before.images, after: after.images },
    diff: {
      ...common,
      state: verified ? "compared" : "unverified",
      before: before.run,
      earlier: prior && reportAvailable(prior.id) ? before.run.id : undefined,
      build: before.run.build!.sha256 === after.run.build!.sha256 ? "same" : "changed",
      first, steps,
      notes: [
        ...(verified ? [] : ["The evidence for the " + lost + " run is missing or changed. Restore it or repeat the journey."]),
        ...(moved ? ["The release of the site that the app read was not confirmed for the " + moved + " run. A step that passed there does not verify the intended release."] : []),
        ...buildNotes(before.run, after.run, !!first),
      ],
    },
  }
}
