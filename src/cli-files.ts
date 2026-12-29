import { closeSync, constants, fstatSync, openSync, readFileSync, writeFileSync } from "node:fs"
import { resolve } from "node:path"
import { InputError } from "./model.ts"

export function saveFile(id: string, dest: string, bytes: Buffer) {
  const path = resolve(dest)
  try {
    writeFileSync(path, bytes, { flag: "wx", mode: 0o600 })
  } catch {
    throw new InputError("Choose a new, writable destination.")
  }
  return { id, path, bytes: bytes.length }
}

export function localFile(path: string, limit: number) {
  let fd: number | undefined
  try {
    fd = openSync(path, constants.O_RDONLY | constants.O_NONBLOCK | constants.O_NOFOLLOW)
    const stats = fstatSync(fd)
    if (!stats.isFile() || stats.size > limit) throw new Error()
    return readFileSync(fd)
  } catch {
    throw new InputError("Choose a regular file of at most " + limit / 1024 ** 2 + " MiB.")
  } finally {
    if (fd !== undefined) closeSync(fd)
  }
}
