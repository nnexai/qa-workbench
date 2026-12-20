import { cliArgs, csv, objectInput } from "./cli-input.ts"
import { runId } from "./library-cli.ts"
import { z } from "zod"
import {
  addJourney,
  environmentInput,
  environmentSettings,
  journeyInput,
  newEnvironment,
  updateEnvironment,
} from "./environment-setup.ts"
import { getRun, init } from "./local.ts"
import { httpUrl, InputError, key, type Environment } from "./model.ts"
import { environments, resolve } from "./plan.ts"
import { available } from "./data-selection.ts"

function overview(e: Environment) {
  return {
    name: e.name,
    host: e.host,
    description: e.description,
    builtin: e.builtin,
    localOnly: !!e.localOnly,
    allowModels: e.allowModels,
  }
}

export function accountList(e: Environment) {
  return e.accounts.map((name) => ({
    name,
    title: e.accountNames?.[name] ?? name,
    method: e.loginAccounts?.includes(name)
      ? "credentials"
      : e.automaticAccounts?.includes(name)
        ? "helper"
        : "session",
  }))
}

// Resolve one catalog snapshot. No saved field values, account files, secret
// references, query strings, selectors or local source paths belong here.
function describe(e: Environment) {
  return {
    ...overview(e),
    locale: e.locale,
    timezone: e.timezone,
    widths: e.widths,
    screenshots: e.screenshots,
    allowScripts: e.allowScripts !== false,
    resources: e.resources ?? [],
    readPaths: e.readPaths ?? [],
    agentWritePaths: e.agentWritePaths ?? [],
    agentCommitPaths: e.agentCommitPaths ?? [],
    commitOrigins: e.commitOrigins ?? [],
    canSaveLogin: !!e.canSaveLogin,
    accounts: accountList(e),
    data: e.fixtures.map((name) => {
      const info = e.dataInfo?.[name]
      return {
        name,
        title: info?.title ?? name,
        fields: e.fixtureFields[name],
        access: available(info, name === e.defaultFixture) ? "available" : "restricted",
        note: info?.note,
      }
    }),
    skills: e.skills ?? [],
    sources: e.sources ?? [],
    checks: e.checks.map(({ id, title, effect }) => ({ id, title, effect })),
  }
}

function schema(input: z.ZodType) {
  return z.toJSONSchema(input, { io: "input", reused: "inline" })
}

export function environmentCommand(command: "env" | "journey", args: string[]) {
  const { v, p } = cliArgs(
    args,
    [
      "file",
      "description",
      "locale",
      "timezone",
      "ready",
      "widths",
      "read-paths",
      "write-paths",
      "commit-paths",
      "commit-origins",
      "resources",
      "from-run",
    ],
    ["schema", "enable-models", "disable-models", "scripts", "no-scripts", "screenshots", "no-screenshots"],
  )
  const [op, target, arg] = p
  const options = Object.keys(v).filter((k) => k !== "json")
  const journey = command === "journey"
  if (v.schema) {
    if (options.length !== 1 || p.length > 1 || (op && op !== "add" && (journey || op !== "update")))
      throw new InputError("Use --schema with add or env update, without inputs.")
    return schema(journey ? journeyInput : op === "update" ? environmentSettings : environmentInput)
  }
  init()
  if (journey) {
    if (op === "list" && target && p.length === 2 && !options.length) {
      const { env } = resolve(key.parse(target))
      return describe(env).checks.filter(({ id }) => env.journeys.includes(id))
    }
    if (op === "show" && target && arg && p.length === 3 && !options.length) {
      const { env } = resolve(key.parse(target))
      const check = env.checks.find((c) => c.id === arg && env.journeys.includes(c.id))
      if (!check) throw new InputError("Choose a journey from qa journey list ENV.")
      return check
    }
    if (op === "add" && p.length === 3 && v.file && options.length === 1)
      return addJourney({ target, name: arg, journey: objectInput(v.file) })
    throw new InputError("Use journey list ENV or journey add ENV NAME --file FILE.")
  }
  if (op === "list" && p.length === 1 && !options.length) return environments().map(overview)
  if (op === "show" && p.length === 2 && !options.length) return describe(resolve(key.parse(target)).env)
  if (!target || (op !== "add" && op !== "update") || p.length > (op === "add" ? 3 : 2))
    throw new InputError(
      "Use env list, env show NAME, env add NAME URL or env update NAME. See qa env --help.",
    )
  const fields: Record<string, unknown> = v.file !== undefined ? { ...objectInput(v.file) } : {}
  if (Object.hasOwn(fields, "name")) throw new InputError("Supply the environment name on the command line.")
  if (op === "update" && Object.hasOwn(fields, "url"))
    throw new InputError(
      "Create a new environment for a different URL. Sign-ins and permissions stay with their site.",
    )
  if (v["enable-models"] && v["disable-models"]) throw new InputError("Choose one model permission.")
  if (v.scripts && v["no-scripts"]) throw new InputError("Choose one script setting.")
  if (v.screenshots && v["no-screenshots"]) throw new InputError("Choose one screenshot setting.")
  if (v["from-run"] !== undefined) {
    if (op !== "add" || arg || Object.hasOwn(fields, "url"))
      throw new InputError("Use env add NAME --from-run ID instead of providing a URL.")
    const { plan } = getRun(runId(v["from-run"]))
    if (!httpUrl.safeParse(plan.target).success)
      throw new InputError("Choose a run started from a pasted URL.")
    // Only copy display settings from the result. No temporary access,
    // agent permissions, login, fixture values or recorded steps follow it.
    fields.url = plan.target
    if (!v.widths && !("widths" in fields) && plan.widths.length) fields.widths = plan.widths
    if (!v.locale && !("locale" in fields)) fields.locale = plan.locale
    if (!v.timezone && !("timezone" in fields)) fields.timezone = plan.timezone
  }
  const flags = {
    url: arg,
    description: v.description,
    locale: v.locale,
    timezone: v.timezone,
    ready: v.ready,
    widths: v.widths === undefined ? undefined : csv(v.widths).map(Number),
    readPaths: v["read-paths"] === undefined ? undefined : csv(v["read-paths"]),
    agentWritePaths: v["write-paths"] === undefined ? undefined : csv(v["write-paths"]),
    agentCommitPaths: v["commit-paths"] === undefined ? undefined : csv(v["commit-paths"]),
    commitOrigins: v["commit-origins"] === undefined ? undefined : csv(v["commit-origins"]),
    resources: v.resources === undefined ? undefined : csv(v.resources),
    allowModels: v["enable-models"] ? true : v["disable-models"] ? false : undefined,
    allowScripts: v.scripts ? true : v["no-scripts"] ? false : undefined,
    screenshots: v.screenshots ? true : v["no-screenshots"] ? false : undefined,
  }
  for (const [k, value] of Object.entries(flags)) {
    if (value === undefined) continue
    if (Object.hasOwn(fields, k)) throw new InputError("Supply " + k + " only once.")
    fields[k] = value
  }
  if (op === "add" && !fields.url) throw new InputError("Use env add NAME URL or supply url in --file.")
  const save = op === "add" ? newEnvironment : updateEnvironment
  return save({ ...fields, name: target })
}
