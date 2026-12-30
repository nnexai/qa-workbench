import { z } from "zod"
import { caseHistory, withDefinitions } from "./case-history.ts"
import { collections } from "./collections.ts"
import { config, configPath, saveConfig, withLocalEdit } from "./local.ts"
import { modelsSchema, roleSchema, type Catalog, type Config } from "./model.ts"
import { hasPi, piDefault } from "./pi.ts"
import { environments, sampleRequest } from "./plan.ts"
import { active, history } from "./run.ts"
import { runtimes } from "./scratch.ts"

export function modelSettings(c = config(), pi = hasPi()) {
  const piModel = pi ? piDefault() : undefined
  return {
    models: c.models,
    runnerModel: c.runnerModel,
    piModel,
    defaultModel: pi ? (c.runnerModel ?? piModel) : undefined,
    pi,
    runtimes: runtimes(),
  }
}
export const modelInput = z.strictObject({
  models: modelsSchema,
  runnerModel: roleSchema.shape.model.nullable(),
})

export function setModels(input: unknown | ((c: Config) => unknown)) {
  return withLocalEdit(configPath, "model settings", () => {
    const c = config()
    const raw = typeof input === "function" ? input(c) : input
    if (raw && typeof raw === "object" && "models" in raw) {
      const settings = modelInput.parse(raw)
      c.runnerModel = settings.runnerModel ?? undefined
      c.models = settings.models
    } else c.models = modelsSchema.parse(raw)
    saveConfig(c)
    return c.models
  })
}

// The browser and offline CLI use the same public projection. In particular,
// saved scripts, login snapshots and values in environment data stay private.
export function catalog(planning?: Catalog["planning"], pi = hasPi()): Catalog {
  const c = config()
  const runs = history()
  const saved = caseHistory(runs)
  return {
    ...modelSettings(c, pi),
    environments: environments(c),
    cases: saved.cases,
    unavailableCases: saved.unavailable,
    collections: collections().map((group) => ({ ...group, status: saved.status(group) })),
    planning,
    runs: withDefinitions(runs),
    active: active(),
    exampleRequest: sampleRequest,
  }
}
