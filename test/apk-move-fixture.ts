import { register } from "./android-apps-fixture.ts"
import { apk } from "./phone-suite-fixture.ts"
import assert from "node:assert/strict"
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs"
import { join } from "node:path"
import { bindGuest } from "../src/android/backend.ts"
import { androidList } from "../src/android/registry.ts"
import { configDir, dataDir, saveConfig } from "../src/local.ts"
import { configSchema } from "../src/model.ts"

// The server, registry and switch are real too.
export { privatePaths, ready, scratch, shared } from "./apk-tools-fixture.ts"

export const notes = "org.qa.notes"
export const bytes = (version: string, extra = "", id = notes) => readFileSync(apk(version, "", id), "utf8") + extra
export const journey = (name: string, version: string, extra = "", options: Parameters<typeof register>[1] = {}) =>
  register(name, { bytes: bytes(version, extra, options.id), version, id: notes, steps: 2, ...options })

const registry = join(configDir, "android")
const files = (dir: string) => (existsSync(dir) ? readdirSync(dir).sort() : [])
/** Every registration and private build, with its content, and unfinished updates. */
export const stored = () => [registry, join(dataDir, "android", "builds"), join(dataDir, "android", "updates")]
  .flatMap((dir) => files(dir).map((file) => [file, statSync(join(dir, file)).isFile() ? readFileSync(join(dir, file), "utf8") : "folder"]))
export const versions = () => Object.fromEntries(androidList().journeys.map((j) => [j.name, j.version]))

export function site(path = "/version") {
  saveConfig(configSchema.parse({
    environments: {
      staging: { url: "http://127.0.0.1:9", sources: { version: { kind: "http", title: "Version", path, format: "json" } } },
    },
  }))
  return bindGuest({ environment: "staging", source: "version" })
}
export async function until(what: () => unknown) {
  for (let i = 0; i < 300; i++) {
    if (await what()) return
    await new Promise((r) => setTimeout(r, 25))
  }
  assert.fail("Timed out waiting for " + what)
}
