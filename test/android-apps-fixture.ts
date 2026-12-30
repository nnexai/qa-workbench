import "./support.ts"
import { existsSync, mkdirSync, readdirSync, rmSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { androidList, build, configFile, type Definition } from "../src/android/registry.ts"
import { configDir, dataDir, init, write } from "../src/local.ts"
import { phonesRun } from "./phone-suite-fixture.ts"
import type { Mark } from "./phone-diff-fixture.ts"
import { hash } from "../src/work/projects.ts"

init()
const registry = join(configDir, "android")
const builds = join(dataDir, "android", "builds")
export const timekeeper = "com.example.timekeeper"
type Options = { bytes?: string; version?: string; steps?: number; id?: string; title?: string; guest?: Definition["guest"] }

// A registration that the CLI has already verified. No SDK or phone is needed.
export function register(name: string, options: Options = {}) {
  const { bytes = "build one", version = "0.1.0", steps = 5, id = timekeeper, title = "Check " + name, guest } = options
  const app: Definition = {
    name,
    info: { package: id, version, activity: id + ".Main", sha256: hash(bytes), size: bytes.length },
    journey: {
      title, package: id,
      steps: Array.from({ length: steps }, (_, i) => ({ action: "visible" as const, label: "Screen " + (i + 1) })),
    },
    ...(guest && { guest }),
  }
  mkdirSync(registry, { recursive: true, mode: 0o700 })
  mkdirSync(builds, { recursive: true, mode: 0o700 })
  writeFileSync(build(app), bytes, { mode: 0o600 })
  write(configFile(name), app)
}
export const damage = (name: string) => writeFileSync(configFile(name), "{")
export function clear() {
  for (const dir of [registry, builds]) if (existsSync(dir)) for (const file of readdirSync(dir)) rmSync(join(dir, file))
}
const passes = (n: number): Mark[] => Array(n).fill("pass")

// One report on the builds that are registered at this moment. Give the number
// of passed steps to stop earlier with a failure, or false for a blocked one.
export function check(runs: Record<string, number | true | false>) {
  const { journeys } = androidList()
  return phonesRun(Object.entries(runs).map(([name, passed]) => {
    if (passed === false) return { name }
    const app = journeys.find((j) => j.name === name)!
    return { name, app, marks: passed === true ? passes(app.steps.length) : [...passes(passed), "fail" as const] }
  })).result
}
