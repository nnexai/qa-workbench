import { InputError } from "../model.ts"
import type { Files } from "../proof-zip.ts"
import { movement, outcomeChanged, type Movement } from "./phone-diff-notes.ts"
import { record, repeatsOf, reportAvailable } from "./records.ts"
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
  started: string
  verdict: Verdict
  recorded: Verdict
  verified: boolean
  build?: { package: string; version: string; sha256: string; size: number }
}
type Links = { later: ReturnType<typeof repeatsOf>; after: PhoneRun }
export type PhoneDiff = Links &
  (
    | { format: "qa.android.comparison/v1"; state: "unavailable"; reason: string; previous?: { id: string; verdict: Verdict; available: boolean } }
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

function phone(id: string) {
  const { result, progress } = record(id)
  if (progress.targets[0]?.kind !== "android") throw new InputError("Choose an Android report to compare.")
  if (!result)
    throw new InputError(progress.ended
      ? "This Android run was interrupted and has no result to compare."
      : "Wait for this Android run to finish before comparing it.")
  // Rechecks the receipt and every image. The stored record stays as it was.
  const { result: { verdict, items }, proofs } = reopen(result)
  const item = items[0]!
  const proof = proofs[0]
  const build = item.android
  const run: PhoneRun = {
    id: result.id, title: result.title, started: result.started, verdict, recorded: result.verdict,
    verified: !!item.proof,
    build: build && { package: build.package, version: build.version, sha256: build.sha256, size: build.size },
  }
  return { result, item, run, images: proof && "android" in proof ? proof.android : {} }
}
type Phone = ReturnType<typeof phone>

function observed(row: Target["rows"][number], verified: boolean): Observed {
  return {
    status: (verified ? row.status : row.recorded ?? row.status) as Status,
    reason: row.reason,
    screen: verified ? row.screen?.file : undefined,
  }
}

// The saved link names one report. Anything that no longer agrees with it
// ends the comparison. A similar run is never used in its place.
function mismatch(before: Phone, after: Phone) {
  const link = after.result.previous!.targets[0]!
  const a = before.item, b = after.item
  if (link.id !== a.id || link.verdict !== before.result.items[0]!.verdict || link.apk !== a.android?.sha256 || a.id !== b.id)
    return "The previous report does not match the one this run was linked to."
  if (!a.android) return "The previous run stopped before the phone started. There are no steps to compare."
  if (a.android.package !== b.android!.package) return "The two reports cover different Android packages."
  if (a.android.identity !== b.android!.identity || a.rows.length !== b.rows.length ||
      a.rows.some((row, i) => row.id !== b.rows[i]!.id || row.title !== b.rows[i]!.title))
    return "The journey changed between these reports, so their steps cannot be matched."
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

export function comparePhones(id: string): { diff: PhoneDiff; images?: { before: Files; after: Files } } {
  const after = phone(id)
  const common = { format: "qa.android.comparison/v1" as const, after: after.run, later: repeatsOf(after.run.id) }
  const link = after.result.previous
  const unavailable = (reason: string, available = false) => ({
    diff: {
      ...common, state: "unavailable" as const, reason,
      previous: link && { id: link.id, verdict: link.verdict, available },
    },
  })
  if (!link) return unavailable("This run was not started as a repeat, so it has no previous report.")
  if (!reportAvailable(link.id)) return unavailable("The previous report and its screenshots were removed.")
  if (!after.item.android)
    return unavailable("This run stopped before the phone started. There are no steps to compare.", true)
  let before: Phone
  try {
    before = phone(link.id)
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
        ...buildNotes(before.run, after.run, !!first),
      ],
    },
  }
}
