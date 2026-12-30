import { posix } from "node:path"
import { changeSummary, type ChangeRules, type ChangeSummary } from "./change-types.ts"
import { changeBase, changedFiles, containsFile } from "./git.ts"
import type { Order, Project } from "./types.ts"

type Files = ReturnType<typeof changedFiles>
type Suite = ChangeRules["suites"][number]
function matches(file: string, patterns?: string[]) {
  return patterns?.some((p) => (p.includes("*") ? posix.matchesGlob(file, p) : file === p)) ?? false
}
function sample(files: string[]) {
  return { count: files.length, examples: files.slice(0, 8) }
}

// This is a selection aid, never an assignment of evidence to a requirement.
// A test path can only be listed if the installed recipe declares it.
export function matchChanges(
  rules: ChangeRules | undefined,
  selected: ReadonlySet<string>,
  files: Files,
  exists: (name: string) => boolean = () => true,
) {
  const attention: ChangeSummary["attention"] = []
  const added: ChangeSummary["added"] = []
  const all = files.map((f) => f.path)
  const removed: string[] = [],
    tests: string[] = []
  for (const f of files)
    if (matches(f.path, rules?.tests)) {
      ;(f.removed ? removed : tests).push(f.path)
    }
  const suites = rules?.suites ?? []
  const testNames = new Set(tests)
  const requested = suites.filter((s) => selected.has(s.check))
  const listed = (set: Suite[], path: string) => set.some((s) => matches(path, s.tests))
  const extra: Suite[] = []
  for (const rule of suites) {
    if (selected.has(rule.check)) continue
    const hits = all.filter(
      (f) =>
        matches(f, rule.when) ||
        (testNames.has(f) && !listed(requested, f) && (matches(f, rule.tests) || matches(f, rule.partial))),
    )
    if (!hits.length) continue
    const absent = rule.requires?.find((file) => !exists(file))
    if (absent) {
      attention.push({ reason: "Cannot add " + rule.check + " without " + absent + ".", files: sample(hits) })
      continue
    }
    added.push({ check: rule.check, files: sample(hits) })
    extra.push(rule)
  }
  if (!rules && all.length)
    attention.push({
      reason: "This profile does not declare how changed files relate to its checks.",
      files: sample(all),
    })
  for (const item of rules?.attention ?? []) {
    const hits = all.filter((f) => matches(f, item.when))
    if (hits.length) attention.push({ reason: item.reason, files: sample(hits) })
  }
  const chosen = [...requested, ...extra]
  const included: string[] = [],
    partial: string[] = [],
    outside: string[] = []
  for (const file of tests) {
    if (listed(chosen, file)) included.push(file)
    else if (chosen.some((s) => matches(file, s.partial))) partial.push(file)
    else outside.push(file)
  }
  return {
    files: files.length,
    added,
    tests: {
      selected: sample(included),
      partial: sample(partial),
      outside: sample(outside),
      removed: sample(removed),
    },
    attention,
    review: !!(attention.length || partial.length || outside.length || removed.length),
  }
}

export function inspectChanges(
  p: Project,
  order: Order,
  selected: ReadonlySet<string>,
  commit: string,
  reference?: string,
  patch?: { root: string; tree: string },
): ChangeSummary {
  const root = patch?.root ?? p.root
  const tree = patch?.tree ?? commit
  const base = patch
    ? commit
    : order.since === ":empty"
      ? undefined
      : order.since
        ? changeBase(root, commit, order.since)
        : (reference ?? changeBase(root, commit))
  const from = patch
    ? "patch"
    : order.since === ":empty"
      ? "snapshot"
      : order.since
        ? "since"
        : reference
          ? "reference"
          : base
            ? "parent"
            : "initial"
  const files = changedFiles(root, tree, base)
  return changeSummary.parse({
    from,
    base,
    ...matchChanges(p.profile.changes, selected, files, (file) => containsFile(root, tree, file)),
  })
}
