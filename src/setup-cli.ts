import { z } from "zod"
import { cliArgs, csv, jsonInput, readText } from "./cli-input.ts"
import { saveLogin } from "./credential-setup.ts"
import { accountList } from "./environment-cli.ts"
import { live } from "./live.ts"
import { init } from "./local.ts"
import { loginFields } from "./login-store.ts"
import { InputError, key, roleSchema, roles, type Config } from "./model.ts"
import { resolve } from "./plan.ts"
import { listData, removeEntry, saveData, updateData } from "./setup.ts"
import { editSkill, packageCommand } from "./skill-setup.ts"
import { guidance } from "./skill-spec.ts"
import { modelInput, modelSettings, setModels } from "./workspace.ts"

export function modelsCommand(args: string[]) {
  const { p, v, only } = cliArgs(args, ["file", "thinking", "default"], ["schema"])
  const [op, name, model] = p
  if (v.schema && (!op || op === "set") && p.length <= 1) {
    only("schema")
    return z.toJSONSchema(modelInput, { io: "input" })
  }
  init()
  if ((!op || op === "show") && p.length <= 1) {
    only()
    return modelSettings()
  }
  if (op === "set" && !name && v.file) {
    only("file")
    setModels(modelInput.parse(jsonInput(v.file)))
  } else if (
    (op === "set" && !name && v.default) ||
    (op === "clear" && name === "default" && p.length === 2)
  ) {
    if (op === "set") only("default")
    else only()
    setModels((c: Config) => ({ models: c.models, runnerModel: v.default ?? null }))
  } else if (name && ((op === "set" && p.length === 3) || (op === "clear" && p.length === 2))) {
    if (op === "set") only("thinking")
    else only()
    const role = z.enum(roles).parse(name)
    setModels((c: Config) => {
      if (op === "clear") delete c.models[role]
      else c.models[role] = roleSchema.parse({ model, thinking: v.thinking ?? c.models[role]?.thinking })
      return c.models
    })
  } else
    throw new InputError(
      "Use models show, set --default MODEL, set ROLE MODEL, set --file FILE or clear ROLE.",
    )
  return modelSettings()
}

export function dataCommand(args: string[]) {
  const { p, v, only } = cliArgs(
    args,
    ["file", "note", "label", "confirm", "drop"],
    ["restricted", "available", "replace", "clear-note"],
  )
  const [op, target, name] = p
  init()
  if (op === "list" && target && p.length === 2) {
    only()
    return listData(target)
  }
  if (!target || !name || p.length !== 3)
    throw new InputError("Use data list ENV or data add|update|remove ENV NAME. See qa data --help.")
  if (op === "remove") {
    only("confirm")
    return removeEntry({ target, name, kind: "data", revision: v.confirm })
  }
  if (op === "update") {
    only("file", "note", "label", "restricted", "available", "clear-note", "drop")
    if (!Object.keys(v).some((k) => k !== "json"))
      throw new InputError("Choose at least one field, label, note or access setting to update.")
  } else if (op === "add" && (v.file || v.note)) {
    only("file", "note", "label", "restricted", "available", "replace")
  } else throw new InputError("Provide data using --file FILE or --note TEXT. See qa data --help.")
  if (v.restricted && v.available) throw new InputError("Choose one access setting.")
  if (v["clear-note"] && v.note !== undefined) throw new InputError("Set a note or clear it.")
  const values = v.file ? jsonInput(v.file) : {}
  const input = {
    target,
    name,
    ...(typeof values === "string" ? { value: values } : { values }),
    info: {
      title: v.label ?? (op === "add" ? name : undefined),
      note: v.note,
      access: v.restricted ? "restricted" : v.available ? "available" : undefined,
    },
  }
  if (op === "update")
    return updateData({
      ...input,
      clearNote: v["clear-note"],
      drop: v.drop === undefined ? undefined : csv(v.drop),
    })
  return saveData({ ...input, replace: v.replace })
}

export async function accountCommand(args: string[]) {
  const { p, v, only } = cliArgs(args, ["file", "label", "refresh", "text", "confirm", "port"], ["replace"])
  const [op, target, name] = p
  init()
  if (op === "list" && target && p.length === 2) {
    only()
    return accountList(resolve(key.parse(target)).env)
  }
  if (op === "credentials") {
    only("file", "label", "replace")
    if (p.length !== 3 || v.file !== "-" || process.stdin.isTTY)
      throw new InputError(
        "Pipe a test login into account credentials ENV NAME --file - [--label TITLE] [--replace].",
      )
    let fields
    try {
      fields = loginFields.parse(jsonInput("-"))
    } catch {
      throw new InputError("Use stdin JSON with just username and password.")
    }
    return saveLogin({ target, name, title: v.label ?? name, replace: v.replace, ...fields })
  }
  if (op === "forget" && p.length === 3) {
    only("confirm")
    return removeEntry({ target, name, kind: "account", revision: v.confirm })
  }
  if (op === "open" && target && p.length === 2) {
    only("port", "label", "refresh")
    const title =
      v.label ?? accountList(resolve(key.parse(target)).env).find((a) => a.name === v.refresh)?.title
    if (!title) throw new InputError("Choose a --label for the new account or --refresh an existing account.")
    return (await live(v.port))("sign-in/open", { target, title, refresh: v.refresh })
  }
  if ((op === "save" || op === "cancel") && p.length === 2) {
    if (op === "save") only("port", "text")
    else only("port")
    return (await live(v.port))("sign-in/" + op, { id: target, text: v.text })
  }
  throw new InputError("Use account list, open, save, cancel, credentials or forget. See qa account --help.")
}

export function skillCommand(args: string[]) {
  const { p, v, only } = cliArgs(args, ["file", "confirm", "revision"], ["schema"])
  const [op, target, name] = p
  if (v.schema && (!op || op === "add" || op === "update") && p.length <= 1) {
    only("schema")
    return z.toJSONSchema(guidance, { io: "input" })
  }
  init()
  if (op === "enable" || op === "disable" || op === "list") {
    only()
    return packageCommand(p)
  }
  if (p.length !== 3) throw new InputError("Choose an environment and skill name. See qa skill --help.")
  if (op === "add" || op === "update") {
    if (op === "add") only("file")
    else only("file", "revision")
    if (!v.file || (op === "update" && !v.revision))
      throw new InputError("Provide --file FILE. Updates need --revision from skill show ENV NAME.")
    return editSkill({ op: "save", target, name, revision: v.revision, value: jsonInput(v.file) })
  }
  const current = editSkill({ op: "get", target, name })
  if (op === "show") {
    only()
    return current
  }
  if (op === "note" && v.file) {
    only("file", "revision")
    return editSkill({ op, target, name, revision: v.revision ?? current.revision, note: readText(v.file) })
  }
  if (op === "remove") {
    only("confirm")
    if ("note" in current) throw new InputError("Use skill disable ENV NAME to detach an installed skill.")
    if (v.confirm === undefined) return { target, name, revision: current.revision, removed: false }
    return editSkill({ op, target, name, revision: v.confirm })
  }
  throw new InputError("Choose a skill command with qa skill --help.")
}
