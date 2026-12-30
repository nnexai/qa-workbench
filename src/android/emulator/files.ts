import { accessSync, constants, lstatSync, mkdtempSync, readdirSync, realpathSync } from "node:fs"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"

// /tmp and /var are system aliases on macOS, including the default TMPDIR.
// Keep rejecting symlinked APKs, tools and evidence directories below them.
export function directPath(path: string) {
  const absolute = resolve(path)
  const canonical = realpathSync(absolute)
  return canonical === absolute || (process.platform === "darwin" &&
    /^\/(?:tmp|var)\//.test(absolute) && canonical === "/private" + absolute)
}

export function regular(path: string, executable = false) {
  try {
    if (!directPath(path) || !lstatSync(path).isFile()) return false
    accessSync(path, executable ? constants.X_OK : constants.R_OK)
    return true
  } catch {
    return false
  }
}

export function privateTemp(prefix: string) {
  // Native ADB and the emulator use short Unix socket names. The system
  // temp path supplied by macOS can itself be close to the byte limit.
  const base = process.platform === "darwin" ? "/tmp" : tmpdir()
  return mkdtempSync(join(realpathSync(base), prefix))
}

export function directories(path: string) {
  try {
    return readdirSync(path).sort().reverse().map((entry) => join(path, entry))
  } catch {
    return []
  }
}
