import { execFile } from "node:child_process"
import { join } from "node:path"
import { root, runPath } from "./local.ts"
import { InputError, type Finding } from "./model.ts"
import { entry } from "./browser.ts"
import type { Resolved } from "./plan.ts"

function bomb(args: string[], signal: AbortSignal) {
  return new Promise<{ code: number; out: string; err: string }>((resolve, reject) => {
    execFile(
      join(root, "node_modules/.bin/bombadil"),
      args,
      { cwd: root, timeout: 18000, maxBuffer: 12000000, signal },
      (error, out, err) => {
        if (error && error.code !== 2)
          reject(
            new InputError(
              "Bombadil could not complete this probe. Check the optional binary, platform and Chrome installation.",
            ),
          )
        else resolve({ code: error ? 2 : 0, out, err })
      },
    )
  })
}
// A bounded trace can end with a time-limit marker instead of a snapshot.
// Only that terminal marker is expected. Other reader errors invalidate the run.
export function draftSamples(trace: string) {
  const lines = trace.split(/\r?\n/).filter((line) => line.trim())
  return lines.flatMap((line, index): { blank: boolean; disabled: boolean }[] => {
    let entry
    try {
      entry = JSON.parse(line)
    } catch {
      throw new InputError("Bombadil returned an unreadable trace record.")
    }
    if (
      index === lines.length - 1 &&
      !entry?.metadata &&
      entry?.error?.kind === "time_limit" &&
      entry.action == null
    )
      return []
    if (entry?.error || !Array.isArray(entry?.metadata?.snapshots))
      throw new InputError("Bombadil returned an incomplete trace record.")
    const draft = entry.metadata.snapshots.find((s: { name: string }) => s?.name === "draft")?.value
    if (draft == null) return []
    if (typeof draft.blank !== "boolean" || typeof draft.disabled !== "boolean")
      throw new InputError("Bombadil returned an invalid draft observation.")
    return [{ blank: draft.blank, disabled: draft.disabled }]
  })
}
export async function explore(
  res: Resolved,
  runId: string,
  width: number,
  signal: AbortSignal,
): Promise<Finding> {
  if (!res.fixtureApp || res.fixtureApp === "workshop")
    throw new InputError("Exploration is available only on the bundled offline editor.")
  const path = join(runPath(runId), `explore-${width}.trace`)
  const logs = await bomb(
    [
      "browser",
      "test",
      "--headless",
      "--width",
      String(width),
      "--height",
      width < 600 ? "800" : "900",
      "--no-screenshots",
      "--time-limit",
      "3s",
      "--exit-on-violation",
      "--output-path",
      path,
      entry(res),
      "examples/explore.ts",
    ],
    signal,
  )
  const raw = await bomb(["trace", path, "--json"], signal)
  const samples = draftSamples(raw.out)
  const blanks = samples.filter((s) => s.blank === true)
  const observed = blanks.some((s) => s.disabled === false)
  if (!blanks.length || !samples.some((s) => s.blank === false))
    throw new InputError("Exploration did not observe both title states.")
  if (
    (logs.code === 2) !== observed ||
    (observed && !(logs.out + logs.err).includes("empty_requires_disabled was violated"))
  )
    throw new InputError("The property result did not agree with the recorded states.")
  return {
    id: "explore",
    title: "Empty titles always disable Save",
    status: observed ? "fail" : "pass",
    expected: "Every sampled blank title has a disabled Save action.",
    actual: `${blanks.length} empty observations in ${samples.length} snapshots. ${observed ? "Save remained enabled." : "All observed empty states disabled Save."}`,
    advice: `Local trace: explore-${width}.trace. Use the validation check for a deterministic reproduction.`,
  }
}
