// Only "run" can submit Workbench work. No operation connects to Factory.
import { lstatSync, mkdirSync, readdirSync, rmdirSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { localFile } from "../../../../src/cli-files.ts"
import { cliArgs } from "../../../../src/cli-input.ts"
import { InputError } from "../../../../src/model.ts"
import { code } from "../../../../src/results.ts"
import { submit } from "../../../../src/work/dispatch.ts"
import { bundleLimit, exportBundle } from "../../../../src/work/export.ts"
import { hash, planWork } from "../../../../src/work/projects.ts"
import { agreement, json, note, order, review } from "./bridge.ts"

const summary = "summary.zip"
const attachment = "qa-workbench.txt"

function audit(item: ReturnType<typeof agreement>, map: unknown, folder: string, expected?: string) {
  if (!lstatSync(folder).isDirectory() || readdirSync(folder).length !== 2)
    throw Error("Choose the original reply directory with just the summary ZIP and note.")
  const zip = localFile(join(folder, summary), bundleLimit)
  const sha256 = hash(zip)
  if (expected !== undefined && expected !== sha256) throw Error("The summary ZIP digest changed.")
  const saved = localFile(join(folder, attachment), 4 * 1024 * 1024)
  const { text, receipt: r } = review(item, map, zip)
  if (!saved.equals(Buffer.from(text))) throw Error("The note does not match the reviewed summary.")
  if (r.verdict === "queued" || r.verdict === "running") throw Error("Wait for a completed measurement.")
  const criteria = r.criteria!.map(({ checks, outcome }, i) => {
    const { proof, observer } = item.specification.current.criteria[i]!
    return { number: i + 1, proof, observer, checks, outcome }
  })
  const numbers = (select: (c: (typeof criteria)[number]) => boolean) =>
    criteria.filter(select).map((c) => c.number)
  return {
    format: "qa.factory.reply/v1",
    intact: true,
    item: item.id,
    kind: item.kind,
    base: item.base,
    agreement: item.specification.current.message,
    project: r.project,
    commit: r.source.commit,
    work: r.id,
    profile: r.profile,
    verdict: r.verdict,
    tests: r.tests,
    criteria,
    attention: {
      assign: numbers((c) => c.proof === "Test" && !c.checks.length),
      independent: numbers((c) => c.proof !== "Test"),
      failed: numbers((c) => c.outcome === "fail"),
      review: numbers((c) => c.outcome === "review"),
      incomplete: numbers((c) => c.checks.length > 0 && c.outcome === "inconclusive"),
      // An unlinked assertion in a suite can fail while all linked cases pass.
      checks: [
        ...new Set([
          ...r.checks.filter((c) => c.outcome !== "pass").map((c) => c.id),
          ...(r.concerns ?? []).map((c) => c.check),
          ...r.unfinished,
        ]),
      ],
    },
    summary: { name: summary, sha256 },
    attachment: {
      name: attachment,
      bytes: saved.length,
      sha256: hash(saved),
      caption: "Local Workbench observations for " + r.title + " · " + r.verdict,
    },
  }
}

async function main(args: string[]) {
  const { p, v } = cliArgs(args, ["expect"], [])
  const [op, source, assignments, folder] = p
  const usage = "Use plan ITEM MAP, run ITEM MAP NEW_DIR [--expect PLAN], or audit ITEM MAP DIR [--expect ZIP_SHA]."
  if (!source || !assignments || p.length > 4) throw Error(usage)
  const item = agreement(source)
  const map = json(assignments)
  if (op === "plan" && folder === undefined && v.expect === undefined) return planWork(order(item, map))
  if (!folder) throw Error(usage)
  if (op === "audit") return audit(item, map, folder, v.expect)
  if (op !== "run") throw Error(usage)
  const request = order(item, map)
  const plan = planWork(request)
  if (v.expect !== undefined && v.expect !== plan.stamp)
    throw Error("The reviewed agreement, mapping or installed project changed. Preview it again.")
  // Reserve the destination before any work starts. A stale delivery with
  // the same key cannot satisfy a different plan or installed profile.
  try {
    mkdirSync(folder, { mode: 0o700 })
  } catch {
    throw Error("Choose a new reply directory in an existing writable folder.")
  }
  try {
    const work = await submit(request, undefined, true, undefined, plan.stamp)
    const zip = exportBundle(work, "summary")
    const text = note(item, map, zip)
    const options = { flag: "wx", mode: 0o600 }
    writeFileSync(join(folder, summary), zip, options)
    writeFileSync(join(folder, attachment), text, options)
    return audit(item, map, folder, hash(zip))
  } catch (error) {
    try {
      rmdirSync(folder)
    } catch {
      // Leave any partial output for inspection.
    }
    throw error
  }
}

if (import.meta.main) {
  try {
    const output = await main(process.argv.slice(2))
    if ("verdict" in output) process.exitCode = code(output.verdict)
    console.log(JSON.stringify(output, null, 2))
  } catch (e) {
    const error =
      e instanceof InputError || (e instanceof Error && e.constructor === Error)
        ? e.message
        : "Check the selected files, options and installed project."
    const hint = e instanceof InputError && error.includes("delivery key")
      ? "Review the installed checks. For a fresh request use bridge.ts prepare ITEM NEW_MAP --again MAP."
      : undefined
    console.log(JSON.stringify({ error, hint }))
    process.exitCode = 2
  }
}
