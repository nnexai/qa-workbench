import { z } from "zod"
import { config, configPath, saveConfig, withLocalEdit } from "./local.ts"
import { InputError, httpUrl, key, profileSchema, recipeSchema, widths } from "./model.ts"
import { environments } from "./plan.ts"

// Both interfaces edit the same allowlist. Neither accepts executable helpers,
// credentials, local paths or a replacement URL for an existing account.
export const environmentSettings = z.strictObject({
  description: z.string().max(200).optional(),
  widths: widths.optional(),
  locale: z.string().optional(),
  timezone: z.string().optional(),
  ready: z.string().optional(),
  allowModels: z.boolean().optional(),
  allowScripts: z.boolean().optional(),
  resources: z
    .array(
      httpUrl.refine(
        (s) => URL.canParse(s) && new URL(s).origin === s,
        "Enter an exact resource origin without a path or trailing slash.",
      ),
    )
    .max(12)
    .optional(),
  readPaths: profileSchema.shape.readPaths,
  agentWritePaths: profileSchema.shape.agentWritePaths,
  agentCommitPaths: profileSchema.shape.agentCommitPaths,
  commitOrigins: profileSchema.shape.commitOrigins,
  screenshots: z.boolean().optional(),
})
export const environmentInput = environmentSettings.extend({
  url: httpUrl.describe("Application URL without credentials or sign-in parameters."),
})
const permissionSettings = environmentSettings.pick({
  allowModels: true,
  allowScripts: true,
  resources: true,
  readPaths: true,
  agentWritePaths: true,
  agentCommitPaths: true,
  commitOrigins: true,
  screenshots: true,
})

function validate(input: unknown) {
  const env = profileSchema.parse(input)
  try {
    new Intl.DateTimeFormat(env.locale, { timeZone: env.timezone }).format()
  } catch {
    throw new InputError("Check the locale and time zone.")
  }
  return env
}

export function newEnvironment(raw: unknown) {
  const { name, ...input } = environmentInput.extend({ name: key }).parse(raw)
  return withLocalEdit(configPath, "environments", () => {
    const c = config()
    if (environments(c).some((e) => e.name === name)) throw new InputError("That name is already in use.")
    c.environments[name] = validate(input)
    saveConfig(c)
    return { name }
  })
}

export function updateEnvironment(raw: unknown) {
  const { name, ...updates } = environmentSettings.extend({ name: key }).parse(raw)
  if (!Object.keys(updates).length) throw new InputError("Choose at least one setting to update.")
  return withLocalEdit(configPath, "environments", () => {
    const c = config()
    if (!Object.hasOwn(c.environments, name)) throw new InputError("Choose a local environment.")
    c.environments[name] = validate({ ...c.environments[name], ...updates })
    saveConfig(c)
    return { name }
  })
}

export function permissions(raw: unknown) {
  return updateEnvironment(permissionSettings.extend({ name: key }).parse(raw))
}

// Derive the declarative subset from the same shapes used by the runner.
// Final validation also checks checkpoint IDs, effects and operands.
export const journeyInput = z.strictObject({
  title: recipeSchema.shape.title,
  keywords: recipeSchema.shape.keywords,
  effect: recipeSchema.shape.effect,
  steps: recipeSchema.shape.steps.unwrap(),
  fixture: recipeSchema.shape.fixture,
  widths: recipeSchema.shape.widths,
  instructions: recipeSchema.shape.instructions,
})
export function addJourney(raw: unknown) {
  const { target, name, journey } = z
    .strictObject({ target: key, name: key, journey: journeyInput })
    .parse(raw)
  return withLocalEdit(configPath, "journeys", () => {
    const c = config()
    const profile = c.environments[target]
    if (!profile?.url) throw new InputError("Choose a saved browser environment.")
    if (name in profile.recipes) throw new InputError("That journey already exists.")
    profile.recipes[name] = recipeSchema.parse(journey)
    environments(c)
    saveConfig(c)
    return { name }
  })
}
