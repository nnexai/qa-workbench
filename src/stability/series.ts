import { randomUUID } from "node:crypto"
import { z } from "zod"
import { explain, InputError } from "../model.ts"
import { execute } from "../verify/jobs.ts"
import { record, seriesOf } from "../verify/records.ts"
import { planSeries, reportScope, runLimit, startedScope, verificationInput, type Request } from "./scope.ts"

export type Attempt = { id?: string; reason?: string; stopped?: true }
export type Series = {
  attempts: Attempt[]
  runs: number
  request: Request
  scope: string
}

export type Watch = {
  signal?: AbortSignal
  started?: (number: number, id: string) => void
  finished?: (number: number, verdict: string) => void
}

// Each measurement is an ordinary verification bound to the reviewed stamp.
// Neither a pass nor a failure ends the series early. It ends early only when
// another measurement would no longer describe the same thing.
export async function measureSeries(
  request: Request,
  runs: number,
  expect: string,
  watch: Watch = {},
): Promise<Series> {
  const plan = await planSeries(request, runs)
  if (plan.stamp !== expect)
    throw new InputError("The reviewed selection changed. Preview it again with --plan before measuring.")
  if (!plan.ready || !plan.scope)
    throw new InputError("This selection cannot be measured. " + plan.blockers.slice(0, 3).join(" "))
  const series = randomUUID()
  const attempts: Attempt[] = []
  let halt: Attempt | undefined
  for (let number = 1; number <= runs; number++) {
    if (!halt && watch.signal?.aborted) halt = { reason: "Stopped before this measurement.", stopped: true }
    if (halt) {
      attempts.push(halt)
      continue
    }
    let id: string | undefined
    try {
      const { result } = await execute(
        { input: verificationInput(request), expect: plan.verification },
        {
          signal: watch.signal,
          series: { series, number, runs },
          admitted: (p) => {
            id = p.id
            watch.started?.(number, p.id)
          },
        },
      )
      attempts.push({ id: result.id })
      watch.finished?.(number, result.verdict)
      const release = result.items[0]?.release
      if (result.verdict === "cancelled") halt = { reason: "The series was stopped.", stopped: true }
      else if (request.release && (release?.before.status !== "match" || release.after?.status !== "match"))
        halt = { reason: "Not run. The expected release was not confirmed in an earlier measurement." }
    } catch (e) {
      const reason = explain(e)
      attempts.push({ id, reason })
      halt = { reason: "Not run. " + reason }
    }
  }
  return { attempts, runs, request, scope: plan.scope }
}

/**
 * Collect finished reports. This reads local records only. Reports of one
 * recorded series with its planned number of runs bring back the whole series,
 * each at its original place, including removed and unfinished ones.
 */
export function savedSeries(ids: string[], planned?: number): Series {
  const runs = planned ?? Math.max(ids.length, runLimit.min)
  if (ids.length > runLimit.max || ids.some((id) => !z.uuidv4().safeParse(id).success))
    throw new InputError("Provide 1 to " + runLimit.max + " report IDs from qa verify --list.")
  if (runs < ids.length) throw new InputError("Provide at most as many reports as --runs.")
  const place = seriesOf(ids).get(ids[0]!)
  const known = place?.runs === runs && ids.every((id) => place.reports.includes(id))
  if (known) ids = place.reports
  let first: ReturnType<typeof reportScope> | undefined
  const stamps = new Set<string>()
  const unfinished: { id: string; stamp: string }[] = []
  const attempts: (Attempt & { started: string })[] = []
  for (const id of ids) {
    let saved: ReturnType<typeof record>
    try {
      saved = record(id)
    } catch (e) {
      // A removed or altered report stays visible as a missing measurement.
      attempts.push({ id, reason: explain(e), started: "" })
      continue
    }
    const { progress, result } = saved
    attempts.push({ id, started: progress.started })
    if (!result) {
      unfinished.push({ id, stamp: progress.stamp })
      continue
    }
    const scope = reportScope(id)
    first ??= scope
    if (scope.key !== first.key)
      throw new InputError("These reports cover different tests, sites or releases and cannot be compared.")
    stamps.add(progress.stamp)
  }
  if (!first && known && unfinished[0]) {
    first = startedScope(unfinished[0].id)
    stamps.add(unfinished[0].stamp)
  }
  if (!first) throw new InputError("None of these reports has a saved result.")
  if (unfinished.some(({ stamp }) => !stamps.has(stamp)))
    throw new InputError("An unfinished report covers a different selection and cannot be compared.")
  // An unreadable report has no known time. List it after the others.
  if (!known) attempts.sort((a, b) => Number(!a.started) - Number(!b.started) || a.started.localeCompare(b.started))
  const { environment, tests, title, release } = first.input
  return {
    attempts: [
      ...attempts.map(({ id, reason }) => ({ id, reason })),
      ...Array.from({ length: runs - ids.length }, () => ({ reason: known ? "No report was recorded for this measurement." : "No report was supplied." })),
    ],
    runs,
    request: { environment, tests, title, release },
    scope: first.key,
  }
}
