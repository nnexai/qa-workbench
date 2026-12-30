import { randomUUID } from "node:crypto"
import { existsSync, lstatSync, mkdirSync, readdirSync, renameSync, rmSync } from "node:fs"
import { join } from "node:path"
import { z } from "zod"
import { configDir, dataDir, read, withLocalEdit, write } from "../local.ts"
import { InputError, key } from "../model.ts"
import { hash } from "../work/projects.ts"
import { doctor, inspectApk, snapshotApk } from "./driver.ts"
import { bindGuest, endpoint, guestBinding, type GuestSelection, type GuestBinding } from "./backend.ts"
import { journeySchema, packageSchema, stepTitle } from "./spec.ts"

const registry = join(configDir, "android")
const apps = join(dataDir, "android", "builds")
const digest = z.string().regex(/^[0-9a-f]{64}$/)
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
})
export type Definition = z.infer<typeof definition>
export const configFile = (name: string) => join(registry, key.parse(name) + ".json")
export const build = (app: Definition) => join(apps, key.parse(app.name) + "-" + digest.parse(app.info.sha256) + ".apk")

export function configured(name: string) {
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
export function describe({ name, info, journey, guest }: Definition) {
  return {
    name,
    title: journey.title,
    package: info.package,
    version: info.version,
    sha256: info.sha256,
    size: info.size,
    identity: hash(JSON.stringify(guest ? [journey, guest] : journey)),
    ...(guest && { guest }),
    steps: journey.steps.map((step) => ({ action: step.action, title: stepTitle(step) })),
  }
}
export type AndroidPlan = ReturnType<typeof describe>

export function androidList() {
  const journeys: AndroidPlan[] = []
  const unavailable: string[] = []
  if (existsSync(registry)) {
    for (const file of readdirSync(registry).sort()) {
      if (!file.endsWith(".json")) continue
      const name = file.slice(0, -5)
      if (!key.safeParse(name).success) continue
      try {
        journeys.push(describe(configured(name)))
      } catch {
        unavailable.push(name)
      }
    }
  }
  return { journeys, unavailable }
}

export const changedBuild = "The private APK is missing or changed. Replace it with qa android add --replace."
export function checkBuild(app: Definition) {
  const stat = lstatSync(build(app), { throwIfNoEntry: false })
  if (!stat?.isFile() || stat.nlink !== 1 || stat.size !== app.info.size) throw new InputError(changedBuild)
}

export function previewAndroid(name: string) {
  const app = configured(name)
  checkBuild(app)
  if (app.guest) endpoint(app.guest)
  const { issues } = doctor()
  if (issues.length) throw new InputError(issues.join(" "))
  return describe(app)
}

export function preparedPhone(expected: AndroidPlan) {
  const app = configured(expected.name)
  const plan = describe(app)
  if (plan.identity !== expected.identity || expected.sha256 !== plan.sha256)
    throw new InputError("The APK or Android journey changed. Preview the new build before running it.")
  return { apk: build(app), journey: app.journey, sha256: expected.sha256 }
}

export async function registerAndroid(
  name: string, apk: string, raw?: unknown, replace = false, connect?: GuestSelection | null,
) {
  const file = configFile(name)
  const prior = existsSync(file) ? configured(name) : undefined
  if (prior && !replace) throw new InputError("That Android journey exists. Use --replace for a new build.")
  if (!prior && replace) throw new InputError("Choose an existing Android journey to replace.")
  if (!prior && !raw) throw new InputError("Specify a journey JSON file with --journey.")
  const journey = journeySchema.parse(raw ?? prior?.journey)
  // Replacement retains the exact approved endpoint. A setup change needs
  // an explicit new binding, or --offline to remove the previous one.
  const guest: GuestBinding | undefined =
    connect === undefined ? prior?.guest : connect === null ? undefined : bindGuest(connect)
  if (guest) endpoint(guest)
  mkdirSync(registry, { recursive: true, mode: 0o700 })
  mkdirSync(apps, { recursive: true, mode: 0o700 })
  const temp = join(apps, randomUUID() + ".apk")
  try {
    await snapshotApk(apk, temp)
    const info = await inspectApk(temp)
    if (info.package !== journey.package || (prior && prior.info.package !== info.package))
      throw new InputError("The APK application ID must match the journey and the registered package.")
    const next = definition.parse({ name, info, journey, ...(guest && { guest }) })
    return withLocalEdit(file, "the Android journey", () => {
      if (guest) endpoint(guest)
      const current = existsSync(file) ? configured(name) : undefined
      if (JSON.stringify(current) !== JSON.stringify(prior))
        throw new InputError("The Android journey changed while importing the APK. Review it and try again.")
      // Publish the verified local copy before switching the registration.
      // A runner that already copied the last APK continues on that exact build.
      renameSync(temp, build(next))
      write(file, next)
      if (prior && build(prior) !== build(next)) rmSync(build(prior), { force: true })
      return describe(next)
    })
  } finally {
    rmSync(temp, { force: true })
  }
}

export function removeAndroid(name: string, confirm?: string) {
  const file = configFile(name)
  const app = configured(name)
  const revision = hash(JSON.stringify(app))
  if (!confirm) return { ...describe(app), revision, keeps: "Existing verified results and screenshots" }
  if (confirm !== revision) throw new InputError("Preview the current Android journey before removing it.")
  return withLocalEdit(file, "the Android journey", () => {
    if (hash(JSON.stringify(configured(name))) !== revision)
      throw new InputError("The Android journey changed. Preview removal again.")
    rmSync(file)
    rmSync(build(app), { force: true })
    return { name, removed: true }
  })
}
