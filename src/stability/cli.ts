import { accessSync, constants, lstatSync, statSync } from "node:fs"
import { dirname, extname, resolve } from "node:path"
import { saveFile } from "../cli-files.ts"
import { cliArgs, count, csv } from "../cli-input.ts"
import { explain, InputError } from "../model.ts"
import { code } from "../results.ts"
import { measureSeries, savedSeries } from "./series.ts"
import { planSeries, runLimit, type Request } from "./scope.ts"
import { summarize } from "./summary.ts"
import type { Stability } from "./types.ts"
import { brief, page } from "./view.ts"

const formats: Record<string, (s: Stability) => string> = {
  ".html": page,
  ".md": brief,
  ".json": (s) => JSON.stringify(s, null, 2) + "\n",
}

// Refuse a bad destination before contacting the site several times. The
// final write is still exclusive.
function destination(file: string) {
  const write = formats[extname(file).toLowerCase()]
  if (!write) throw new InputError("Use --out with a new .html, .md or .json file.")
  try {
    const parent = dirname(resolve(file))
    if (lstatSync(file, { throwIfNoEntry: false }) || !statSync(parent).isDirectory()) throw new Error()
    accessSync(parent, constants.X_OK | constants.W_OK)
  } catch {
    throw new InputError("Choose a new file in an existing writable directory.")
  }
  return write
}

function runCount(value: string | undefined, fallback: number, min = runLimit.min) {
  const runs = count(value, fallback, runLimit.max)
  if (runs < min) throw new InputError("Choose " + runLimit.min + " to " + runLimit.max + " runs.")
  return runs
}

export async function stabilityCommand(args: string[]) {
  const { p, v, only } = cliArgs(
    args,
    ["environment", "tests", "runs", "title", "release", "release-source", "release-path", "expect", "results", "out"],
    ["plan", "brief"],
  )
  if (p.length) throw new InputError("Name the website with --environment ENV. See qa stability --help.")
  if (v.brief && (v.json || v.plan)) throw new InputError("Use --brief for finished results without --json or --plan.")
  const write = v.out === undefined ? undefined : destination(v.out)

  function report(summary: Stability) {
    process.exitCode = code(summary.verdict)
    let file: { path: string } | { error: string } | undefined
    if (write) {
      try {
        file = { path: saveFile(summary.format, v.out!, Buffer.from(write(summary))).path }
      } catch (e) {
        file = { error: explain(e) }
        if (summary.verdict !== "cancelled") process.exitCode = 2
      }
    }
    if (!v.brief) return { ...summary, file }
    const note = file && ("path" in file ? "Saved to " + file.path : "The file was not saved. " + file.error)
    return brief(summary) + (note ? "\n" + note + "\n" : "")
  }

  if (v.results !== undefined) {
    only("results", "runs", "out", "brief")
    return report(
      await summarize(savedSeries(csv(v.results), v.runs === undefined ? undefined : runCount(v.runs, runLimit.min))),
    )
  }
  if (v.environment === undefined) throw new InputError("Choose a registered website with --environment ENV.")
  if (v.release === undefined && (v["release-source"] !== undefined || v["release-path"] !== undefined))
    throw new InputError("Use --release with the public build identifier to check.")
  const request: Request = {
    environment: v.environment,
    tests: v.tests === undefined ? undefined : csv(v.tests),
    title: v.title,
    release:
      v.release === undefined
        ? undefined
        : { source: v["release-source"] ?? "entry", path: v["release-path"] ?? "/version", expected: v.release },
  }
  const runs = runCount(v.runs, 3)
  if (v.plan) {
    if (v.expect !== undefined || write) throw new InputError("Use --plan alone to preview.")
    const { scope: _, ...plan } = await planSeries(request, runs)
    if (!plan.ready) process.exitCode = 2
    return plan
  }
  if (v.expect === undefined)
    throw new InputError("Preview with --plan first, then pass the returned stamp with --expect.")

  const ctrl = new AbortController()
  const cancel = () => ctrl.abort()
  process.on("SIGINT", cancel)
  process.on("SIGTERM", cancel)
  try {
    const series = await measureSeries(request, runs, v.expect, {
      signal: ctrl.signal,
      // Keep each ID recoverable even if this process is killed.
      started: (n, id) => console.error("Measurement " + n + " of " + runs + " · " + id),
      finished: (n, verdict) => console.error("Measurement " + n + " of " + runs + " · " + verdict),
    })
    return report(await summarize(series))
  } finally {
    process.off("SIGINT", cancel)
    process.off("SIGTERM", cancel)
  }
}
