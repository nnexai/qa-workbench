import type { ChangeSummary } from "./change-types.ts"

export function changeLabel(c: ChangeSummary) {
  const tests = c.tests.selected.count + c.tests.partial.count + c.tests.outside.count
  return (
    c.files +
    (c.files === 1 ? " changed file" : " changed files") +
    (c.base
      ? " since " + c.base.slice(0, 10)
      : c.from === "snapshot"
        ? " against an empty tree"
        : " in the initial commit") +
    (tests ? " · " + c.tests.selected.count + " of " + tests + " changed test files selected in full" : "")
  )
}
export function changeNotes(c: ChangeSummary, priority?: "review") {
  const list = (group: ChangeSummary["tests"]["selected"]) =>
    group.examples.join(", ") +
    (group.count > group.examples.length ? " and " + (group.count - group.examples.length) + " more" : "")
  const added = c.added.map((g) => "Added " + g.check + " for " + list(g.files) + ".")
  const review = [
    ...(c.tests.outside.count
      ? ["Changed tests outside the selected checks · " + list(c.tests.outside)]
      : []),
    ...(c.tests.partial.count ? ["Only part of each test file is selected · " + list(c.tests.partial)] : []),
    ...(c.tests.removed.count ? ["Removed or moved tests · " + list(c.tests.removed)] : []),
    ...c.attention.map((g) => g.reason + (g.files.count ? " · " + list(g.files) : "")),
  ]
  return priority === "review" ? [...review, ...added] : [...added, ...review]
}
