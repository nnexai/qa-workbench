import { register } from "./android-apps-fixture.ts"
import { temp } from "./support.ts"
import { apk, simulatedPhone } from "./phone-suite-fixture.ts"
import assert from "node:assert/strict"
import { existsSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { doctor } from "../src/android/driver.ts"
import { bindGuest } from "../src/android/backend.ts"
import { androidList } from "../src/android/registry.ts"
import { configDir, dataDir, saveConfig } from "../src/local.ts"
import { configSchema } from "../src/model.ts"

// Scripts stand in for the SDK. The server, sandbox, registry and switch are
// real and no phone starts. An APK that says so is unsigned or slow to read.
simulatedPhone()
export const shared = process.env.TMPDIR
process.env.TMPDIR = temp
const tools = join(process.env.ANDROID_HOME!, "build-tools/35.0.0")
writeFileSync(join(tools, "apksigner"), '#!/bin/sh\n! head -c 4000 "$2" | grep -q unsigned\n', { mode: 0o755 })
writeFileSync(join(tools, "aapt2"), "#!/bin/sh\ncase $(head -c 4000 /app.apk) in *slowly*) sleep 14;; *briefly*) sleep 1;; esac\nhead -c 4000 /app.apk\n", { mode: 0o755 })
export const ready = { timeout: 60_000, skip: !(await doctor()).ok && "No private namespace or KVM device on this machine." }

export const notes = "org.qa.notes"
export const bytes = (version: string, extra = "", id = notes) => readFileSync(apk(version, "", id), "utf8") + extra
export const journey = (name: string, version: string, extra = "", options: Parameters<typeof register>[1] = {}) =>
  register(name, { bytes: bytes(version, extra, options.id), version, id: notes, steps: 2, ...options })

const registry = join(configDir, "android")
const files = (dir: string) => (existsSync(dir) ? readdirSync(dir).sort() : [])
/** Every registration and private build, with its content, and unfinished updates. */
export const stored = () => [registry, join(dataDir, "android", "builds"), join(dataDir, "android", "updates")]
  .flatMap((dir) => files(dir).map((file) => [file, statSync(join(dir, file)).isFile() ? readFileSync(join(dir, file), "utf8") : "folder"]))
export const scratch = () => files(temp).filter((name) => name.startsWith("qa-apk-"))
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
