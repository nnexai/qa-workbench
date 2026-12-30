import type { Challenge } from "./challenge-types.ts"

export function challengeLabel(c: Challenge) {
  if (!c.faults.length) return "No deliberate faults are registered for these checks."
  return (
    c.faults.filter((f) => f.state === "caught").length +
    " of " +
    c.faults.length +
    " deliberate " +
    (c.faults.length === 1 ? "fault" : "faults") +
    " caught twice"
  )
}

export function uncovered(ids: string[]) {
  return ids.length ? "Checks without a deliberate fault · " + ids.join(", ") : ""
}
