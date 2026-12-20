import {
  existsSync,
  mkdirSync,
  rmSync,
  linkSync,
  readFileSync,
  readdirSync,
  renameSync,
  writeFileSync,
  unlinkSync,
} from "node:fs"
import { homedir } from "node:os"
import { z } from "zod"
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
export const skillDir = join(configDir, "skills")
export const moduleDir = join(configDir, "recipes")
export const adapterDir = join(configDir, "adapters")
export const authDir = join(configDir, "accounts")
export const runDir = join(dataDir, "runs")
export function init() {
  for (const dir of [configDir, dataDir, caseDir, skillDir, moduleDir, adapterDir, authDir, runDir])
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
// The CLI and web server can share a workspace. Serialize read-modify-write,
// publish by rename, and recover the guard when a previous process exited.
export function withLocalEdit<T>(file: string, category: string, fn: () => T, busy?: () => T): T {
  const temp = join(dataDir, "edit-" + randomUUID() + ".json")
  const lock = file + ".lock"
  write(temp, { pid: process.pid })
  try {
    if (existsSync(lock)) {
      try {
        process.kill(read(lock).pid, 0)
      } catch (e) {
        if ((e as NodeJS.ErrnoException).code === "ESRCH") rmSync(lock, { force: true })
      }
    }
    try {
      linkSync(temp, lock)
    } catch (e) {
      if (busy && (e as NodeJS.ErrnoException).code === "EEXIST") return busy()
      throw new InputError("Another process is updating " + category + ". Try again.")
    }
    try {
      return fn()
    } finally {
      rmSync(lock, { force: true })
    }
  } finally {
    rmSync(temp, { force: true })
  }
}
export function config(): Config {
  return configSchema.parse(existsSync(configPath) ? read(configPath) : {})
}
export function saveConfig(next: Config) {
  write(configPath, configSchema.parse(next))
}
const savedSchema = z.strictObject({
  name: key,
  request: requestSchema,
  revision: z.string().min(1),
  updated: z.iso.datetime(),
  prepared: z.record(z.string(), z.string()).optional(),
  requiresCommit: z.literal(true).optional(),
})
export function hasCase(name: string) {
  return existsSync(join(caseDir, key.parse(name) + ".json"))
}
export function saveCase(
  name: string,
  request: unknown,
  revision: string,
  prepared?: Record<string, string>,
  requiresCommit?: boolean,
) {
  const file = join(caseDir, key.parse(name) + ".json")
  // Never overwrite an unreadable test with a plan from an older runner.
  if (existsSync(file)) loadCase(name)
  const entry: SavedCase = savedSchema.parse({
    name,
    request,
    revision,
    requiresCommit: requiresCommit || undefined,
    prepared,
    updated: new Date().toISOString(),
  })
  write(file, entry)
  return entry
}
export function loadCase(name: string): SavedCase {
  const file = join(caseDir, key.parse(name) + ".json")
  if (!existsSync(file)) throw new InputError("No saved test with that name.")
  try {
    const entry = savedSchema.parse(read(file))
    if (entry.name === name) return entry
  } catch {
    // Never echo malformed file contents or stored scripts in the UI.
  }
  throw new InputError(
    "The saved test “" + name + "” could not be read. Check the local file or update the runner.",
  )
}

// Browsing should survive a partially written or newer saved plan. Operations
// that need a complete index (e.g. finding uses of test data) stay strict.
export function caseInventory() {
  const available: SavedCase[] = [],
    unavailable: string[] = []
  for (const file of readdirSync(caseDir)
    .filter((f) => /^[a-z][a-z0-9-]{0,47}\.json$/.test(f))
    .sort()) {
    const name = file.slice(0, -5)
    try {
      available.push(loadCase(name))
    } catch {
      unavailable.push(name)
    }
  }
  available.sort((a, b) => b.updated.localeCompare(a.updated))
  return { available, unavailable }
}
export function cases(): SavedCase[] {
  const { available, unavailable } = caseInventory()
  if (unavailable.length)
    throw new InputError(
      "Could not check the saved tests that use this setup. Inspect " +
        unavailable.join(", ") +
        " in Saved tests.",
    )
  return available.map(({ prepared, ...item }) => item)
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
// Sidecar writers and deletion share a guard outside the run folder. A
// delayed review must never recreate a run that its owner has removed.
export function withRunEdit<T>(id: string, fn: (run: Run) => T): T {
  return withLocalEdit(runPath(id) + ".edit", "this run", () => fn(getRun(id)))
}
