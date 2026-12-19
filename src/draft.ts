import { acceptanceItems } from "./criteria.ts"
import type { Request, Row, Run } from "./model.ts"
import { smokeDescription } from "./request.ts"

// A suggestion is an editable draft, never a replay instruction. Copy only
// the expected outcome, with no observations, advice, page text or scripts.
// Require a fresh plan, account selection and any one-use permissions.
export function findingDraft(run: Run, row: Row): Request | undefined {
  const { plan } = run
  const smoke = row.check === "smoke" && smokeDescription(plan.goal)
  if (
    !run.ended ||
    row.width === undefined ||
    run.verdict === "cancelled" ||
    plan.effect === "commit" ||
    (!row.quality && !smoke) ||
    !["review", "fail"].includes(row.status) ||
    row.source === "completion" ||
    row.id === "restricted" ||
    row.id === "unreached"
  )
    return

  const expected = row.expected.replace(/\s+/g, " ").trim()
  if (!expected) return
  const brief = smoke
    ? "Check the opening page without activating controls or submitting forms."
    : plan.goal.trim()
  const items = acceptanceItems(brief)
  const heading = items.length ? "Additional acceptance criterion" : "Acceptance criteria"
  const base = brief + "\n\n" + heading + "\n- "
  // A conditional sentence or markdown prefix should still produce one
  // explicit obligation, even when it would normally be interpreted as setup.
  const clause =
    acceptanceItems("Acceptance criteria\n- " + expected)[0] === expected
      ? expected
      : "Verify this outcome. " + expected
  if (items.includes(clause) || base.length + clause.length > 12000) return
  return {
    target: plan.target,
    goal: base + clause,
    widths: [row.width],
    screenshots: plan.screenshots,
    ...(plan.scripts === false ? { scripts: false } : {}),
  }
}
