import { z } from "zod"
import { key } from "../keys.ts"
import { releaseSchema } from "./release-guard.ts"

// A release suite names every deployment it covers. There is no wildcard.
export const maxSites = 10
// Each journey can take ten minutes on its own fresh emulator.
export const maxPhones = 4
export const testNames = z.array(key).min(1).max(1000)
export const waitSeconds = z.int().min(1).max(600)
const site = z
  .strictObject({
    environment: key.describe("Registered website or API environment."),
    tests: testNames
      .refine((names) => new Set(names).size === names.length, "Select each saved test once.")
      .describe("Saved tests for this environment. Omit to include every saved test bound to it.")
      .optional(),
    release: releaseSchema.optional(),
    waitSeconds: waitSeconds.optional(),
  })
  .refine((s) => !s.waitSeconds || s.release, "Specify a release before waiting for a deployment.")
const phone = z.strictObject({ android: key.describe("Registered Android journey.") })

export const deploymentsSchema = z
  .array(
    z.union([site, phone], {
      // Explain the member the author meant to write, not both alternatives.
      error: (issue) => {
        const { input } = issue
        const named = (field: string) => !!input && typeof input === "object" && Object.hasOwn(input, field)
        if (issue.code !== "invalid_union" || named("environment") === named("android"))
          return "Specify either an environment or an android journey in each entry."
        return (issue.errors[named("environment") ? 0 : 1] ?? [])
          .map((i) => [i.path.join("."), i.message].filter(Boolean).join(" — "))
          .join(". ")
      },
    }),
  )
  .min(1)
  .max(maxSites + maxPhones, "Select up to " + maxSites + " environments and " + maxPhones + " Android journeys.")
  .superRefine((entries, ctx) => {
    const sites = entries.flatMap((s) => ("environment" in s ? [s.environment] : []))
    if (sites.length > maxSites)
      ctx.addIssue({ code: "custom", message: "Select up to " + maxSites + " environments." })
    if (new Set(sites).size !== sites.length)
      ctx.addIssue({ code: "custom", message: "Select each environment once." })
    const phones = entries.flatMap((s) => ("android" in s ? [s.android] : []))
    if (phones.length > maxPhones)
      ctx.addIssue({ code: "custom", message: "Select up to " + maxPhones + " Android journeys." })
    if (new Set(phones).size !== phones.length)
      ctx.addIssue({ code: "custom", message: "Select each Android journey once." })
  })
  // Journeys run before the sites, so the first one keeps the place and the
  // evidence folder that a single phone has always had.
  .overwrite((entries) => [
    ...entries.filter((s) => "android" in s),
    ...entries.filter((s) => "environment" in s),
  ])
  .describe("A release suite. Up to " + maxSites + " environments and " + maxPhones + " Android journeys, which run first.")

export type DeploymentEntry = z.infer<typeof deploymentsSchema>[number]
type Request = {
  environment?: string
  android?: string
  deployments?: DeploymentEntry[]
} & Omit<Extract<DeploymentEntry, { environment: string }>, "environment">

// The single-target forms and a suite share one path from here on. Every
// result and repeat binding uses this order.
export function selections(request: Request): DeploymentEntry[] {
  const { environment, android, deployments, tests, release, waitSeconds } = request
  if (deployments) return deployments
  if (android) return [{ android }]
  return environment ? [{ environment, tests, release, waitSeconds }] : []
}
