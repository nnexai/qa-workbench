import type { Plan } from "./model.ts"

export const smokeGoal = "Page smoke test"
// Results are listed by goal. Name the page there, so a run of another page on
// the same website is never mistaken for one of its start page.
export const pageSmokeGoal = (path: string) => smokeGoal + " of " + path
export const namesPath = (goal: string, path: string) => (" " + goal + " ").includes(" " + path + " ")
export const responseGoal = "The target URL returns HTTP 200."
export const smokeDescription = (s: string) => /^(?:quick )?(?:page )?smoke(?: test)?[.!]?$/i.test(s.trim())

// Treating a checklist's generated labels as explicit assertions would lose
// any unsupported items the next time this description is planned.
export function editableRequest({ request, visibilityChecklist }: Plan) {
  return visibilityChecklist ? { ...request, assertions: undefined } : request
}

// Keep this parsing small and identical for the web app and CLI. Infer a
// protocol only for unambiguous addresses. Never turn prose into a hostname.
export function address(token: string) {
  const name = token.trim()
  if (/^(?:localhost|127\.0\.0\.1|\[::1\])(?::\d+)?(?:[/?#]\S*)?$/i.test(name)) return "http://" + name
  if (/^(?:[a-z\d-]+\.)+[a-z]{2,}(?::\d+)?(?:[/?#]\S*)?$/i.test(name)) return "https://" + name
  return name
}
export function splitRequest(value: string) {
  const match = value.trim().match(/^(?:test\s+)?(\S+)(?:\s+(?:for\s+)?([\s\S]+))?$/i)
  const target = address(match?.[1] ?? "")
  const goal = match?.[2]?.trim() ?? ""
  return { target, goal: goal.toLowerCase() === "for" ? "" : goal }
}
export const isAddress = (s: string) => /^https?:\/\//i.test(s)
