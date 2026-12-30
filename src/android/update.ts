import { randomUUID } from "node:crypto"
import { mkdirSync, readdirSync, rmSync, statfsSync } from "node:fs"
import { join } from "node:path"
import { dataDir } from "../local.ts"
import { explain, InputError } from "../model.ts"
import { identity, live } from "../process-owner.ts"
import { hash } from "../work/projects.ts"
import { endpoint } from "./backend.ts"
import { inspectApk, snapshotApk, type ApkInfo } from "./driver.ts"
import { configured, describe, editRegistry, registrations, revision, switchBuild } from "./registry.ts"
import { checkStaging } from "./staging.ts"

const staging = join(dataDir, "android", "updates")
const maxJourneys = 50
type Inspect = (apk: string, signal?: AbortSignal) => Promise<ApkInfo>

// Find what one update changes. The stamp covers the exact APK bytes, each
// complete registration to change, and everything else shown for this app.
function survey(name: string, sha256: string) {
  const { info } = configured(name)
  const { apps, unavailable } = registrations()
  const related = apps.filter((app) => app.info.package === info.package)
  if (info.sha256 === sha256) {
    const others = related.filter((app) => app.info.sha256 !== sha256).map((app) => app.name)
    throw new InputError(
      "“" + name + "” already uses this APK." +
        (others.length ? " To update another build of this app, choose from " + others.join(", ") + "." : ""),
    )
  }
  const targets = related.filter((app) => app.info.sha256 === info.sha256)
  if (targets.length > maxJourneys)
    throw new InputError("Update at most " + maxJourneys + " journeys at once. Use qa android add --replace for some first.")
  const excluded = apps
    .filter((app) => !targets.includes(app))
    .map((app) => ({
      name: app.name, package: app.info.package, version: app.info.version, sha256: app.info.sha256,
      reason: app.info.package !== info.package ? "Different app"
        : app.info.sha256 === sha256 ? "Already on the new build" : "Different build",
    }))
  const blocked = targets.flatMap((app) => {
    try {
      if (app.guest) endpoint(app.guest)
      if (app.staging) checkStaging(app.staging)
      return []
    } catch (e) {
      return [{ name: app.name, reason: explain(e) }]
    }
  })
  const stamp = hash(JSON.stringify([
    "qa.android.update/v1", info.package, info.sha256, sha256,
    targets.map((app) => [app.name, revision(app)]),
    excluded.filter((app) => app.package === info.package).map((app) => [app.name, app.sha256]),
    unavailable,
  ]))
  return { from: info, targets, excluded, unavailable, blocked, stamp }
}
type Survey = ReturnType<typeof survey>

function approved(found: Survey, expect: string) {
  if (found.stamp !== expect)
    throw new InputError("The APK or the Android journeys changed since the preview. No journey was changed. Preview the update again.")
  if (found.blocked.length)
    throw new InputError("No journey was changed. " + found.blocked.map((b) => b.name + ": " + b.reason).join(" "))
  return found
}

function summary({ from, targets, excluded, unavailable }: Survey, to: ApkInfo) {
  const build = ({ version, sha256, size }: ApkInfo) => ({ version, sha256, size })
  return {
    package: from.package,
    from: build(from),
    to: build(to),
    ...(from.version === to.version && {
      note: "Both builds report the same version. Compare their SHA-256 with the intended release.",
    }),
    journeys: targets.map((app) => {
      const { name, title, identity, guest, steps, staging } = describe(app)
      return { name, title, steps: steps.length, identity, ...(guest && { guest }), ...(staging && { staging }) }
    }),
    excluded,
    unavailable,
  }
}

async function inspected(file: string, copy: { sha256: string; size: number }, from: ApkInfo, inspect: Inspect, signal?: AbortSignal) {
  const info = await inspect(file, signal)
  if (info.sha256 !== copy.sha256 || info.size !== copy.size)
    throw new InputError("The private APK copy changed while being inspected. Try again.")
  if (info.package !== from.package)
    throw new InputError("This APK is " + info.package + ". Choose a build of " + from.package + ".")
  return info
}

// A stopped process can leave a large private copy here. Its folder records the
// owner, so another update clears it without touching one still in progress.
async function withStage<T>(fn: (dir: string) => Promise<T>) {
  mkdirSync(staging, { recursive: true, mode: 0o700 })
  for (const entry of readdirSync(staging)) {
    const owner = entry.split("_").slice(0, -1).join("/")
    if (!live(owner)) rmSync(join(staging, entry), { recursive: true, force: true })
  }
  const dir = join(staging, identity(process.pid).replaceAll("/", "_") + "_" + randomUUID())
  mkdirSync(dir, { mode: 0o700 })
  try {
    return await fn(dir)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

export async function planUpdate(name: string, apk: string, inspect: Inspect = inspectApk, signal?: AbortSignal) {
  configured(name)
  return withStage(async (dir) => {
    const file = join(dir, "new.apk")
    const copy = await snapshotApk(apk, file, signal)
    const info = await inspected(file, copy, survey(name, copy.sha256).from, inspect, signal)
    // The inspection takes seconds. Describe the registrations as they are now.
    const found = survey(name, copy.sha256)
    return {
      ...summary(found, info),
      ...(found.blocked.length ? { blocked: found.blocked } : { stamp: found.stamp }),
    }
  })
}

export type UpdatePlan = Awaited<ReturnType<typeof planUpdate>>

// A signal stops the update at any point before the switch, never after it.
export async function updateAndroid(
  name: string, apk: string, expect: string, inspect: Inspect = inspectApk, signal?: AbortSignal,
) {
  if (!/^[0-9a-f]{64}$/.test(expect)) throw new InputError("Use the complete stamp from --plan.")
  configured(name)
  return withStage(async (dir) => {
    const file = join(dir, "new.apk")
    const copy = await snapshotApk(apk, file, signal)
    const { from, targets } = approved(survey(name, copy.sha256), expect)
    const info = await inspected(file, copy, from, inspect, signal)
    // Each journey owns its APK, so removing one can never break another.
    const disk = statfsSync(dir)
    const needed = copy.size * (targets.length - 1)
    if (disk.bavail * disk.bsize < needed)
      throw new InputError("Free " + Math.ceil(needed / 1024 ** 2) + " MiB for the private APK copies. No journey was changed.")
    const copies = new Map<string, string>()
    for (const [index, app] of targets.entries()) {
      const dest = index ? join(dir, app.name + ".copy") : file
      if (index && (await snapshotApk(file, dest, signal)).sha256 !== copy.sha256)
        throw new InputError("The private APK copy changed. No journey was changed. Try again.")
      copies.set(app.name, dest)
    }
    return editRegistry(() => {
      signal?.throwIfAborted()
      const found = approved(survey(name, copy.sha256), expect)
      const settled = switchBuild(info, found.targets.map((app) => ({ app, copy: copies.get(app.name)! })))
      return {
        updated: true,
        ...summary(found, info),
        ...(!settled && {
          cleanup: "Every journey uses the new build. The next Android registration change will finish removing the old files.",
        }),
      }
    })
  })
}
export type UpdateResult = Awaited<ReturnType<typeof updateAndroid>>
