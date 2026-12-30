import { emulatorId } from "./emulator/profile.ts"
import { emulatorOf } from "./emulator/device.ts"
import { randomUUID } from "node:crypto"
import { existsSync, lstatSync, mkdirSync, readdirSync, renameSync, rmSync } from "node:fs"
import { join } from "node:path"
import { z } from "zod"
import { configDir, dataDir, read, withLocalEdit, write } from "../local.ts"
import { InputError, key } from "../model.ts"
import { hash } from "../work/projects.ts"
import { doctor, inspectApk, snapshotApk } from "./driver.ts"
import { bindGuest, endpoint, guestBinding, type GuestSelection, type GuestBinding } from "./backend.ts"
import { bindStaging, checkStaging, type StagingSelection } from "./staging.ts"
import { routeAt } from "./staging-http.ts"
import { stagingBinding, type StagingBinding } from "./staging-spec.ts"
import type { OpeningCheck } from "./opening.ts"
import { isWebStep, journeySchema, packageSchema, stepTitle, type Journey } from "./spec.ts"

const registry = join(configDir, "android")
const builds = join(dataDir, "android", "builds")
const digest = z.string().regex(/^[0-9a-f]{64}$/)

// A WebView step can only name a page that the staging review already lists.
export function webProblem({ steps }: Journey, staging?: StagingBinding) {
  for (const [i, step] of steps.entries()) {
    if (!isWebStep(step)) continue
    if (!staging) return "Step " + (i + 1) + " · A WebView step needs an Android staging policy."
    if (["GET", "POST"].every((method) => routeAt(staging, step.origin ?? 0, method, step.path) < 0))
      return "Step " + (i + 1) + " · List this WebView origin and path as a route in the Android staging policy."
  }
}

export const definition = z.strictObject({
  name: key,
  info: z.strictObject({
    package: packageSchema,
    version: z.string().min(1).max(128),
    activity: z.string().min(1).max(512),
    sha256: digest,
    size: z.int().positive().max(160 * 1024 * 1024),
  }),
  journey: journeySchema,
  guest: guestBinding.optional(),
  staging: stagingBinding.optional(),
}).refine((app) => !app.staging || !app.guest, "Select a single Android network mode.")
  .refine((app) => !webProblem(app.journey, app.staging), "Match every WebView step to a staging route.")
export type Definition = z.infer<typeof definition>
export const revision = (app: Definition) => hash(JSON.stringify(app))
export const configFile = (name: string) => join(registry, key.parse(name) + ".json")
export const build = (app: Definition) => join(builds, key.parse(app.name) + "-" + digest.parse(app.info.sha256) + ".apk")

// The commit point for one APK shared by several journeys. While this record
// exists, a registration it names by its exact earlier revision already uses
// the new build. Readers therefore see every journey change at once, and the
// next registry edit can finish the individual files after an interruption.
const switchFile = join(configDir, "android-update.json")
const switchSchema = z.strictObject({
  format: z.literal("qa.android.update/v1"),
  info: definition.shape.info,
  journeys: z.record(key, digest),
})

function pendingSwitch() {
  if (!existsSync(switchFile)) return
  try {
    return switchSchema.parse(read(switchFile))
  } catch (e) {
    // It can be completed by another process between these two reads.
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return
  }
  throw new InputError("The Android update record cannot be read. See Recover an update in docs/android-updates.md.")
}

export function configured(name: string): Definition {
  // Read the registration first. If the record disappears afterward, this is
  // still the complete registration from before the update.
  const app = stored(name)
  const pending = pendingSwitch()
  return pending?.journeys[name] === revision(app) ? { ...app, info: pending.info } : app
}

function stored(name: string) {
  const file = configFile(name)
  if (!existsSync(file)) throw new InputError("Register an Android journey with qa android add first.")
  try {
    const app = definition.parse(read(file))
    if (app.name === name && app.journey.package === app.info.package) return app
  } catch {
    // Don't expose the private APK or journey paths to the local UI.
  }
  throw new InputError("The Android journey registration cannot be read. Check the local setup.")
}

// Keep typed values and host paths private. The identity still covers every
// instruction, including the input omitted from this public description.
export function describe({ name, info, journey, guest, staging }: Definition) {
  const emulator = emulatorId()
  return {
    name,
    ...(emulator && { emulator }),
    title: journey.title,
    package: info.package,
    version: info.version,
    sha256: info.sha256,
    size: info.size,
    identity: hash(JSON.stringify(staging ? [journey, staging] : guest ? [journey, guest] : journey)),
    ...(guest && { guest }),
    ...(staging && { staging }),
    steps: journey.steps.map((step) => ({
      action: step.action, title: stepTitle(step),
      ...(isWebStep(step) && { id: step.id, origin: step.origin ?? 0, path: step.path }),
    })),
  }
}
export type AndroidPlan = ReturnType<typeof describe>

export function registrations() {
  const apps: Definition[] = []
  const unavailable: string[] = []
  if (existsSync(registry)) {
    for (const file of readdirSync(registry).sort()) {
      if (!file.endsWith(".json")) continue
      const name = file.slice(0, -5)
      if (!key.safeParse(name).success) continue
      try {
        apps.push(configured(name))
      } catch {
        unavailable.push(name)
      }
    }
  }
  return { apps, unavailable }
}

export function androidList() {
  const { apps, unavailable } = registrations()
  return { journeys: apps.map(describe), unavailable }
}

// Includes a copy left behind when an update stopped just before its switch.
function clearBuilds(name: string, keep?: string) {
  for (const file of readdirSync(builds)) {
    const [, owner] = /^(.+)-[0-9a-f]{64}\.apk$/.exec(file) ?? []
    if (owner === name && join(builds, file) !== keep) rmSync(join(builds, file), { force: true })
  }
}

function settleSwitch() {
  const pending = pendingSwitch()
  if (!pending) return
  for (const [name, before] of Object.entries(pending.journeys)) {
    let app: Definition
    try {
      app = stored(name)
    } catch {
      continue // Removed or damaged by hand. It must not block the others.
    }
    if (revision(app) === before) write(configFile(name), (app = { ...app, info: pending.info }))
    clearBuilds(name, build(app))
  }
  rmSync(switchFile)
}

// One short lock covers every registration, so the set of journeys on a build
// cannot change while an update is published. Imports and copies run outside.
export function editRegistry<T>(fn: () => T): T {
  for (let tries = 40; ; tries--) {
    let busy = false
    const wait = () => {
      busy = true
      return undefined as T
    }
    const result = withLocalEdit(registry, "the Android journeys", () => {
      settleSwitch()
      return fn()
    }, tries ? wait : undefined)
    if (!busy) return result
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 25)
  }
}

// Call inside editRegistry with verified private copies. Returns false when the
// switch took effect but its files still need the next edit to finish them.
export function switchBuild(info: Definition["info"], targets: { app: Definition; copy: string }[]) {
  const placed: string[] = []
  try {
    for (const { app, copy } of targets) {
      const dest = build({ ...app, info })
      renameSync(copy, dest)
      placed.push(dest)
    }
    write(switchFile, switchSchema.parse({
      format: "qa.android.update/v1", info,
      journeys: Object.fromEntries(targets.map(({ app }) => [app.name, revision(app)])),
    }))
  } catch {
    for (const file of placed) rmSync(file, { force: true })
    throw new InputError("The new APK could not be stored. No journey was changed. Check disk space and permissions.")
  }
  try {
    settleSwitch()
    return true
  } catch {
    return false
  }
}

export const changedBuild = "The private APK is missing or changed. Replace it with qa android add --replace."
export function checkBuild(app: Definition) {
  const stat = lstatSync(build(app), { throwIfNoEntry: false })
  if (!stat?.isFile() || stat.nlink !== 1 || stat.size !== app.info.size) throw new InputError(changedBuild)
}

// A selection of several phones passes one shared check for all of them.
export async function previewAndroid(name: string, check: () => ReturnType<typeof doctor> = doctor) {
  const current = () => {
    const app = configured(name)
    checkBuild(app)
    if (app.guest) endpoint(app.guest)
    if (app.staging) checkStaging(app.staging)
    return app
  }
  current() // Report a registration problem without starting any SDK tool.
  const { issues } = await check()
  if (issues.length) throw new InputError(issues.join(" "))
  // Another request can replace the build while the tools answer.
  return describe(current())
}

export function preparedPhone(expected: AndroidPlan) {
  const app = configured(expected.name)
  const plan = describe(app)
  if (emulatorOf(plan) !== emulatorOf(expected))
    throw new InputError("The Android emulator changed. Review the current host before running this journey.")
  if (plan.identity !== expected.identity || expected.sha256 !== plan.sha256)
    throw new InputError("The APK or Android journey changed. Preview the new build before running it.")
  return { apk: build(app), journey: app.journey, sha256: expected.sha256 }
}

// Save a new journey on an already inspected APK. An editor or discovery
// session pins both the exact APK and the registration it started from.
export async function saveInspectedJourney(
  apk: string, next: Definition, signal?: AbortSignal, checkSource?: () => void,
) {
  mkdirSync(registry, { recursive: true, mode: 0o700 })
  mkdirSync(builds, { recursive: true, mode: 0o700 })
  const file = configFile(next.name)
  const temp = join(builds, randomUUID() + ".apk")
  try {
    const copy = await snapshotApk(apk, temp, signal).catch(() => {
      throw new InputError(signal?.aborted ? "Saving was cancelled." : changedBuild)
    })
    // The same bytes were inspected on import. A matching digest keeps those
    // facts valid without asking the Android SDK to read the APK again.
    if (copy.sha256 !== next.info.sha256 || copy.size !== next.info.size) throw new InputError(changedBuild)
    return editRegistry(() => {
      signal?.throwIfAborted()
      if (existsSync(file)) throw new InputError("That Android journey name is taken. Choose another name.")
      if (next.staging) checkStaging(next.staging)
      checkSource?.()
      renameSync(temp, build(next))
      try {
        write(file, next)
      } catch (e) {
        rmSync(build(next), { force: true })
        throw e
      }
      return { name: next.name }
    })
  } finally {
    rmSync(temp, { force: true })
  }
}

export async function registerAndroid(
  name: string, apk: string, raw?: unknown, replace = false, connect?: GuestSelection | StagingSelection | null, opening?: OpeningCheck,
) {
  const file = configFile(name)
  const prior = existsSync(file) ? configured(name) : undefined
  if (prior && !replace) throw new InputError("That Android journey exists. Use --replace for a new build.")
  if (!prior && replace) throw new InputError("Choose an existing Android journey to replace.")
  if (!prior && !raw && !opening)
    throw new InputError('Name something the opening screen should show with --visible "TEXT", or supply steps with --journey FILE.json.')
  // A corrected label can replace an earlier one. It never discards a journey.
  if (opening && prior && prior.journey.steps.length > 1)
    throw new InputError(
      "“" + name + "” has " + prior.journey.steps.length + " steps. One opening check would discard them. " +
        "Leave out --visible, --visible-id and --title to keep the steps on the new build, or choose another name.",
    )
  const supplied = opening ? undefined : journeySchema.parse(raw ?? prior?.journey)
  // Replacement retains the exact approved endpoint. A setup change needs
  // an explicit new binding, or --offline to remove the previous one.
  const guest: GuestBinding | undefined =
    connect === undefined ? prior?.guest : connect && "source" in connect ? bindGuest(connect) : undefined
  const staging = connect === undefined ? prior?.staging :
    connect && "staging" in connect ? bindStaging(connect) : undefined
  if (guest) endpoint(guest)
  if (staging) checkStaging(staging)
  const problem = supplied && webProblem(supplied, staging)
  if (problem) throw new InputError(problem)
  mkdirSync(registry, { recursive: true, mode: 0o700 })
  mkdirSync(builds, { recursive: true, mode: 0o700 })
  const temp = join(builds, randomUUID() + ".apk")
  try {
    const copy = await snapshotApk(apk, temp)
    const info = await inspectApk(temp)
    if (info.sha256 !== copy.sha256) throw new InputError("The private APK copy changed while being inspected. Try again.")
    if (opening && prior && prior.info.package !== info.package)
      throw new InputError(
        "This APK is " + info.package + ". “" + name + "” tests " + prior.info.package + ". Choose another name for a different app.",
      )
    // The package comes from the same private bytes that will be installed.
    const journey = supplied ?? journeySchema.parse({ ...opening, package: info.package })
    if (info.package !== journey.package || (prior && prior.info.package !== info.package))
      throw new InputError("The APK application ID must match the journey and the registered package.")
    const next = definition.parse({ name, info, journey, ...(guest && { guest }), ...(staging && { staging }) })
    return editRegistry(() => {
      if (guest) endpoint(guest)
      if (staging) checkStaging(staging)
      const current = existsSync(file) ? configured(name) : undefined
      if (JSON.stringify(current) !== JSON.stringify(prior))
        throw new InputError("The Android journey changed while importing the APK. Review it and try again.")
      // Publish the verified local copy before switching the registration.
      // A runner that already copied the last APK continues on that exact build.
      renameSync(temp, build(next))
      try {
        write(file, next)
      } catch (e) {
        if (!current || build(current) !== build(next)) rmSync(build(next), { force: true })
        throw e
      }
      clearBuilds(name, build(next))
      return describe(next)
    })
  } finally {
    rmSync(temp, { force: true })
  }
}

export function removeAndroid(name: string, confirm?: string) {
  const file = configFile(name)
  const app = configured(name)
  const current = revision(app)
  if (!confirm) return { ...describe(app), revision: current, keeps: "Existing verified results and screenshots" }
  if (confirm !== current) throw new InputError("Preview the current Android journey before removing it.")
  return editRegistry(() => {
    if (revision(configured(name)) !== current)
      throw new InputError("The Android journey changed. Preview removal again.")
    rmSync(file)
    if (existsSync(builds)) clearBuilds(name)
    return { name, removed: true }
  })
}
