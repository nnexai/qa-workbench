import { rmSync, statSync } from "node:fs"
import { join } from "node:path"
import { z } from "zod"
import { authDir, cases, config, configPath, saveConfig, withLocalEdit } from "./local.ts"
import { dataDetails, InputError, key, type DataDetails, type Profile } from "./model.ts"
import { fieldsFor } from "./test-data.ts"
import { selectedNames, setupKey } from "./data-selection.ts"

const fields = z.record(key, z.string().max(4096))
const schema = z.strictObject({
  target: key,
  name: key.optional(),
  info: dataDetails,
  values: fields,
  replace: z.boolean().optional(),
  keep: z.array(key).max(40).optional(),
  makeDefault: z.boolean().optional(),
})

function summary(profile: Profile, name: string) {
  return {
    name,
    title: profile.dataInfo?.[name]?.title || name,
    kind: profile.dataInfo?.[name]?.kind || "custom",
    fields: Object.keys(fieldsFor(profile, name)),
    isDefault: profile.fixture === name,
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
        (account ? r.account === name : selectedNames(r.fixture ?? profile.fixture).includes(name)),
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
  if (entries.length > 40 || (!entries.length && !info.preset))
    throw new InputError("Add at least one test value. You can save up to 40 fields together.")
  if (info.preset && info.kind !== "payment")
    throw new InputError("Choose a sandbox payment for a test card.")
  for (const [field, value] of entries) {
    if (
      /pass-?word|passphrase|access-?token|api-?key|private-?key|secret|^(otp|pin|token|pwd|passcode)$/i.test(
        field,
      )
    )
      throw new InputError("Keep passwords and secrets out of test data. Use a saved sign-in instead.")
    const digits = value.replace(/[ -]/g, "")
    const possibleCard = info.kind === "payment" || !/^(?:phone|customer-id|vehicle-id|item-id)$/.test(field)
    if (
      /^(?:(?:credit-?)?card-?(?:number|expiry|cvc|cvv)|cc-?(?:number|csc)|cvc|cvv|pan)$/i.test(field) ||
      (possibleCard && /(?:^|\D)\d{13,19}(?:\D|$)/.test(digits))
    )
      throw new InputError("Use the built-in sandbox card. Do not enter real card details.")
    if (info.kind === "payment" && !["payment-method", "payment-reference"].includes(field))
      throw new InputError("Use payment-method or payment-reference for a sandbox method.")
  }
}

// An edit sends changed fields and the names of retained fields. Values do
// not need to be sent back to the UI for editing or printed by the CLI.
export function saveData(raw: unknown) {
  const { name: id, target, info, values, keep, replace, makeDefault } = schema.parse(raw)
  return withLocalEdit(configPath, "test data", () => {
    const cfg = config()
    const profile = cfg.environments[target]
    if (!profile) throw new InputError("Choose a saved environment.")
    const name = key.parse(id ?? setupKey(info.title, info.kind))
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
    const next = { ...values }
    for (const field of keep ?? []) {
      if (!replace || !previous || !Object.hasOwn(previous, field) || Object.hasOwn(next, field))
        throw new InputError("The saved fields changed. Open the entry again.")
      next[field] = previous[field]!
    }
    validate(info, next)
    if (info.kind === "payment" && makeDefault)
      throw new InputError("Choose a payment separately for each test.")
    profile.fixtures[name] = next
    profile.dataInfo ??= {}
    profile.dataInfo[name] = info
    if (makeDefault) profile.fixture = name
    else if (profile.fixture === name && (makeDefault === false || info.kind === "payment"))
      delete profile.fixture
    saveConfig(cfg)
    return summary(profile, name)
  })
}
