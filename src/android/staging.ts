import { createHash } from "node:crypto"
import { isDeepStrictEqual } from "node:util"
import { key } from "../keys.ts"
import { config } from "../local.ts"
import { InputError, type Profile } from "../model.ts"
import { stagingBinding, stagingPolicy, type StagePolicy, type StagingBinding } from "./staging-spec.ts"

export type StagingSelection = { environment: string; staging: unknown }
const matches = (paths: string[] | undefined, path: string) =>
  paths?.some((grant) => grant === path || (grant !== "/" && grant.endsWith("/") && path.startsWith(grant)))
const invalid = (message: string): never => { throw new InputError(message) }

function authorize(site: Profile, environment: string, policy: StagePolicy): StagingBinding {
  const origin = new URL(site.url).origin
  const origins = [origin]
  const assets = site.resources.map((url) => new URL(url).origin)
  const commits = site.commitOrigins ?? []
  const keys = new Set<string>()
  let requiresCommit = !!policy.cleanup
  let changes = false
  if (policy.screenshots && (!site.screenshots || site.masks.length))
    invalid("Screenshots require a synthetic environment with screenshots enabled and no browser masks.")
  for (const route of policy.routes) {
    const remote = route.origin ?? origin
    const id = [remote, route.method, route.path].join(" ")
    if (keys.has(id)) invalid("List each Android origin, method and path just once.")
    keys.add(id)
    if (!origins.includes(remote)) origins.push(remote)
    if (remote !== origin) {
      // A resource permission is for reads only. Sending data to a second
      // site requires its exact commit origin and fresh submission approval.
      if (route.method === "GET" && !route.bearer && assets.includes(remote)) continue
      if (!commits.includes(remote))
        invalid("The additional Android origin needs a matching environment permission.")
      requiresCommit = true
      if (route.method === "POST") changes = true
    } else if (route.method === "POST") {
      if (route.path === policy.cleanup?.path) invalid("Only Workbench can call the cleanup endpoint.")
      if (matches(site.agentCommitPaths, route.path) || matches(site.agentWritePaths, route.path)) {
        requiresCommit = changes = true
      } else if (!matches(site.readPaths, route.path)) {
        invalid("An Android POST is outside the environment's read, interaction or submission paths.")
      }
    }
  }
  if (origins.length > 5) invalid("Select at most four additional staging origins.")
  if (changes && !policy.cleanup) invalid("A staging change needs a cleanup request and confirmation.")
  if (policy.cleanup && !matches(site.agentCommitPaths, policy.cleanup.path) &&
      !matches(site.agentWritePaths, policy.cleanup.path))
    invalid("Enable the cleanup POST in the environment's interaction or submission paths.")
  const hash = createHash("sha256").update(JSON.stringify([
    "qa.android.staging/v1", environment, site.url, policy, assets, site.readPaths,
    site.agentWritePaths, site.agentCommitPaths, commits, site.screenshots, site.masks,
  ])).digest("hex")
  const parsed = stagingBinding.safeParse({ environment, origins, policy, requiresCommit, binding: hash })
  if (!parsed.success) throw new InputError("Use HTTPS staging origins or an HTTP loopback test service.")
  return parsed.data
}

export function bindStaging({ environment, staging }: StagingSelection) {
  const sites = config().environments
  const site = key.safeParse(environment).success && Object.hasOwn(sites, environment) ? sites[environment] : undefined
  if (!site?.url) throw new InputError("Choose a configured website for Android staging.")
  const parsed = stagingPolicy.safeParse(staging)
  if (!parsed.success) {
    const issue = parsed.error.issues[0]
    const path = issue?.path.length ? " at " + issue.path.join(".") : ""
    throw new InputError("Invalid Android staging policy" + path + ". See qa android staging --schema.")
  }
  return authorize(site, environment, parsed.data)
}

// Re-resolve on review, before installation and on each outbound request.
// Jobs never adopt a changed destination, even if a name is reused.
export function checkStaging(pin: StagingBinding) {
  const bound = bindStaging({ environment: pin.environment, staging: pin.policy })
  if (!isDeepStrictEqual(pin, bound))
    throw new InputError("Android staging permissions changed. Review the policy and register the journey again.")
  return bound
}

// A release has its own narrow authority. Removing an unrelated app
// route must not strand data created when that route was approved.
export function checkCleanup(pin: StagingBinding) {
  const { environments } = config()
  const site = Object.hasOwn(environments, pin.environment) && environments[pin.environment]
  const cleanup = pin.policy.cleanup
  if (!site || !site.url || new URL(site.url).origin !== pin.origins[0] ||
      !pin.requiresCommit || !cleanup ||
      !(matches(site.agentCommitPaths, cleanup.path) || matches(site.agentWritePaths, cleanup.path)))
    throw new InputError("Android staging permissions changed. Restore the original environment origin and cleanup permission before retrying.")
  return cleanup
}
