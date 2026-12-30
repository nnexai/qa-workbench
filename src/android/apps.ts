import { deviceName, emulatorOf, readDevice } from "./emulator/device.ts"
import type { EmulatorId } from "./emulator/profile.ts"
import { record, phoneRecords, type PhoneRecord } from "../verify/records.ts"
import type { Verification } from "../verify/result.ts"
import { androidList, type AndroidPlan } from "./registry.ts"

export const reportLimit = 500

export type Outcome = {
  report: string
  started: string
  verdict: Verification["verdict"]
  passed: number
  steps: number
  version: string
  sha256: string
  emulator: EmulatorId
  // A suite has its own verdict. A journey that passed says nothing about it.
  suite?: { targets: number; verdict: Verification["verdict"] }
}
export type JourneyStatus = Omit<AndroidPlan, "steps" | "size" | "version" | "package"> & {
  steps: number
  // The newest result for exactly this APK and these steps.
  result?: Outcome
  // Its record was altered or cannot be read. Never replaced by an older pass.
  unreadable?: string
  // Set without a result. The build or the steps were different.
  earlier?: Outcome & { build: boolean; journey: boolean; otherHost?: EmulatorId }
  // A newer report that has no usable result for this journey.
  attempt?: { report: string; started: string; state: "running" | "interrupted" | "unusable" }
}
export type AppBuild = { version: string; sha256: string; size: number; journeys: JourneyStatus[] }
export type AndroidApp = { package: string; builds: AppBuild[] }
type Match = { listing: PhoneRecord; place: number; tested?: PhoneRecord["tested"][number] }

// Reads the stored results only. Receipts and screenshots are checked when a
// report is opened, so this stays cheap enough to refresh.
export function androidApps(limit = reportLimit) {
  const { journeys, unavailable } = androidList()
  const listings = journeys.length ? phoneRecords(limit + 1) : []
  const searched = listings.slice(0, limit)
  const opened = new Map<string, Verification | undefined>()
  function open(id: string) {
    if (!opened.has(id)) {
      let result: Verification | undefined
      try {
        result = record(id).result
      } catch {
        // The record no longer matches its digest or its request.
      }
      opened.set(id, result)
    }
    return opened.get(id)
  }
  function outcome({ listing, place, tested }: Match): Outcome | undefined {
    const result = open(listing.id)
    const item = result?.items[place]
    if (!result || !item?.android || item.android.sha256 !== tested?.sha256 || item.android.identity !== tested.identity ||
      item.android.device !== tested.device) return
    return {
      report: result.id,
      started: result.started,
      verdict: item.verdict,
      passed: item.rows.filter((r) => r.status === "pass").length,
      steps: item.android.steps,
      version: item.android.version,
      emulator: readDevice(item.android.device).emulator,
      sha256: item.android.sha256,
      ...(result.items.length > 1 && { suite: { targets: result.items.length, verdict: result.verdict } }),
    }
  }
  function status(app: AndroidPlan): JourneyStatus {
    const { name, title, sha256, identity, guest, staging } = app
    const found = searched.flatMap((listing): Match[] => {
      const place = listing.targets.findIndex((t) => t.kind === "android" && t.id === name)
      return place < 0 ? [] : [{ listing, place, tested: listing.tested[place] }]
    })
    const device = deviceName(emulatorOf(app), staging ? "staging" : guest ? "guest JSON" : "offline")
    const same = found.find(({ tested: t }) => t?.sha256 === sha256 && t.identity === identity && t.device === device)
    // A name can be removed and used again for another app.
    const other = same ? undefined : found.find(({ tested: t }) => t?.sha256 && t.package === app.package)
    const result = same && outcome(same)
    const before = other && outcome(other)
    const previous = before?.emulator
    const newest = found[0]
    return {
      name, title, sha256, identity, emulator: app.emulator, guest, ...(staging && { staging }), steps: app.steps.length, result,
      unreadable: same && !result ? same.listing.id : undefined,
      earlier: before && {
        ...before, build: before.sha256 !== sha256, journey: other.tested!.identity !== identity,
        ...(previous && previous !== emulatorOf(app) && { otherHost: previous }),
      },
      attempt: newest && !newest.tested?.sha256 ? {
        report: newest.listing.id,
        started: newest.listing.started,
        state: newest.listing.phase === "finished" ? "unusable" : newest.listing.phase === "interrupted" ? "interrupted" : "running",
      } : undefined,
    }
  }
  const apps = new Map<string, AndroidApp>()
  for (const app of journeys) {
    const group = apps.get(app.package) ?? { package: app.package, builds: [] }
    apps.set(app.package, group)
    let build = group.builds.find((b) => b.sha256 === app.sha256)
    if (!build) group.builds.push((build = { version: app.version, sha256: app.sha256, size: app.size, journeys: [] }))
    build.journeys.push(status(app))
  }
  // The registry does not know which build is newer. Higher versions go first.
  const order = new Intl.Collator("en", { numeric: true })
  for (const { builds } of apps.values())
    builds.sort((a, b) => order.compare(b.version, a.version) || order.compare(a.sha256, b.sha256))
  return {
    apps: [...apps.values()].sort((a, b) => order.compare(a.package, b.package)),
    unavailable,
    // Older reports exist that were not read. "No result" is then a limit.
    ...(listings.length > limit && { searched: limit }),
  }
}
export type AndroidApps = ReturnType<typeof androidApps>
