import type { Artifact, Attempt, Work } from "./types.ts"

export type Pairing = "reference" | "confirmation"
export type Pair<T extends Artifact> = {
  check: string
  name: string
  against: Pairing
  left?: T
  right?: T
  status: "same" | "changed" | "left-only" | "right-only"
}

// Keep full names (including subdirectories) and check IDs. Position,
// extension and matching basenames alone do not identify a screenshot.
export function pairFiles<T extends Artifact>(
  check: string,
  attempts: { kind: Attempt["kind"]; artifacts: T[] }[],
): Pair<T>[] {
  const index = (kind: Attempt["kind"]) => {
    const attempt = attempts.find((a) => a.kind === kind)
    if (!attempt) return
    const map = new Map<string, T>()
    for (const f of attempt.artifacts) {
      if (f.name.endsWith(".log")) continue
      if (map.has(f.name)) return
      map.set(f.name, f)
    }
    return map
  }
  const main = index("candidate")
  const pairs: Pair<T>[] = []
  if (!main) return pairs
  for (const against of ["reference", "confirmation"] as const) {
    const other = index(against)
    if (!other) continue
    for (const name of new Set([...main.keys(), ...other.keys()])) {
      const left = (against === "reference" ? other : main).get(name)
      const right = (against === "reference" ? main : other).get(name)
      const status = !left
        ? "right-only"
        : !right
          ? "left-only"
          : left.sha256 === right.sha256 && left.size === right.size
            ? "same"
            : "changed"
      pairs.push({ check, name, against, left, right, status })
    }
  }
  return pairs
}

export function sides(against: Pairing, patch: boolean, control: boolean) {
  const original = control ? "Clean copy" : patch ? "Original commit" : "Reference"
  const tested = control ? "Deliberate fault" : patch ? "With patch" : "Candidate"
  return against === "reference" ? ([original, tested] as const) : (["First run", "Confirmation"] as const)
}

export type LocatedFile = Artifact & { index: number; kind: Attempt["kind"] }
export type FilePair = Pair<LocatedFile>

export function comparisons(w: Work) {
  if (!w.ended || w.integrity || w.stopped) return []
  const ranked = w.results.flatMap((r) => {
    const cases = w.plan.checks.find((c) => c.id === r.id)?.cases
    const failed = new Set(
      r.attempts.flatMap((a) => a.tests?.cases?.filter((t) => t.outcome === "fail").map((t) => t.id) ?? []),
    )
    const relevant = new Set(cases?.filter((c) => failed.has(c.id)).flatMap((c) => c.artifacts ?? []))
    const files = r.attempts.map(({ kind, artifacts }) => ({
      kind,
      artifacts: artifacts.map((f, index) => ({ ...f, index, kind })),
    }))
    return pairFiles(r.id, files).map((pair) => {
      const priority =
        (pair.status === "same" ? 100 : 0) +
        (relevant.has(pair.name) ? 0 : r.outcome === "fail" || r.comparison === "improved" ? 10 : 20) +
        (pair.status === "changed" ? 0 : 4) +
        (pair.name.endsWith(".png") ? 0 : 1)
      return { pair, priority }
    })
  })
  return ranked.sort((a, b) => a.priority - b.priority).map((r) => r.pair)
}
