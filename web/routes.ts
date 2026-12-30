export const tabs = { apps: "Apps", results: "Results", tests: "Tests" }
export const workspace = {
  projects: ["Local projects", "Check Git changes against a request"],
  environments: ["Environment setup", "Sites, sign-in, data and permissions"],
  models: ["Model settings", "Models for planning, testing and review"],
} as const
export type Tab = keyof typeof tabs
export type Tool = keyof typeof workspace
export type Place = Tab | Tool

const parts = (hash: string) => hash.replace(/^#/, "").split("?")[0]!.split("/")
// Each of these pages belongs to one site and needs its name.
const siteTools = ["api", "strength", "journey", "ready", "page-api", "reuse"]
const starts = ["deployment", "test-url", "suite", "android", "android-journey"]

/**
 * Which part of the header a page belongs to. Apps is where a check is chosen,
 * built or started. Results is where one is read. An unknown address opens Apps.
 */
export function place(hash: string): Place {
  const [section = "", page = "", name] = parts(hash)
  if (section === "planning") return "results"
  if (section === "saved" || section === "collections") return "tests"
  // A combined report can hold collections alone, so it is not a Git page.
  if (section === "projects") return page === "verify" && name ? "results" : "projects"
  if (section === "environments" || section === "models") return section
  if (section !== "runs") return "apps"
  if (page === "stability") return name === "results" ? "results" : "apps"
  return starts.includes(page) || (siteTools.includes(page) && name) ? "apps" : "results"
}
