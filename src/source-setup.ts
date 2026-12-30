import { createHash } from "node:crypto"
import { z } from "zod"
import { cases, config, configPath, saveConfig, withLocalEdit } from "./local.ts"
import { httpSource, sourceId, sourceSchema } from "./evidence-spec.ts"
import { InputError, key, profileSchema, type Profile } from "./model.ts"
import { adapterVersion, describeSources } from "./source-registry.ts"
import { isSample } from "./plan.ts"
import { setupKey } from "./data-selection.ts"

const targetId = key.refine(
  (s) => !isSample(s),
  "Choose a saved environment. The built-in examples are read-only.",
)
const binding = z.strictObject({ target: targetId, name: sourceId })
const localBinding = binding.extend({
  source: sourceSchema,
  replace: z.boolean().optional(),
  enableModels: z.boolean().optional(),
})
const webBinding = z.strictObject({ target: targetId, source: httpSource })

function describe(profile: Profile, name: string) {
  const info = describeSources(profile).find((s) => s.name === name)
  if (!info) throw new InputError("That source is no longer available. Open Test setup again.")
  return info
}
export function listSources(target: string) {
  const env = config().environments[targetId.parse(target)]
  if (!env) throw new InputError("Choose a saved environment.")
  return describeSources(env)
}

function register(raw: z.infer<typeof localBinding>) {
  const { name, target, source, replace, enableModels } = raw
  return withLocalEdit(configPath, "evidence sources", () => {
    const cfg = config()
    let profile = cfg.environments[target]
    if (profile && enableModels)
      throw new InputError(
        "Use --enable-models only when creating a local environment. Edit existing permissions in Environment setup.",
      )
    if (!profile) {
      if (replace || source.kind === "http")
        throw new InputError("Choose an existing site to register this source.")
      profile = profileSchema.parse({ sources: {}, allowModels: !!enableModels })
      cfg.environments[target] = profile
    }
    if (source.kind === "http" && !profile.url) throw new InputError("HTTP evidence requires a site address.")
    profile.sources ??= {}
    if (profile.sources[name] && !replace)
      throw new InputError("That source name is already in use. Choose another name.")
    if (!profile.sources[name] && replace)
      throw new InputError("There is no source with that name to replace.")
    if (source.kind === "adapter") adapterVersion(source)
    profile.sources[name] = source
    saveConfig(cfg)
    return { target, ...describe(profile, name) }
  })
}

// The browser may only add a guest GET on the saved origin. Local filesystem
// paths, trusted modules, and replacements require access to the owner's CLI.
export function addSiteSource(raw: unknown) {
  const { target, source } = webBinding.parse(raw)
  return register({ target, source, name: sourceId.parse(setupKey(source.title, "source")) })
}
export function registerLocalSource(raw: unknown) {
  return register(localBinding.parse(raw))
}

const removal = binding.extend({
  revision: z
    .string()
    .regex(/^[0-9a-f]{64}$/)
    .optional(),
})
export function removeSource(raw: unknown, local = false) {
  const { target, name, revision } = removal.parse(raw)
  return withLocalEdit(configPath, "evidence sources", () => {
    const cfg = config()
    const profile = cfg.environments[target]
    const source = profile?.sources?.[name]
    if (!profile || !source) throw new InputError("That evidence source is no longer registered.")
    if (!local && source.kind !== "http")
      throw new InputError("Use the local CLI to unregister a file or adapter.")
    const uses = cases()
      .filter(
        ({ request: r }) =>
          r.target === target &&
          ([...(r.probes ?? []), ...(r.agentPlan?.checkpoints ?? [])].some((c) => c.read?.source === name) ||
            r.recording?.checkpoints.some((c) => c.api?.source === name)),
      )
      .map((c) => c.name)
      .sort()
    const fingerprint = createHash("sha256")
      .update(JSON.stringify([target, name, source, uses]))
      .digest("hex")
    const result = { target, name, title: source.title, uses: uses.length }
    if (!revision) return { ...result, removed: false, revision: fingerprint }
    if (revision !== fingerprint)
      throw new InputError("The evidence source or affected tests changed. Preview the removal again.")
    delete profile.sources![name]
    if (profile.url && !Object.keys(profile.sources!).length) delete profile.sources
    saveConfig(cfg)
    return { ...result, removed: true, revision: undefined }
  })
}
