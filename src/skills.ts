import { createHash } from "node:crypto"
import { readFileSync, lstatSync, existsSync } from "node:fs"
import { join } from "node:path"
import { parse as parseYaml } from "yaml"
import { z } from "zod"
import { skillDir } from "./local.ts"
import { selectedNames, available } from "./data-selection.ts"
import { checkTestData } from "./test-data.ts"
import { isInstalled, skillManifest, type SkillInfo, type SkillUse } from "./skill-spec.ts"
import { InputError, key, type Profile, type DataSelection } from "./model.ts"

export type LoadedSkill = {
  info: SkillInfo
  instructions: string
  original?: string
  version: string
  file?: string
  init?: string
  blockers?: Record<string, string>
  signals?: Record<string, string>
}
function localFile(dir: string, file: string) {
  const path = join(dir, file)
  const stat = lstatSync(path)
  if (!stat.isFile() || stat.size > 262144) throw new Error()
  return readFileSync(path, "utf8")
}
const metadata = z.object({ name: key, description: z.string().trim().min(1).max(1024) })
export function readSkill(profile: Profile, name: string): LoadedSkill {
  const configured = profile.skills?.[key.parse(name)]
  if (!configured) throw new InputError("Choose a skill enabled for this environment.")
  const digest = createHash("sha256")
  if (!isInstalled(configured)) {
    const { description, instructions } = configured
    return {
      info: { name, description, title: configured.title, kind: "guidance", editable: true },
      instructions,
      version: digest.update(JSON.stringify(configured)).digest("hex"),
    }
  }
  try {
    const dir = join(skillDir, name)
    if (!lstatSync(dir).isDirectory()) throw new Error()
    const doc = localFile(dir, "SKILL.md").replace(/^\uFEFF/, "")
    digest.update(doc)
    const m = doc.match(/^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/)
    if (!m) throw new Error()
    const meta = metadata.parse(parseYaml(m[1]!, { maxAliasCount: 0, logLevel: "silent" }))
    const original = doc.slice(m[0].length).trim()
    if (meta.name !== name || !original || original.length > 16000) throw new Error()
    const note = configured === "local" ? "" : configured.note
    if (note) digest.update(JSON.stringify(["environment-note", note]))
    const instructions = note ? original + "\n\nNotes for this environment\n" + note : original
    const info = { name, description: meta.description, ...(note ? { hasNote: true as const } : {}) }
    if (!existsSync(join(dir, "workbench.json")))
      return {
        info: { ...info, kind: "guidance" },
        original,
        instructions,
        version: digest.digest("hex"),
      }
    const manifest = localFile(dir, "workbench.json")
    const { blockers, signals, ...spec } = skillManifest.parse(JSON.parse(manifest))
    const scripts = join(dir, "scripts")
    if (!lstatSync(scripts).isDirectory()) throw new Error()
    const prepare = localFile(scripts, "prepare.mjs")
    const init =
      spec.kind === "simulated" && existsSync(join(scripts, "init.js"))
        ? localFile(scripts, "init.js")
        : undefined
    if ((blockers || signals) && !init) throw new Error()
    digest.update(JSON.stringify([manifest, prepare, init]))
    return {
      info: { ...info, ...spec },
      original,
      instructions,
      file: join(scripts, "prepare.mjs"),
      init,
      blockers,
      signals,
      version: digest.digest("hex"),
    }
  } catch {
    throw new InputError(
      "The local skill “" +
        name +
        "” is missing or invalid. Check its SKILL.md and optional workbench.json package.",
    )
  }
}

// A broken optional package should not prevent unrelated tests or the setup UI.
export function describeSkills(profile: Profile): SkillInfo[] | undefined {
  const entries = Object.keys(profile.skills ?? {}).map((name): SkillInfo => {
    try {
      return readSkill(profile, name).info
    } catch {
      return { name, description: "Check this skill on disk.", kind: "guidance", unavailable: true }
    }
  })
  return entries.length ? entries : undefined
}
export function eligibleSkill(
  profile: Profile,
  info: SkillInfo,
  selected?: DataSelection,
  allowed?: string[],
  simulate = false,
) {
  if (info.unavailable || (info.kind === "simulated" && !simulate)) return false
  return !missingData(profile, info, selected, allowed).length
}

function missingData(profile: Profile, info: SkillInfo, selected?: DataSelection, allowed?: string[]) {
  const fixed = new Set(selectedNames(selected))
  return (info.data ?? []).filter(
    (k) =>
      !profile.fixtures[k] ||
      (!fixed.has(k) &&
        ((!!allowed && !allowed.includes(k)) || !available(profile.dataInfo?.[k], profile.fixture === k))),
  )
}

// Report what the person can supply. These names stay out of the model's
// description of the locked skill.
export class SkillSetupRequest extends InputError {
  setup: { skill: string; data: string[]; references: string[]; simulation: boolean }
  constructor(profile: Profile, info: SkillInfo, selected?: DataSelection, simulate = false) {
    const data = missingData(profile, info, selected)
    const references = (info.references ?? []).filter((k) => info.required?.includes(k))
    const simulation = info.kind === "simulated" && !simulate
    const names = data.map((key) => "“" + (profile.dataInfo?.[key]?.title ?? key) + "”").join(", ")
    const fields = references
      .map((key) => {
        const label = "“" + key.replaceAll("-", " ") + "”"
        const hint = info.inputs?.[key]?.replace(/\.$/, "")
        return hint ? label + " (" + hint + ")" : label
      })
      .join(", ")
    super(
      [
        "The " + (info.title ?? info.name.replaceAll("-", " ")) + " skill needs test data.",
        names && "In Test setup, include or add " + names + ".",
        fields && "Choose saved data for " + fields + ".",
        simulation && "Allow simulated setup for this test if appropriate.",
      ]
        .filter(Boolean)
        .join(" "),
    )
    this.setup = { skill: info.name, data, references, simulation }
  }
}

export function selectSkills(
  profile: Profile,
  uses: SkillUse[] | undefined,
  options: {
    selected?: DataSelection
    allowed?: string[]
    simulate?: boolean
    disabled?: boolean
    keys?: string[]
  },
) {
  if (!uses?.length) return []
  if (options.disabled) throw new InputError("Skills need a browser environment with optional setup enabled.")
  const reserved = new Set(options.keys)
  return uses.map(({ name, args }) => {
    const pkg = readSkill(profile, name)
    checkTestData(args)
    const { info } = pkg
    if (info.kind === "simulated" && !options.simulate)
      throw new InputError(
        "This skill would simulate part of the application. Enable simulation for this test first.",
      )
    if (!eligibleSkill(profile, info, options.selected, options.allowed, options.simulate))
      throw new InputError("The skill “" + name + "” needs data that is unavailable. Check Test setup.")
    for (const input of Object.keys(args)) {
      if (!Object.hasOwn(info.inputs ?? {}, input))
        throw new InputError("Unknown input “" + input + "” for the skill “" + name + "”.")
      if (info.references?.includes(input)) {
        if (!options.keys?.includes(args[input]!))
          throw new InputError("For “" + input + "”, choose the name of a field available to this test.")
        continue
      }
      if (/(?:https?:\/\/|[\u0000-\u001f]|[^\s]+@[^\s]+\.|(?:\d[ -]*?){13,19})/i.test(args[input]!))
        throw new InputError(
          "Use brief public skill inputs. Keep links and private values in environment data.",
        )
    }
    for (const input of info.required ?? [])
      if (!args[input]) throw new InputError("The skill “" + name + "” needs an input for “" + input + "”.")
    for (const field of info.fields ?? []) {
      if (reserved.has(field))
        throw new InputError("The skill “" + name + "” would replace the field “" + field + "”.")
      reserved.add(field)
    }
    return pkg
  })
}
export function skillVersion(profile: Profile, use: SkillUse) {
  const pkg = readSkill(profile, use.name)
  const values = (pkg.info.data ?? []).map((k) => [k, profile.fixtures[k], profile.dataInfo?.[k]?.access])
  return JSON.stringify([
    use.name,
    Object.entries(use.args).sort(([a], [b]) => a.localeCompare(b)),
    pkg.version,
    values,
  ])
}
