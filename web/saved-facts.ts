import type { Catalog } from "../src/model.ts"
import { needsAttention, statuses } from "../src/history-view.ts"

export type SavedTest = Catalog["cases"][number]
export type Kind = "browser" | "api" | "model"

/** What a rerun uses. The rule matches what a deployment check would run. */
export function kindOf({ request: r }: Pick<SavedTest, "request">): Kind {
  if (r.agentPlan || r.usePi || r.checks?.includes("agent")) return "model"
  // A test without a plan has no widths yet, but it is still a web test.
  return r.responseOnly || (!r.widths?.length && r.probes?.length) ? "api" : "browser"
}
export function facts(t: Pick<SavedTest, "request">) {
  const widths = t.request.widths?.length ? " · " + t.request.widths.join(" / ") + " px" : ""
  return { api: "API · No browser", browser: "Browser" + widths, model: "Uses a model" + widths }[kindOf(t)]
}

/** Only current evidence keeps its verdict. Anything else says why it does not count. */
export function evidence({ latest, stale }: SavedTest) {
  if (!latest) return
  const { id, started, verdict, behavior, correction } = latest
  const outdated = correction ? "Expectation withdrawn" : stale ? "Earlier setup" : undefined
  return {
    id,
    started,
    mark: outdated ? ("cancelled" as const) : verdict,
    label: outdated ?? (verdict === "review" && behavior === "pass" ? "Quality findings" : statuses[verdict]),
    attention: !!outdated || needsAttention(verdict),
  }
}

/** The page that runs an app's tests together. Examples and Git projects have none. */
export function appLink({ environments }: Catalog, target: string, tests?: string[]) {
  const site = environments.find((e) => e.name === target)
  if (!site || site.builtin || site.localOnly) return
  return "#runs/deployment/" + target + (tests ? "/" + tests.join(",") : "")
}
