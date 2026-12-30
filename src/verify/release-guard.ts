import { createHash } from "node:crypto"
import { z } from "zod"
import { config } from "../local.ts"
import { key } from "../keys.ts"
import { httpUrl, InputError, type Profile } from "../model.ts"
import type { Source } from "../evidence-spec.ts"
import { isSample } from "../plan.ts"
import { readSource, sources, type Snapshot } from "../source-registry.ts"

// The expected release is displayed and exported, so it must be a public label.
// The prefix check catches an accidental paste of a common access token. It
// cannot prove that an arbitrary value is public.
const releaseId = z
  .string()
  .max(128)
  .regex(
    /^[A-Za-z0-9](?:[A-Za-z0-9._+:/-]*[A-Za-z0-9])?$/,
    "Use a short public release id such as 4.12.2, 482, a commit SHA or a release tag.",
  )
  .refine((s) => !s.includes("//"), "Use a release id, not a URL.")
  .refine(
    (s) => !/^(?:gh[opurs]_|github_pat_|glpat-|sk-|xox[a-z]-|AKIA|eyJ)/.test(s),
    "This looks like a credential. Use a public release id.",
  )
const scalarPointer = z
  .string()
  .max(350)
  .regex(
    /^(?:\/(?:[^~/\u0000-\u001f\u007f]|~[01])*)+$/,
    "Use a JSON pointer to one field, such as /build/id.",
  )
  .refine(
    (p) => !p.split("/").some((k) => ["__proto__", "prototype", "constructor"].includes(k)),
    "Reserved field.",
  )

export const releaseSchema = z.strictObject({
  source: key.describe("Name of a configured HTTP source, or entry. Never a URL."),
  path: scalarPointer.describe("JSON pointer to the release id, e.g. /build/id."),
  expected: releaseId.describe("Public release id. Never a secret."),
})
export type Release = z.infer<typeof releaseSchema>

export const releasePlanSchema = releaseSchema.extend({
  binding: z.string().regex(/^[0-9a-f]{64}$/),
})
export type ReleasePlan = z.infer<typeof releasePlanSchema>

export const releaseSampleSchema = z.strictObject({
  status: z.enum(["match", "mismatch", "unavailable"]),
  reason: z.string().min(1).max(200),
  at: z.iso.datetime(),
  ms: z.number().int().nonnegative().optional(),
  http: z.number().int().min(100).max(599).optional(),
})
export type ReleaseSample = z.infer<typeof releaseSampleSchema>

// Results only ever contain these sentences. In particular, never report the
// observed value: a wrong pointer could select private data.
const reasons = {
  match: "The deployment reported the expected release.",
  mismatch: "The deployment reported a different release.",
  changed: "The release check no longer matches the environment setup. Review a new plan.",
  stopped: "The release check was stopped.",
  unreachable: "The release source could not be read within its time and size limits.",
  redirect: "The release source redirected. Redirects are not followed.",
  http: "The release source did not return HTTP 200.",
  media: "The release source did not return a JSON media type.",
  json: "The release source did not return valid JSON with unique field names.",
  field: "The release field was absent or was not text or a safe whole number.",
} as const

type HttpSource = Extract<Source, { kind: "http" }>
type Prepared = { plan: ReleasePlan; profile: Profile; source: HttpSource }

function prepare(environment: string, input: Release): Prepared {
  const request = releaseSchema.parse(input)
  const id = key.safeParse(environment)
  if (!id.success || isSample(id.data))
    throw new InputError("Choose a configured website environment for the release check.")
  const environments = config().environments
  const profile = Object.hasOwn(environments, id.data) ? environments[id.data] : undefined
  if (!profile?.url) throw new InputError("Choose a configured website environment for the release check.")
  if (!httpUrl.safeParse(profile.url).success)
    throw new InputError("The site address must not contain credentials or access tokens.")

  const available = sources(profile)
  const source = Object.hasOwn(available, request.source) ? available[request.source] : undefined
  if (!source) throw new InputError("The release source is not configured for this environment.")
  if (source.kind !== "http") throw new InputError("A release check needs an HTTP source on this site.")
  if (source.format && source.format !== "json")
    throw new InputError("A release check needs a source that returns JSON.")

  const base = new URL(profile.url)
  const url = source.path ? new URL(source.path, base.origin) : new URL(base)
  if (url.origin !== base.origin)
    throw new InputError("The release source is outside the configured site.")
  // Even a harmless-looking query can carry a private value. Named sources
  // already forbid one, so apply the same rule to the target URL.
  if (url.username || url.password || url.search)
    throw new InputError("The release source address must not contain credentials or a query string.")
  // The fragment never leaves the client and does not identify the resource.
  url.hash = ""

  const binding = createHash("sha256")
    .update(
      JSON.stringify([
        "qa.release/v1",
        id.data,
        url.origin,
        url.href,
        request.source,
        request.path,
        source,
      ]),
    )
    .digest("hex")
  return { plan: { ...request, binding }, profile, source }
}

/** Validate against the saved environment. This never contacts the site. */
export function prepareRelease(environment: string, request: Release): ReleasePlan {
  return prepare(environment, request).plan
}

function selected(document: unknown, path: string): string | undefined {
  let value = document
  for (const token of path.split("/").slice(1)) {
    const field = token.replaceAll("~1", "/").replaceAll("~0", "~")
    if (value === null || typeof value !== "object") return
    if (Array.isArray(value) && !/^(?:0|[1-9]\d*)$/.test(field)) return
    if (!Object.hasOwn(value, field)) return
    value = (value as Record<string, unknown>)[field]
  }
  if (typeof value === "string") return value
  if (typeof value === "number" && Number.isSafeInteger(value)) return String(value)
}

/** Take one fresh guest reading. Failures, including a stop, return a sample. */
export async function sampleRelease(
  environment: string,
  plan: ReleasePlan,
  signal: AbortSignal = new AbortController().signal,
): Promise<ReleaseSample> {
  let snapshot: Snapshot | undefined
  function finish(reason: keyof typeof reasons): ReleaseSample {
    return {
      status: reason === "match" || reason === "mismatch" ? reason : "unavailable",
      reason: reasons[reason],
      at: snapshot?.at ?? new Date().toISOString(),
      ...(snapshot?.ms === undefined ? {} : { ms: snapshot.ms }),
      ...(snapshot?.status === undefined ? {} : { http: snapshot.status }),
    }
  }
  if (signal.aborted) return finish("stopped")

  let current: Prepared
  try {
    const { binding, ...request } = releasePlanSchema.parse(plan)
    current = prepare(environment, request)
    if (current.plan.binding !== binding) return finish("changed")
  } catch {
    return finish("changed")
  }

  // Use the profile that was just checked, so a later edit cannot redirect this read.
  try {
    snapshot = await readSource(current.profile, current.source, signal)
  } catch {
    return finish(signal.aborted ? "stopped" : "unreachable")
  }
  const status = snapshot.status ?? 0
  if (status >= 300 && status < 400) return finish("redirect")
  if (status !== 200) return finish("http")
  if (!/[+/]json$/.test(snapshot.mediaType ?? "")) return finish("media")

  let document: unknown
  try {
    document = snapshot.document()
  } catch {
    return finish("json")
  }
  const actual = selected(document, current.plan.path)
  if (actual === undefined) return finish("field")
  return finish(actual === current.plan.expected ? "match" : "mismatch")
}
