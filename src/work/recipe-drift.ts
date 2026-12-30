import { createHash } from "node:crypto"
import { isDeepStrictEqual } from "node:util"
import { z } from "zod"
import { InputError } from "../model.ts"
import { trackedFile } from "./git.ts"
import { unittestChecks } from "./python.ts"
import type { Project } from "./types.ts"

const lifecycle = z.object({
  pretest: z.string().optional(),
  test: z.string(),
  posttest: z.string().optional(),
})
const digest = (script: string) => createHash("sha256").update(script).digest("hex")

// Store per-field digests so an error can name the changed hook without
// exposing its contents. Ignore JSON formatting and unrelated metadata.
export function detectedScripts(value: unknown): NonNullable<Project["detectedScripts"]> {
  const parsed = lifecycle.safeParse(value)
  if (!parsed.success || !parsed.data.test.trim()) {
    const key = parsed.success ? "test" : (parsed.error.issues[0]?.path[0] ?? "test")
    throw new InputError("In package.json, scripts." + String(key) + " is missing or invalid.")
  }
  const { pretest, test, posttest } = parsed.data
  return {
    ...(pretest !== undefined && { pretest: digest(pretest) }),
    test: digest(test),
    ...(posttest !== undefined && { posttest: digest(posttest) }),
  }
}

export function checkRecipe(
  p: Project,
  revision: string,
  subject: "candidate" | "reference" | "patch trial" | "registered revision",
  root = p.root,
) {
  const expected = p.detectedScripts
  const file = expected && trackedFile(root, revision, "package.json")
  let issue: string | undefined
  if (p.detectedUnittest) {
    const commands = unittestChecks(root, revision).map((c) => c.command)
    const installed = p.profile.checks.map((c) => c.command)
    if (!isDeepStrictEqual(commands, installed)) issue = "The unittest discovery directories changed."
  } else if (!expected) return
  else if (!file) issue = "The file package.json is missing, unreadable or larger than 1 MiB."
  else {
    try {
      const current = detectedScripts(JSON.parse(file.toString("utf8"))?.scripts)
      const changes = (["pretest", "test", "posttest"] as const)
        .filter((name) => current[name] !== expected[name])
        .map((name) => {
          const change = !expected[name] ? "was added" : !current[name] ? "was removed" : "changed"
          return "scripts." + name + " " + change
        })
      if (changes.length) issue = "In package.json, " + changes.join(" and ") + "."
    } catch (e) {
      issue = e instanceof InputError ? e.message : "The file package.json is invalid JSON."
    }
  }
  if (!issue) return
  const kind = p.detectedUnittest ? "Python" : "Node"
  const selection = p.detectedUnittest ? "unittest discovery directories" : "test scripts"
  const action =
    subject === "patch trial" || subject === "reference"
      ? "Compare revisions with matching " + selection + " or use a reviewed --file profile for both sides."
      : "Review the output of qa project inspect PATH. To accept the change, repeat qa project add PATH --id " +
        p.id +
        " --replace with your original options."
  throw new InputError(
    "The " + subject + " no longer matches the detected " + kind + " profile. " + issue + " " + action,
  )
}

// Old registrations do not distinguish a detected command from an identical
// custom profile. Never infer a binding or block execution from the shape.
export function recipeNote(p: Project) {
  const [check] = p.profile.checks
  if (
    p.recipe ||
    p.detectedScripts ||
    p.detectedUnittest ||
    p.profile.checks.length !== 1 ||
    check?.id !== "test"
  )
    return
  if (check.title === "Python unit tests" && check.command.join(" ") === "python3 -B -m unittest discover -v")
    return "If this profile was detected automatically, inspect and register it again with --replace to check for Python tests outside package directories."
  if (
    ["Node tests", "Vitest suite", "The package test command exits successfully"].includes(check.title) &&
    (check.command[0] === "node" || check.command[0] === "npm")
  )
    return "If this profile was detected automatically, inspect and register it again with --replace to check for test script changes."
}
