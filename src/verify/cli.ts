import { accessSync, constants, lstatSync, statSync } from "node:fs"
import { dirname, resolve } from "node:path"
import { z } from "zod"
import { saveFile, localFile } from "../cli-files.ts"
import { cliArgs, count, csv, objectInput, readText } from "../cli-input.ts"
import { init } from "../local.ts"
import { InputError } from "../model.ts"
import { bundleLimit } from "../proof-zip.ts"
import { code } from "../results.ts"
import { patchLimit } from "../work/git.ts"
import { projectList } from "../work/projects.ts"
import { makeBundle, verifyPackage } from "./bundle.ts"
import { currentProject, previewGaps, previewVerification, verificationSchema, type Change } from "./plan.ts"
import { verify } from "./run.ts"

// Refuse existing outputs before running a large selection. The final write
// is still exclusive in case another process created it in the meantime.
function destination(file: string) {
  const parent = dirname(resolve(file))
  try {
    if (lstatSync(file, { throwIfNoEntry: false }) || !statSync(parent).isDirectory() || !file.trim())
      throw new Error()
    accessSync(parent, constants.X_OK | constants.W_OK)
  } catch {
    throw new InputError("Choose a new file in an existing writable directory.")
  }
}

export async function verifyCommand(args: string[]) {
  const { p, v, only } = cliArgs(
    args,
    [
      "collection",
      "file",
      "title",
      "checks",
      "against",
      "ref",
      "budget",
      "requirement",
      "patch",
      "out",
      "include",
      "expect",
      "audit",
    ],
    ["all", "schema", "tracked", "plan"],
  )
  if (v.schema && !p.length) {
    only("schema")
    return z.toJSONSchema(verificationSchema, { io: "input" })
  }
  if (v.audit !== undefined && !p.length) {
    only("audit", "expect")
    const report = verifyPackage(localFile(v.audit, bundleLimit), v.expect)
    if (!report.intact) process.exitCode = 2
    return report
  }
  const reporting = ["out", "include", "plan", "expect"] as const
  if (v.plan && (v.expect !== undefined || v.out !== undefined))
    throw new InputError("Use --plan alone to preview. Run the reviewed plan with --expect or --out.")
  if (v.include !== undefined && v.out === undefined)
    throw new InputError("Use --include with --out FILE.zip.")
  const mode = z.enum(["summary", "evidence"]).parse(v.include ?? "summary")
  if (v.out !== undefined) destination(v.out)
  let input: unknown
  let change: Change | undefined
  if (v.file !== undefined) {
    only("file", ...reporting)
    if (p.length) throw new InputError("Specify targets in the file or on the command line.")
    input = objectInput(v.file)
  } else {
    const common = ["collection", "title", ...reporting] as const
    if (v.all) {
      only("all", ...common)
      if (p.length) throw new InputError("Choose explicit project IDs or --all.")
    }
    const collections = v.collection === undefined ? [] : csv(v.collection)
    let projects: string[]
    if (v.all) {
      const registered = projectList()
      projects = [...registered.projects.map((e) => e.id), ...registered.unavailable]
    } else {
      projects = (p.length || collections.length ? p : ["."]).map((id) =>
        id === "." ? currentProject() : id,
      )
    }
    if (projects.length !== 1 || collections.length) only(...common, ...(v.all ? ["all" as const] : []))
    else if (!v.all) only(...common, "ref", "against", "budget", "checks", "requirement", "patch", "tracked")
    if (v.tracked && v.patch !== undefined) throw new InputError("Choose either --tracked or --patch FILE.")
    if (v.tracked) change = "tracked"
    if (v.patch !== undefined) change = { origin: "file", bytes: localFile(v.patch, patchLimit) }
    const selection = {
      ref: v.ref,
      against: v.against,
      budget: v.budget === undefined ? undefined : count(v.budget, 1800, 14400),
      checks: v.checks === undefined ? undefined : csv(v.checks),
      brief: v.requirement === undefined ? undefined : readText(v.requirement),
    }
    input = {
      format: "qa.verify/v1",
      title: v.title,
      projects: projects.map((project) => ({ project, ...selection })),
      collections,
    }
  }
  if (v.plan) {
    const preview = await previewVerification(input, change)
    if (previewGaps(preview)) process.exitCode = 2
    return preview
  }
  const ctrl = new AbortController()
  const cancel = () => ctrl.abort()
  init()
  process.on("SIGINT", cancel)
  process.on("SIGTERM", cancel)
  try {
    const verified = await verify(input, { expect: v.expect, change, signal: ctrl.signal })
    const { result } = verified
    process.exitCode = code(result.verdict)
    if (v.out === undefined) return result
    try {
      const data = makeBundle(verified, mode)
      const checked = verifyPackage(data)
      if (!checked.intact) throw new InputError(checked.reasons[0] ?? "Could not verify the exported report.")
      const saved = saveFile(result.id, v.out, data)
      return { ...result, bundle: { ...saved, ...checked } }
    } catch (e) {
      if (result.verdict !== "cancelled") process.exitCode = 2
      return {
        ...result,
        bundle: {
          intact: false,
          error: e instanceof InputError ? e.message : "The report could not be packaged.",
        },
      }
    }
  } finally {
    process.off("SIGINT", cancel)
    process.off("SIGTERM", cancel)
  }
}
