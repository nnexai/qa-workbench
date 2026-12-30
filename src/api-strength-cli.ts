import { saveFile } from "./cli-files.ts"
import { cliArgs } from "./cli-input.ts"
import { measureStrength, planStrength } from "./api-strength.ts"
import { maxProbes, recommended, strengthened, type Strength } from "./api-strength-types.ts"
import { init, loadCase } from "./local.ts"
import { InputError } from "./model.ts"

const exits = { noticed: 0, failing: 1, unconfirmed: 2, gaps: 3 }
const labels = { caught: "Caught", inconclusive: "Inconclusive", missed: "Missed" }
const plural = (n: number, one: string) => n + " " + one + (n === 1 ? "" : "s")

function headline({ finding, summary }: Strength) {
  switch (finding) {
    case "failing":
      return "The test fails on the current response. No changes were tried."
    case "unconfirmed":
      return "The test could not confirm the current response. No changes were tried."
    case "noticed":
      return "No missed changes in " + summary.changes + " tried."
    case "gaps":
      return "The test would still pass after " + summary.missed + " of " + plural(summary.changes, "change") + "."
  }
}

export function brief(r: Strength) {
  const lines = ["# " + r.test, "", headline(r), "", r.environment + " · " + r.host + " · " + r.source.name + " · " + r.read.at]
  const section = (title: string, items: string[]) => {
    if (items.length) lines.push("", "## " + title, "", ...items.map((s) => "- " + s))
  }
  if (!r.summary.changes) {
    section("Current response", r.baseline.map((c) => c.status + " · " + c.expected))
    return lines.join("\n") + "\n"
  }
  const { caught, inconclusive, missed } = r.summary
  lines.push("", missed + " missed · " + inconclusive + " inconclusive · " + caught + " caught")
  const suggested = (kind: "gap" | "sharper") =>
    r.suggestions
      .filter((s) => s.kind === kind)
      .map((s) => s.expected.join(" ") + " (" + (kind === "gap" ? "stops " : "settles ") + plural(s.stops.length, "change") + ")" + (s.note ? " " + s.note : ""))
  section("Add these checks", suggested("gap"))
  section("Optional, to fail instead of ending inconclusive", suggested("sharper"))
  for (const outcome of ["missed", "inconclusive", "caught"] as const)
    section(labels[outcome], r.changes.filter((c) => c.outcome === outcome).map((c) => c.title))
  const { fields, more } = r.otherFields
  section("Fields outside this test", [...fields.map((f) => f.id), ...(more ? [more + " more"] : [])])
  section("Notes", [...r.notes, ...r.limits])
  return lines.join("\n") + "\n"
}

export async function apiStrengthCommand(args: string[]) {
  const { p, v, only } = cliArgs(args, ["expect", "out"], ["plan", "brief"])
  const [name] = p
  if (!name || p.length !== 1) throw new InputError("Choose one saved API test. See qa api-strength --help.")
  if (v.brief && v.json) throw new InputError("Choose either --brief or --json.")
  init()
  if (v.plan) {
    only("plan")
    return planStrength({ name })
  }
  if (v.expect === undefined)
    throw new InputError("Preview with --plan first, then pass the returned stamp with --expect.")
  if (!/^[0-9a-f]{64}$/.test(v.expect)) throw new InputError("Pass the full stamp from --plan with --expect.")
  const ctrl = new AbortController()
  const cancel = () => ctrl.abort()
  process.on("SIGINT", cancel)
  process.on("SIGTERM", cancel)
  try {
    const result = await measureStrength({ name, expect: v.expect }, ctrl.signal)
    process.exitCode = exits[result.finding]
    const file = v.out === undefined ? undefined : save(result, v.out)
    if (v.brief) return brief(result) + (file ? "\n" + ("path" in file ? "Request saved to " + file.path : file.note) + "\n" : "")
    return { ...result, ...(file && { file }) }
  } catch (e) {
    if (!ctrl.signal.aborted) throw e
    process.exitCode = 130
    return v.brief ? "Stopped. Nothing was changed.\n" : { cancelled: true }
  } finally {
    process.off("SIGINT", cancel)
    process.off("SIGTERM", cancel)
  }
}

// The file is an ordinary request for qa plan or qa run. The original stays.
function save(result: Strength, dest: string) {
  const chosen = result.suggestions.filter(recommended)
  if (!chosen.length) return { note: "No file was written. There are no checks to add without a decision." }
  const saved = loadCase(result.test)
  if (saved.updated !== result.updated) return { note: "No file was written. The saved test changed." }
  const request = strengthened(saved.request, chosen)
  if (request.probes!.length > maxProbes)
    return { note: "No file was written. A test can hold " + maxProbes + " checks. Choose fewer." }
  try {
    const { path } = saveFile(result.test, dest, Buffer.from(JSON.stringify(request, null, 2) + "\n"))
    return { path, added: chosen.flatMap((s) => s.probes.map((q) => q.id)) }
  } catch (e) {
    if (!(e instanceof InputError)) throw e
    // The one approved read already happened. Keep its result.
    return { note: "The file was not written. " + e.message }
  }
}
