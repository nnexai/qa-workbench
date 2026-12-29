import { chmodSync, lstatSync, readdirSync, rmSync } from "node:fs"
import { join } from "node:path"

// Test tools sometimes leave read-only output trees. Call only for a
// workbench-owned directory after its sandbox has stopped. A linked file or
// directory may point outside that tree and must never be chmod'ed.
export function cleanDirectory(dir: string) {
  function remove() {
    rmSync(dir, { recursive: true, force: true })
  }
  try {
    remove()
  } catch (error) {
    if (!["EACCES", "EPERM"].includes((error as NodeJS.ErrnoException).code ?? "")) throw error
    const todo = [dir]
    while (todo.length) {
      const current = todo.pop()!
      const stat = lstatSync(current, { throwIfNoEntry: false })
      if (!stat?.isDirectory() || stat.uid !== process.getuid?.()) continue
      if ((stat.mode & 0o700) !== 0o700) chmodSync(current, 0o700)
      for (const entry of readdirSync(current, { withFileTypes: true }))
        if (entry.isDirectory()) todo.push(join(current, entry.name))
    }
    remove()
  }
}
