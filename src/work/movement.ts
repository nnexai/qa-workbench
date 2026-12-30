import type { Attempt } from "./types.ts"

type Sample = Pick<Attempt, "kind" | "outcome" | "tests" | "issues">

// The aggregate failure digest can confirm a repeated failure, but cannot
// identify which individual examples changed sides. Require the complete
// pairs of full identity and display name. Never subtract two clipped lists.
function failures(a: Sample, suite: string, count: number) {
  const tests = a.tests
  if (
    !tests ||
    tests.namesHash !== suite ||
    tests.skipped ||
    tests.hookFailures ||
    a.issues?.length ||
    tests.failed + tests.passed !== count ||
    tests.failures.length !== tests.failed ||
    tests.failed !== (tests.failureIds?.length ?? 0)
  )
    return
  const pairs = new Map<string, string>()
  if (a.outcome === "pass" && tests.failed === 0) return pairs
  if (a.outcome !== "fail" || !tests.failed || !tests.failuresHash) return
  for (const [i, id] of tests.failureIds!.entries()) pairs.set(id, tests.failures[i]!)
  if (pairs.size === tests.failed) return pairs
}

export function testChanges(attempts: Sample[]) {
  const candidate = attempts[0]
  const reference = attempts.at(-1)
  const tests = candidate?.tests
  if (candidate?.kind !== "candidate" || reference?.kind !== "reference" || !tests?.namesHash) return
  const count = tests.passed + tests.failed
  const after = failures(candidate, tests.namesHash, count)
  const before = failures(reference, tests.namesHash, count)
  if (!before || !after || (!before.size && !after.size)) return
  if (after.size) {
    const repeat = attempts[1]
    if (
      attempts.length !== 3 ||
      repeat?.kind !== "confirmation" ||
      repeat.tests?.failuresHash !== tests.failuresHash
    )
      return
    const confirmed = failures(repeat, tests.namesHash, count)
    if (!confirmed || confirmed.size !== after.size || [...after.keys()].some((k) => !confirmed.has(k)))
      return
  } else if (attempts.length !== 2) return
  // Different suites can have identically labelled tests. Do not present
  // ambiguous display names as resolved or newly failing examples.
  const combined = new Map([...before, ...after])
  if (new Set(combined.values()).size !== combined.size) return
  return {
    nowPassing: [...before].filter(([k]) => !after.has(k)).map(([, name]) => name),
    stillFailing: [...after].filter(([k]) => before.has(k)).map(([, name]) => name),
    newFailures: [...after].filter(([k]) => !before.has(k)).map(([, name]) => name),
  }
}

export type TestChanges = NonNullable<ReturnType<typeof testChanges>>

export function changeGroups(changes?: TestChanges) {
  if (!changes) return []
  return [
    { label: "New failures", names: changes.newFailures },
    { label: "Still failing", names: changes.stillFailing },
    { label: "Now passing", names: changes.nowPassing },
  ].filter((g) => g.names.length)
}
