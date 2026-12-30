import type { ServerResponse } from "node:http"
import { z } from "zod"
import { InputError } from "../model.ts"
import { key } from "../keys.ts"
import { active } from "../run.ts"
import { testNames } from "../verify/deployments.ts"
import { record } from "../verify/records.ts"
import type { Progress } from "../verify/run.ts"
import { releaseSchema } from "../verify/release-guard.ts"
import { limits } from "./advice.ts"
import { planSeries, runLimit, type Request, type SeriesPlan } from "./scope.ts"
import { measureSeries, savedSeries, type Attempt, type Series } from "./series.ts"
import { summarize } from "./summary.ts"
import type { Stability } from "./types.ts"
import { page } from "./view.ts"

const selection = {
  request: z.strictObject({
    environment: key,
    tests: testNames.optional(),
    title: z.string().max(240).optional(),
    release: releaseSchema.optional(),
  }),
  runs: z.int().min(runLimit.min).max(runLimit.max),
}
export type Planned = Omit<SeriesPlan, "scope"> & {
  limit: string
  active?: { ids: string[]; runs: number; environment: string }
}
type Activity = Pick<Progress["targets"][number], "browser" | "rollout">
export type Results = {
  ids: string[]
  runs: number
  request: Request
  summary: Stability
  live?: Activity & { finished: number; stopping: boolean }
}
type Selection = z.infer<z.ZodObject<typeof selection>>
type Current = Selection & {
  ids: string[]
  finished: number
  stopping: boolean
  ended: boolean
  scope: string
  controller: AbortController
  done: Promise<void>
  series?: Series
  partial?: { finished: number; summary: Promise<Stability> }
}

// The app measures one series at a time in its own process, like a collection
// batch. Nothing about the series is stored. Every measurement is an ordinary
// report, and the address of the results page names those reports.
export function stabilityApi() {
  let current: Current | undefined
  const running = () => (current && !current.ended ? current : undefined)

  async function preview(raw: unknown): Promise<Planned> {
    const { request, runs } = z.strictObject(selection).parse(raw)
    const { scope: _, ...plan } = await planSeries(request, runs)
    const other = running()
    return {
      ...plan,
      limit: limits(runs, "stable", false)[0]!,
      active: other && { ids: other.ids, runs: other.runs, environment: other.request.environment },
    }
  }

  async function start(raw: unknown) {
    const { request, runs, expect } = z
      .strictObject({ ...selection, expect: z.string().regex(/^[0-9a-f]{64}$/) })
      .parse(raw)
    if (running()) throw new InputError("A series is already running. Wait for it or stop it first.")
    if (active()) throw new InputError("Another test is running. Start the series when it has finished.")
    const previous = current
    const next: Current = {
      request, runs, ids: [], finished: 0, stopping: false, ended: false, scope: "",
      controller: new AbortController(), done: Promise.resolve(),
    }
    // Claim the slot before the first await so that a double submission fails.
    current = next
    try {
      const plan = await planSeries(request, runs)
      if (plan.stamp !== expect) throw new InputError("The saved tests or the site changed. Refresh the selection and review it again.")
      next.scope = plan.scope ?? ""
      await new Promise<void>((admitted, reject) => {
        next.done = measureSeries(request, runs, expect, {
          signal: next.controller.signal,
          started: (_, id) => {
            next.ids.push(id)
            admitted()
          },
          finished: () => void next.finished++,
        })
          .then((series) => {
            next.series = series
            if (!next.ids.length) throw new InputError(series.attempts[0]?.reason ?? "The series did not start.")
          })
          .catch(reject)
          .finally(() => {
            next.ended = true
          })
      })
      return { ids: next.ids, runs }
    } catch (e) {
      next.ended = true
      current = previous
      throw e
    }
  }

  function stop(raw: unknown) {
    const { id } = z.strictObject({ id: z.uuidv4() }).parse(raw)
    const series = running()
    if (!series?.ids.includes(id)) throw new InputError("This series already ended.")
    series.stopping = true
    series.controller.abort()
    return { ok: true }
  }

  // Finished measurements do not change while the next one runs. Read their
  // evidence once per measurement and not on every poll.
  function partial(series: Current) {
    if (series.partial?.finished !== series.finished) {
      const attempts: Attempt[] = Array.from({ length: series.runs }, (_, i) =>
        i < series.finished ? { id: series.ids[i] } : { reason: "Not finished yet." })
      const { request, runs, scope } = series
      series.partial = { finished: series.finished, summary: summarize({ attempts, runs, request, scope }) }
    }
    return series.partial!.summary
  }
  function activity(id: string): Activity {
    try {
      const { browser, rollout } = record(id).progress.targets[0]!
      return { browser, rollout }
    } catch {
      return {}
    }
  }

  async function results(ids: string[], runs: number): Promise<Results> {
    const known = current?.runs === runs && ids.every((id) => current!.ids.includes(id)) ? current : undefined
    if (known && !known.ended) {
      const summary = await partial(known)
      const { request, finished, stopping } = known
      return { ids: [...known.ids], runs, request, summary, live: { finished, stopping, ...activity(known.ids.at(-1)!) } }
    }
    const series = known?.series ?? savedSeries(ids, runs)
    return {
      ids: series.attempts.flatMap((a) => a.id ?? []),
      runs: series.runs,
      request: series.request,
      summary: await summarize(series),
    }
  }

  return {
    async get(path: string, res: ServerResponse) {
      const match = /^\/api\/stability\/([0-9a-f-]+(?:,[0-9a-f-]+)*)\/([2-5])(\/report\.html)?$/.exec(path)
      if (!match) throw new InputError("Unknown stability results.")
      const ids = match[1]!.split(",")
      if (new Set(ids).size !== ids.length) throw new InputError("Name each report once.")
      const found = await results(ids, Number(match[2]))
      if (match[3]) {
        if (found.live) throw new InputError("Wait for the series to finish before downloading it.")
        res.setHeader("Content-Type", "text/html; charset=utf-8")
        res.setHeader("Content-Disposition", 'attachment; filename="qa-stability-' + ids[0]!.slice(0, 8) + '.html"')
        return res.end(page(found.summary))
      }
      res.setHeader("Content-Type", "application/json; charset=utf-8")
      res.end(JSON.stringify(found))
    },
    post(path: string, raw: unknown) {
      if (path === "/api/stability/plan") return preview(raw)
      if (path === "/api/stability/start") return start(raw)
      if (path === "/api/stability/stop") return stop(raw)
      throw new InputError("Unknown stability operation.")
    },
    async close() {
      current?.controller.abort()
      await current?.done.catch(() => {})
    },
  }
}
