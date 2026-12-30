import { posix } from "node:path"
import { InputError, key } from "../model.ts"
import { changedFiles } from "./git.ts"

function unsupported(reason: string): never {
  throw new InputError(reason + " Use --file PROFILE.json to supply a reviewed Python test command.")
}

// Native unittest discovery enters a subdirectory only through __init__.py.
// Group files by the directory where that package chain stops. Separate
// commands keep same-named modules in different roots independent.
export function unittestChecks(root: string, tree: string) {
  let files: Set<string>
  try {
    files = new Set(changedFiles(root, tree).map((f) => f.path))
  } catch {
    unsupported("Automatic Python discovery needs a readable Git tree of up to 4,096 files.")
  }
  const starts = new Set<string>()
  for (const file of files) {
    const name = posix.basename(file)
    if (!name.startsWith("test") || !name.endsWith(".py")) continue
    if (!/^test\w*\.py$/.test(name)) unsupported("Use simple module names for Python test files.")
    let dir = posix.dirname(file)
    while (dir !== "." && files.has(dir + "/__init__.py")) dir = posix.dirname(dir)
    if (dir !== "." && !/^tests?(?:\/[\w-]+)*$/.test(dir))
      unsupported(
        "Automatic unittest discovery covers the root, Python packages and directories under test/ or tests/.",
      )
    starts.add(dir)
    if (starts.size > 8) unsupported("Automatic Python discovery supports up to eight test directories.")
  }
  if (!starts.size) unsupported("The selected Git tree has no unittest files matching test*.py.")
  const used = new Set<string>()
  return [...starts].sort().map((dir) => {
    const multi = starts.size > 1
    const label = dir === "." ? "root" : dir
    const id = multi ? "python-" + label.toLowerCase().replace(/[_/]/g, "-") : "test"
    if (!key.safeParse(id).success || used.has(id))
      unsupported("The Python discovery directories need distinct short check names.")
    used.add(id)
    return {
      id,
      title: "Python unittest only" + (multi ? " · " + label : ""),
      report: "unittest" as const,
      command: ["python3", "-B", "-m", "unittest", "discover", "-v", ...(dir === "." ? [] : ["-s", dir])],
    }
  })
}
