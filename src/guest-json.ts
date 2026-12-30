import { createHash } from "node:crypto"
import { config } from "./local.ts"
import { key } from "./keys.ts"
import { httpUrl, InputError } from "./model.ts"
import { isSample, resolve } from "./plan.ts"
import { sources } from "./source-registry.ts"

// Dedicated release checks and debug APKs use a stricter subset of source
// permissions. Only a configured guest GET may return a JSON document.
export function guestJsonSource(environment: string, name: string, path?: string) {
  const id = key.safeParse(environment)
  if (!id.success || isSample(id.data)) throw new InputError("Choose a configured website environment.")
  const environments = config().environments
  const site = Object.hasOwn(environments, id.data) ? environments[id.data] : undefined
  if (!site?.url) throw new InputError("Choose a configured website environment.")
  // A saved check of another page must be repeated against that same page.
  const profile = path === undefined ? site : resolve(id.data, config(), path).profile
  if (!httpUrl.safeParse(profile.url).success)
    throw new InputError("The site address must not contain credentials or access tokens.")
  const available = sources(profile)
  const source = Object.hasOwn(available, name) ? available[name] : undefined
  if (!source) throw new InputError("This source is not configured for the environment.")
  if (source.kind !== "http") throw new InputError("Choose an HTTP source on this site.")
  if (source.format && source.format !== "json") throw new InputError("Choose a source that returns JSON.")
  const base = new URL(profile.url)
  const url = source.path ? new URL(source.path, base.origin) : new URL(base)
  if (url.origin !== base.origin) throw new InputError("The source is outside the configured site.")
  if (url.username || url.password || url.search)
    throw new InputError("The source address must not contain credentials or a query string.")
  url.hash = ""
  const binding = createHash("sha256")
    .update(JSON.stringify(["qa.guest-json/v1", id.data, url.href, name, source]))
    .digest("hex")
  return { profile, source, binding, url }
}
