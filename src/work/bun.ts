import { lstatSync, readFileSync, readdirSync, realpathSync } from "node:fs"
import { join, resolve } from "node:path"
import { isDeepStrictEqual } from "node:util"
import { z } from "zod"
import { InputError } from "../model.ts"

const specs = z.record(z.string(), z.string()).default({})
const dependencies = z.object({
  dependencies: specs,
  devDependencies: specs,
  optionalDependencies: specs,
  peerDependencies: specs,
  optionalPeers: z.array(z.string()).default([]),
})
const lockfile = z.object({
  lockfileVersion: z.literal(1),
  workspaces: z.record(z.string(), dependencies),
  overrides: specs,
  packages: z.record(z.string(), z.tuple([z.string(), z.string(), dependencies]).rest(z.unknown())),
})

function read(file: string) {
  const stat = lstatSync(file)
  if (!stat.isFile() || stat.size > 8 * 1024 * 1024) throw new Error()
  return readFileSync(file, "utf8")
}

// Verify package identities for a single hoisted Bun install. The lockfile's
// tarball hashes cannot authenticate files already unpacked on this machine.
export function checkBunInstall(tree: string, local: string) {
  try {
    if (realpathSync(tree) !== resolve(tree) || realpathSync(local) !== resolve(local)) throw new Error()
    // Bun emits JSON with trailing commas. Leave commas inside quoted strings alone.
    let quoted = false
    const text = read(join(tree, "bun.lock")).replace(/\\.|"|,(?=\s*[}\]])/g, (token) => {
      if (token === '"') quoted = !quoted
      return token === "," && !quoted ? "" : token
    })
    const lock = lockfile.parse(JSON.parse(text))
    const root = lock.workspaces[""]
    const manifest = JSON.parse(read(join(tree, "package.json")))
    if (
      !root ||
      Object.keys(lock.workspaces).length !== 1 ||
      !isDeepStrictEqual(dependencies.parse(manifest), root) ||
      !isDeepStrictEqual(manifest.overrides ?? {}, lock.overrides)
    )
      throw new Error()

    // Construct paths only from real directory entries, never from lockfile keys.
    const parents = new Map<string, string>()
    function scan(dir: string, parent: string, scope = "") {
      if (!lstatSync(dir).isDirectory()) throw new Error()
      for (const entry of readdirSync(dir, { withFileTypes: true })) {
        if (entry.name.startsWith(".")) continue
        if (!entry.isDirectory()) throw new Error()
        const path = join(dir, entry.name)
        if (!scope && entry.name.startsWith("@")) {
          scan(path, parent, entry.name + "/")
          continue
        }
        const key = parent + scope + entry.name
        const { name, version } = JSON.parse(read(join(path, "package.json")))
        if (typeof name !== "string" || typeof version !== "string" || !name || !version) throw new Error()
        if (lock.packages[key]?.[0] !== name + "@" + version) throw new Error()
        parents.set(key + "/", parent)
        const nested = join(path, "node_modules")
        if (lstatSync(nested, { throwIfNoEntry: false })) scan(nested, key + "/")
      }
    }
    scan(local, "")

    // Resolve required edges at their nearest locked location. This permits
    // omitted platform packages and dependencies reachable only through them.
    for (const prefix of ["", ...parents.keys()]) {
      const meta = prefix ? lock.packages[prefix.slice(0, -1)]![2] : root
      const required = { ...meta.dependencies, ...(prefix ? {} : meta.devDependencies) }
      for (const [peer, version] of Object.entries(meta.peerDependencies))
        if (!meta.optionalPeers.includes(peer)) required[peer] = version
      for (const name of Object.keys(required)) {
        let at = prefix
        while (at && !Object.hasOwn(lock.packages, at + name)) at = parents.get(at)!
        if (!parents.has(at + name + "/")) throw new Error()
      }
    }
  } catch {
    throw new InputError("Install dependencies matching the committed bun.lock in a single hoisted project.")
  }
}
