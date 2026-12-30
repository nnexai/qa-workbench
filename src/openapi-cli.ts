import { cliArgs, csv } from "./cli-input.ts"
import { init } from "./local.ts"
import { InputError } from "./model.ts"
import { previewImport, saveImport, type ImportOptions, type ImportPreview } from "./openapi-import.ts"

export const openapiUsage = `  qa openapi ENV --file API.json                       List the operations to import
  qa openapi ENV --file API.json --paths /a,/b | --all  Preview tests and get a stamp
  qa openapi ENV --file API.json --paths /a,/b --expect STAMP
                                                       Save the reviewed tests

Turn public GET operations from a local OpenAPI 3 JSON document into saved API
tests for one registered website. Each test checks the documented status, media
type and required response fields. Nothing here contacts the website.

--paths /a,/b        Exact paths from the list
--plan               Explicit preview. Also the default without --expect
--all                Every path in the list
--base-path /api/v1  Put a prefix before each path. Servers in the document are ignored.
--prefix NAME        Start test names with NAME instead of the environment name
--json               One JSON value with every check, note and skipped path

Operations with parameters, sign-in, several response formats or possible side
effects are skipped with a reason. Existing tests and sources stay unchanged.
Exit status is 2 for a conflict or a document without usable operations.
Run the saved tests with the qa verify command printed after the import.`

const quote = (s: string) => (/^[\w@%+=:,./-]+$/.test(s) ? s : "'" + s.replaceAll("'", "'\\''") + "'")
const command = (...parts: string[]) => "qa " + parts.map(quote).join(" ")
const plural = (n: number, one: string, many = one + "s") => n + " " + (n === 1 ? one : many)

function verifyCommands({ environment, selected = [] }: ImportPreview) {
  const tests = selected.map((t) => t.test).join(",")
  const verify = ["verify", "--environment", environment, "--tests", tests, "--title", "OpenAPI contract"]
  return {
    preview: command(...verify, "--plan"),
    run: command(...verify, "--expect", "STAMP", "--background"),
    result: "qa verify --result ID --wait --brief",
  }
}

export async function openapiCommand(args: string[]) {
  const { v, p } = cliArgs(args, ["file", "paths", "base-path", "prefix", "expect"], ["all", "plan"])
  const [target] = p
  if (!target || p.length !== 1 || !v.file) throw new InputError("Use qa openapi ENV --file API.json. See --help.")
  if (v.all && v.paths !== undefined) throw new InputError("Choose --paths or --all.")
  if (v.plan && v.expect !== undefined) throw new InputError("Preview the import with --plan or save it with --expect.")
  if (v.expect !== undefined && !v.all && v.paths === undefined)
    throw new InputError("Repeat the reviewed --paths or --all together with --expect.")
  const options: ImportOptions = {
    target,
    file: v.file,
    basePath: v["base-path"],
    prefix: v.prefix,
    paths: v.all ? "all" : v.paths === undefined ? undefined : csv(v.paths),
  }
  init()
  const repeat = (...extra: string[]) =>
    command(
      ...["openapi", target, "--file", v.file!],
      ...(v["base-path"] === undefined ? [] : ["--base-path", v["base-path"]]),
      ...(v.prefix === undefined ? [] : ["--prefix", v.prefix]),
      ...extra,
    )
  const selection = v.all ? ["--all"] : v.paths === undefined ? [] : ["--paths", v.paths]
  if (v.expect !== undefined) {
    const preview = await saveImport(options, v.expect)
    if (!v.json) return savedText(preview)
    const tests = preview.selected!.map(({ path, test, source, state }) => ({ path, test, source, saved: state === "new" }))
    return { format: "qa.openapi.import/v1", environment: target, tests, verify: verifyCommands(preview) }
  }
  const preview = await previewImport(options)
  if (!preview.available.length || (preview.selected && !preview.stamp)) process.exitCode = 2
  const complete = !!preview.selected?.every((t) => t.state === "saved")
  const save = !complete && preview.stamp && repeat(...selection, "--expect", preview.stamp)
  if (v.json)
    return { ...preview, ...(save && { save }), ...(complete && { verify: verifyCommands(preview) }) }
  return previewText(preview, repeat, save || undefined, complete)
}

function previewText(
  preview: ImportPreview,
  repeat: (...extra: string[]) => string,
  save?: string,
  complete?: boolean,
) {
  const { environment, origin, document, basePath, available, skipped, otherMethods, notes, room, selected } = preview
  const lines = [
    "OpenAPI import for " + environment,
    "",
    "Website    " + origin + (basePath ? " with base path " + basePath : ""),
    "Document   OpenAPI " + document.version + " · SHA-256 " + document.sha256.slice(0, 12),
    "",
  ]
  if (selected) {
    lines.push(plural(selected.length, "test") + " selected from " + plural(available.length, "available operation"), "")
    for (const row of selected) {
      lines.push(
        "GET " + row.path,
        "  Test    " + row.test + (row.state === "saved" ? " (already saved)" : row.state === "conflict" ? " (conflict)" : ""),
        "  Source  " + row.source + (row.state !== "conflict" ? (row.newSource ? " (new)" : " (existing)") : ""),
      )
      if (row.reason) lines.push("  Conflict: " + row.reason)
      lines.push("  Checks")
      for (const check of row.checks) lines.push("    " + check)
      if (row.notes.length) lines.push("  Notes")
      for (const { reason, fields, count } of row.notes)
        lines.push("    " + reason + (fields ? ": " + fields.join(", ") : count ? " (" + count + ")" : "") + ".")
      lines.push("")
    }
    const left = available.filter((op) => !selected.some((s) => s.path === op.path))
    if (left.length) lines.push("Not selected", ...left.map((op) => "  GET " + op.path), "")
  } else if (available.length)
    lines.push(
      plural(available.length, "operation") + " can be imported",
      ...available.map((op) => "  GET " + op.path + " · " + plural(op.checks, "check")),
      "",
    )
  else lines.push("No operations can be imported from this document.", "")
  if (skipped.length) {
    lines.push("Skipped " + plural(skipped.length, "GET operation"))
    for (const reason of new Set(skipped.map((s) => s.reason))) {
      lines.push("  " + reason)
      for (const s of skipped) if (s.reason === reason) lines.push("    " + s.path)
    }
    lines.push("")
  }
  if (otherMethods) lines.push(plural(otherMethods, "operation") + " with other methods left out.", "")
  if (notes.length) lines.push(...notes, "")
  if (save)
    lines.push("The website was not contacted and nothing was saved. To save exactly this selection, run", "  " + save)
  else if (complete) lines.push("Every selected test is already saved.", "", ...verifySteps(preview))
  else if (selected) {
    lines.push("Nothing can be saved until the conflict is resolved.")
    if (selected.some((s) => s.reason && s.state === "conflict"))
      lines.push("Choose other paths, or use --prefix NAME to save a second set of tests.")
  } else if (available.length) {
    const example = available.slice(0, 2).map((op) => op.path).join(",")
    lines.push(
      "Preview the checks for the paths you want, or use --all. The website can register " +
        plural(room, "more endpoint") + ".",
      "  " + repeat("--paths", example),
    )
  }
  return lines.join("\n") + "\n"
}

function verifySteps(preview: ImportPreview) {
  const verify = verifyCommands(preview)
  return [
    "Verify only this selection",
    "  1. Preview it and copy the stamp",
    "     " + verify.preview,
    "  2. Run it with that stamp",
    "     " + verify.run,
    "  3. Read the result with the returned ID",
    "     " + verify.result,
    "",
    "The report titled OpenAPI contract appears under Runs in qa ui. To choose the tests there,",
    "open Runs → Test a deployment → " + preview.environment + ".",
  ]
}

function savedText(preview: ImportPreview) {
  const { environment, selected = [] } = preview
  const added = selected.filter((s) => s.state === "new")
  const lines = [
    added.length
      ? "Saved " + plural(added.length, "test") + " for " + environment + ". The website was not contacted."
      : "All selected tests were already saved. Nothing changed.",
    ...selected.map((s) => "  " + s.test + " · GET " + s.path + (s.state === "saved" ? " · already saved" : "")),
    "",
    ...verifySteps(preview),
  ]
  return lines.join("\n") + "\n"
}
