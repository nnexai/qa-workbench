import {
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  renameSync,
  writeFileSync,
  unlinkSync,
} from "node:fs"
import { homedir } from "node:os"
import { dirname, join, resolve } from "node:path"
import { randomUUID } from "node:crypto"
import {
  configSchema,
  InputError,
  key,
  requestSchema,
  type Config,
  type Run,
  type SavedCase,
} from "./model.ts"

export const root = resolve(import.meta.dirname, "..")
const home = process.env.QA_WORKBENCH_HOME
export const configDir = home
  ? resolve(home, "config")
  : join(process.env.XDG_CONFIG_HOME || join(homedir(), ".config"), "qa-workbench")
export const dataDir = home
  ? resolve(home, "data")
  : join(process.env.XDG_DATA_HOME || join(homedir(), ".local", "share"), "qa-workbench")
export const configPath = join(configDir, "workspace.json")
export const caseDir = join(configDir, "cases")
export const moduleDir = join(configDir, "recipes")
export const authDir = join(configDir, "accounts")
export const runDir = join(dataDir, "runs")
export function init() {
  for (const dir of [configDir, dataDir, caseDir, moduleDir, authDir, runDir])
    mkdirSync(dir, { recursive: true, mode: 0o700 })
}
export function read(file: string) {
  return JSON.parse(readFileSync(file, "utf8"))
}
export function write(file: string, obj: unknown) {
  mkdirSync(dirname(file), { recursive: true, mode: 0o700 })
  const temp = file + "." + randomUUID() + ".tmp"
  writeFileSync(temp, JSON.stringify(obj, null, 2) + "\n", { mode: 0o600, flag: "wx" })
  renameSync(temp, file)
}
export function config(): Config {
  return configSchema.parse(existsSync(configPath) ? read(configPath) : {})
}
export function saveConfig(next: Config) {
  write(configPath, configSchema.parse(next))
}
export function saveCase(
  name: string,
  request: unknown,
  revision: string,
  prepared?: Record<string, string>,
  requiresCommit?: boolean,
) {
  const file = join(caseDir, key.parse(name) + ".json")
  const entry: SavedCase = {
    name,
    request: requestSchema.parse(request),
    revision,
    requiresCommit: requiresCommit || undefined,
    prepared,
    updated: new Date().toISOString(),
  }
  write(file, entry)
  return entry
}
export function loadCase(name: string): SavedCase {
  const file = join(caseDir, key.parse(name) + ".json")
  if (!existsSync(file)) throw new InputError("No saved test with that name.")
  const data = read(file)
  return {
    name,
    request: requestSchema.parse(data.request),
    revision: String(data.revision),
    requiresCommit: data.requiresCommit === true ? true : undefined,
    prepared: data.prepared,
    updated: String(data.updated),
  }
}
export function cases(): SavedCase[] {
  return readdirSync(caseDir)
    .filter((f) => /^[a-z][a-z0-9-]*\.json$/.test(f))
    .map((f) => {
      const { prepared, ...item } = loadCase(f.slice(0, -5))
      return item
    })
    .sort((a, b) => b.updated.localeCompare(a.updated))
}
export function removeCase(name: string) {
  loadCase(name)
  unlinkSync(join(caseDir, name + ".json"))
}
export function runPath(id: string) {
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(id))
    throw new InputError("Invalid run ID.")
  return join(runDir, id)
}
export function getRun(id: string): Run {
  const file = join(runPath(id), "run.json")
  if (!existsSync(file)) throw new InputError("Run not found.")
  return read(file) as Run
}
