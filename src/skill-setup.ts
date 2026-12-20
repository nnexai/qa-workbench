import { z } from "zod"
import { config, configPath, saveConfig, withLocalEdit } from "./local.ts"
import { key, InputError, type Profile } from "./model.ts"
import { guidance, isInstalled, skillNote } from "./skill-spec.ts"
import { setupKey } from "./data-selection.ts"
import { readSkill, describeSkills } from "./skills.ts"
import { checkTestData } from "./test-data.ts"

const edit = z.discriminatedUnion("op", [
  z.strictObject({ op: z.literal("get"), target: key, name: key }),
  z.strictObject({
    op: z.literal("note"),
    target: key,
    name: key,
    revision: z.string().min(1),
    note: skillNote,
  }),
  z.strictObject({
    op: z.literal("save"),
    target: key,
    name: key.optional(),
    revision: z.string().optional(),
    value: guidance,
  }),
  z.strictObject({ op: z.literal("remove"), target: key, name: key, revision: z.string() }),
])
function requireSite(profile?: Profile): asserts profile is Profile {
  if (!profile?.url) throw new InputError("Choose a saved browser environment.")
}
export function editSkill(raw: unknown) {
  const input = edit.parse(raw)
  return withLocalEdit(configPath, "skills", () => {
    const cfg = config()
    const profile = cfg.environments[input.target]
    requireSite(profile)
    if (input.op === "get") {
      const value = profile.skills?.[input.name]
      const { version: revision, original, info } = readSkill(profile, input.name)
      if (isInstalled(value))
        return {
          revision,
          value: { description: info.description, instructions: original },
          note: value === "local" ? "" : value.note,
        }
      return { value, revision }
    }
    const name = key.parse(
      input.name ??
        (input.op === "save" ? setupKey(input.value.title || input.value.description, "skill") : ""),
    )
    const old = profile.skills?.[name]
    if (input.op === "note") {
      if (!isInstalled(old)) throw new InputError("Only an installed skill can have an environment note.")
      if (readSkill(profile, name).version !== input.revision)
        throw new InputError("This skill changed. Reopen it before making another edit.")
      checkTestData({ note: input.note })
      profile.skills![name] = input.note ? { local: true, note: input.note } : "local"
      saveConfig(cfg)
      return { name }
    }
    if (isInstalled(old)) throw new InputError("Update this installed skill on disk.")
    if (old && !input.revision)
      throw new InputError("A skill with this name exists. Choose a different name.")
    if (input.revision && (!old || readSkill(profile, name).version !== input.revision))
      throw new InputError("This skill changed. Reopen it before making another edit.")
    if (input.op === "remove") {
      delete profile.skills?.[name]
      if (!Object.keys(profile.skills ?? {}).length) delete profile.skills
      saveConfig(cfg)
      return { name, removed: true }
    }
    checkTestData(input.value)
    profile.skills ??= {}
    profile.skills[name] = input.value
    saveConfig(cfg)
    return { name }
  })
}

// Only the local CLI can connect a folder containing executable helpers.
export function packageCommand(args: string[]) {
  const [op, target, id] = args
  const site = key.parse(target)
  if (op === "list" && args.length === 2) {
    const profile = config().environments[site]
    requireSite(profile)
    return describeSkills(profile) ?? []
  }
  if ((op !== "enable" && op !== "disable") || args.length !== 3)
    throw new InputError("Use skill list ENV or skill enable|disable ENV NAME.")
  const name = key.parse(id)
  return withLocalEdit(configPath, "skills", () => {
    const cfg = config()
    const profile = cfg.environments[site]
    requireSite(profile)
    profile.skills ??= {}
    const old = profile.skills[name]
    if (old && !isInstalled(old)) throw new InputError("A guidance skill already uses this name.")
    if (op === "disable") {
      if (!old) throw new InputError("The package is not enabled for this environment.")
      delete profile.skills[name]
      if (!Object.keys(profile.skills).length) delete profile.skills
      saveConfig(cfg)
      return { name, enabled: false }
    }
    profile.skills[name] ??= "local"
    const pkg = readSkill(profile, name)
    saveConfig(cfg)
    return { name, kind: pkg.info.kind, enabled: true }
  })
}
