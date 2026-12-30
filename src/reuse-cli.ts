import { existsSync } from "node:fs"
import { saveFile } from "./cli-files.ts"
import { cliArgs, csv } from "./cli-input.ts"
import { init } from "./local.ts"
import { InputError } from "./model.ts"
import { previewDeployment } from "./batch.ts"
import { previewReuse, saveReuse, type ReusePreview, type ReuseRow } from "./reuse.ts"
import type { Input as Verification } from "./verify/plan.ts"

export const reuseUsage = `  qa reuse ENV --to OTHER                       See which saved tests fit a second website
  qa reuse ENV --to OTHER --tests a,b | --all   Review the copies and get a stamp
  qa reuse ENV --to OTHER --tests a,b --expect STAMP [--out SUITE.json]
                                                Save the reviewed tests

Save guest browser and API tests from one registered website as separate tests
for another. Tests on the first website stay as they are. Neither website is
contacted and nothing runs.

--tests a,b      Exact names of saved tests
--all            Every saved test for ENV
--plan           Explicit review. Also the default without --expect
--out FILE       After saving, write one suite with both selections to a new file
--json           One JSON value with every step, endpoint, note and reason

Start addresses and named endpoints must have the same path on both websites.
Register endpoints yourself with qa source add. Tests with an account, saved
data, a model, a script or a submission cannot be reused. One test that does
not fit blocks the whole selection.
Exit status is 2 if any selected test cannot be reused.`

const plural = (n: number, one: string, many = one + "s") => n + " " + (n === 1 ? one : many)
const facts = (t: ReuseRow) =>
  [t.kind, t.widths.length ? t.widths.join(" / ") + " px" : "No browser", t.interacts && "Uses controls", t.screenshots && "Screenshots"]
    .filter(Boolean)
    .join(" · ")

export async function reuseCommand(args: string[]) {
  const { v, p } = cliArgs(args, ["to", "tests", "expect", "out"], ["all", "plan"])
  const [from] = p
  if (!from || p.length !== 1 || !v.to) throw new InputError("Use qa reuse ENV --to OTHER. See --help.")
  if (v.all && v.tests !== undefined) throw new InputError("Choose --tests or --all.")
  if (v.plan && v.expect !== undefined) throw new InputError("Review with --plan or save with --expect.")
  const selected = v.all || v.tests !== undefined
  if (v.expect !== undefined && !selected)
    throw new InputError("Repeat the reviewed --tests or --all together with --expect.")
  if (v.out !== undefined && existsSync(v.out)) throw new InputError("Choose a new file for --out. Nothing was saved.")
  init()
  const tests = v.tests !== undefined ? csv(v.tests) : v.all ? (await previewDeployment(from)).tests.map((t) => t.name) : undefined
  const input = { from, to: v.to, ...(tests && { tests }) }
  const command = ["qa reuse", from, "--to", v.to, v.all ? "--all" : "--tests " + tests?.join(",")].join(" ")
  const write = (suite: Verification) => {
    if (v.out === undefined) return
    try {
      return saveFile("suite", v.out, Buffer.from(JSON.stringify(suite, null, 2) + "\n")).path
    } catch {
      throw new InputError("The tests are saved, but the suite file could not be written. Repeat the review with a new, writable --out file.")
    }
  }

  if (v.expect !== undefined) {
    const result = await saveReuse(input, v.expect)
    const file = write(result.verify)
    if (v.json) return { ...result, ...(file && { suite: file }) }
    const added = result.tests.filter((t) => t.saved).length
    return [
      added
        ? "Saved " + plural(added, "test") + " for " + result.to + ". Neither website was contacted."
        : "Every selected test was already saved. Nothing changed.",
      ...result.tests.map((t) => "  " + t.test + " → " + t.as + (t.saved ? "" : " · already saved")),
      "",
      ...next(command, result.verify, file),
    ].join("\n") + "\n"
  }
  const preview = await previewReuse(input)
  if (v.out !== undefined && !preview.verify) throw new InputError("Save the tests before writing a suite with --out.")
  if (selected && !preview.stamp) process.exitCode = 2
  const file = preview.verify && write(preview.verify)
  const save = preview.stamp && !preview.verify ? command + " --expect " + preview.stamp : undefined
  if (v.json) return { ...preview, ...(save && { save }), ...(file && { suite: file }) }
  return reviewText(preview, { selected: !!selected, command, save, file })
}

function next(command: string, suite: Verification, file?: string) {
  const [first, second] = suite.deployments as { environment: string }[]
  const lines = ["Check " + first!.environment + " and " + second!.environment + " in one report"]
  if (!file) lines.push("  " + command + " --out qa-suite.json")
  const name = file || "qa-suite.json"
  return [...lines, "  qa verify --file " + name + " --plan", "  qa verify --file " + name + " --expect STAMP --background"]
}

function reviewText(
  preview: ReusePreview,
  { selected, command, save, file }: { selected: boolean; command: string; save?: string; file?: string },
) {
  const { from, to, tests, differences, unreadable } = preview
  const blocked = tests.filter((t) => t.state === "blocked")
  const fits = tests.filter((t) => t.state !== "blocked")
  const lines = ["Reuse tests from " + from.name + " on " + to.name, "", "From  " + from.address, "To    " + to.address, ""]
  if (!tests.length) lines.push(from.name + " has no saved tests.", "")
  if (blocked.length) {
    lines.push(plural(blocked.length, "test") + " cannot be reused")
    for (const t of blocked) lines.push("  " + t.test, ...t.obstacles.map((o) => "    " + o.text))
    lines.push("")
  }
  if (fits.length) lines.push(plural(fits.length, "test fits", "tests fit"))
  for (const t of fits) {
    lines.push("  " + t.test + " → " + t.as + (t.state === "saved" ? " · already saved" : ""), "    " + facts(t))
    if (selected) {
      for (const e of t.endpoints) lines.push("    " + (e.name === "entry" ? "Start address" : "Endpoint " + e.name) + " " + e.path + " on both")
      lines.push(...t.steps.map((s) => "    - " + s))
    }
    lines.push(...t.notes.map((n) => "    Note: " + n))
  }
  if (fits.length) lines.push("")
  if (differences.length) lines.push("Settings that stay different", ...differences.map((d) => "  " + d), "")
  if (unreadable) lines.push(plural(unreadable, "saved test") + " cannot be read and may be missing here. See qa case list.", "")
  if (save) lines.push("Nothing was contacted or saved. To save exactly this selection, run", "  " + save)
  else if (preview.verify) lines.push("Every selected test is already saved.", "", ...next(command, preview.verify, file))
  else if (selected) lines.push("Nothing can be saved while a selected test does not fit. Leave it out or resolve the reason.")
  if (!save && !preview.verify && fits.length)
    lines.push("Review the tests that fit with", "  qa reuse " + from.name + " --to " + to.name + " --tests " + fits.map((t) => t.test).join(","))
  return lines.join("\n") + "\n"
}
