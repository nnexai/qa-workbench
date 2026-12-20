import { rmSync, statSync } from "node:fs"
import { join } from "node:path"
import { z } from "zod"
import { authDir, cases, config, configPath, saveConfig, withLocalEdit } from "./local.ts"
import { dataDetails, InputError, key, startLink, type DataDetails, type Profile } from "./model.ts"
import { checkTestData, fieldsFor } from "./test-data.ts"
import { available, selectedNames, setupKey } from "./data-selection.ts"

const fields = z.record(key, z.string().max(4096))
const schema = z.strictObject({
  target: key,
  name: key.optional(),
  info: dataDetails,
  link: startLink.partial({ url: true }).optional(),
  value: z.string().max(4096).optional(),
  values: fields.optional(),
  replace: z.boolean().optional(),
  keep: z.array(key).max(40).optional(),
})

function summary(profile: Profile, name: string) {
  return {
    name,
    title: profile.dataInfo?.[name]?.title || name,
    access: available(profile.dataInfo?.[name], name === profile.fixture) ? "available" : "restricted",
    note: profile.dataInfo?.[name]?.note,
    fields: Object.keys(fieldsFor(profile, name)),
    ...(profile.startLinks?.[name] && { startLink: true, useBefore: profile.startLinks[name].useBefore }),
  }
}

export function listData(target: string) {
  const profile = config().environments[key.parse(target)]
  if (!profile) throw new InputError("Choose a saved environment.")
  return Object.keys(profile.fixtures).map((name) => summary(profile, name))
}

const removal = z.strictObject({
  target: key,
  name: key,
  kind: z.enum(["data", "account"]),
  revision: z.string().min(1).max(200).optional(),
})

// Preview and commit use the same local lock. A new workspace file between
// the two steps invalidates confirmation, including a same-name replacement.
export function removeEntry(raw: unknown) {
  const { target, name, kind, revision } = removal.parse(raw)
  return withLocalEdit(configPath, "test setup", () => {
    const cfg = config()
    const profile = cfg.environments[target]
    const account = kind === "account"
    if (!profile || !(account ? profile.accounts[name] : profile.fixtures[name]))
      throw new InputError("That entry is no longer available. Open Test setup again.")
    const stamp = statSync(configPath, { bigint: true })
    const title = (account ? profile.accountInfo?.[name]?.title : profile.dataInfo?.[name]?.title) ?? name
    const file = account ? profile.accounts[name] : undefined
    const uses = cases().filter(
      ({ request: r }) =>
        r.target === target &&
        (account
          ? r.account === name
          : selectedNames(r.fixture).includes(name) || !!r.availableData?.includes(name)),
    ).length
    const journeys = account
      ? 0
      : Object.values(profile.recipes).filter((recipe) => recipe.fixture === name).length
    // Saving a new test does not write workspace.json. Include its impact
    // in the confirmation so that a newly affected test is never a surprise.
    const version = [kind, target, name, stamp.ino, stamp.mtimeNs, stamp.size, uses].join(":")
    const path = file && file === target + "_" + name + ".json" ? join(authDir, file) : undefined
    const original = file ? structuredClone(cfg) : undefined
    if (account) {
      delete profile.accounts[name]
      delete profile.accountInfo?.[name]
      if (!Object.keys(profile.accountInfo ?? {}).length) delete profile.accountInfo
    } else {
      delete profile.fixtures[name]
      delete profile.startLinks?.[name]
      if (!Object.keys(profile.startLinks ?? {}).length) delete profile.startLinks
      delete profile.dataInfo?.[name]
      if (!Object.keys(profile.dataInfo ?? {}).length) delete profile.dataInfo
      if (profile.fixture === name) delete profile.fixture
    }
    const shared =
      file && Object.values(cfg.environments).some((env) => Object.values(env.accounts).includes(file))
    const removeFile = !!path && !shared
    const info = { target, name, title, kind, uses, journeys, removeFile }
    if (revision === undefined) return { ...info, revision: version, removed: false } as const
    if (revision !== version) throw new InputError("Test setup changed. Cancel and review the entry again.")
    saveConfig(cfg)
    if (path && removeFile && original) {
      try {
        rmSync(path, { force: true })
      } catch {
        saveConfig(original)
        throw new InputError("The session file could not be removed. The sign-in was kept.")
      }
    }
    return { ...info, removed: true } as const
  })
}

function validate(info: DataDetails, values: Record<string, string>) {
  const entries = Object.entries(values)
  if (entries.length > 40 || (!entries.length && !info.note))
    throw new InputError("Add a value or a note. You can save up to 40 fields together.")
  checkTestData(values, info)
  for (const [field, value] of entries) {
    const digits = value.replace(/[ -]/g, "")
    if (
      /^(?:(?:credit-?)?card-?(?:number|expiry|cvc|cvv)|cc-?(?:number|csc)|cvc|cvv|pan)$/i.test(field) ||
      (!/(?:^|-)(?:phone|id)$/.test(field) && /(?:^|\D)\d{13,19}(?:\D|$)/.test(digits))
    )
      throw new InputError("Keep card numbers and payment secrets out of environment data.")
  }
}

// An edit sends changed fields and the names of retained fields. Values do
// not need to be sent back to the UI for editing or printed by the CLI.
export function saveData(raw: unknown) {
  const { name: id, target, info, value, values, keep, replace, link } = schema.parse(raw)
  return withLocalEdit(configPath, "test data", () => {
    const cfg = config()
    const profile = cfg.environments[target]
    if (!profile) throw new InputError("Choose a saved environment.")
    const base = id ?? setupKey(info.title, "data")
    let name = base
    // Keep distinct display names usable even when they produce the same key
    // (for example accented names or titles written without Latin letters).
    for (let n = 2; !id && Object.hasOwn(profile.fixtures, name); n++) {
      const suffix = "-" + n
      name = base.slice(0, 48 - suffix.length) + suffix
    }
    key.parse(name)
    const previous = profile.fixtures[name]
    if (replace && (!id || !previous)) throw new InputError("This entry is unavailable. Reopen test setup.")
    if (!replace && previous) throw new InputError("That name is in use. Choose another name.")
    if (
      Object.entries(profile.fixtures).some(
        ([other]) =>
          other !== name &&
          (profile.dataInfo?.[other]?.title ?? other).toLowerCase() === info.title.toLowerCase(),
      )
    )
      throw new InputError("Choose a different name for this entry.")
    if (value !== undefined && values) throw new InputError("Choose a single value or a group of fields.")
    const next = value === undefined ? { ...values } : { [name]: value }
    for (const field of keep ?? []) {
      if (!replace || !previous || !Object.hasOwn(previous, field) || Object.hasOwn(next, field))
        throw new InputError("The saved fields changed. Open the entry again.")
      next[field] = previous[field]!
    }
    if (replace && !!profile.startLinks?.[name] !== !!link)
      throw new InputError("Keep the entry type when editing. Add a new entry to use a different type.")
    if (link) {
      if (Object.keys(next).length)
        throw new InputError("Save the starting link separately from field values.")
      const url = link.url || profile.startLinks?.[name]?.url
      if (!url || !profile.url || new URL(profile.url).origin !== new URL(url).origin)
        throw new InputError("Paste a starting link on the same site as this environment.")
      checkTestData({}, info)
      profile.startLinks ??= {}
      profile.startLinks[name] = { url, useBefore: link.useBefore }
    } else validate(info, next)
    profile.fixtures[name] = next
    profile.dataInfo ??= {}
    // Editing an older, opt-in entry cannot silently grant access.
    const previousAccess = available(profile.dataInfo[name], profile.fixture === name)
      ? "available"
      : "restricted"
    const access = link ? "restricted" : (info.access ?? (replace ? previousAccess : "available"))
    profile.dataInfo[name] = { ...info, access }
    if (profile.fixture === name) delete profile.fixture
    saveConfig(cfg)
    return summary(profile, name)
  })
}
