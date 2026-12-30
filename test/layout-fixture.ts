import { temp } from "./support.ts"
import { directory, git } from "./work-fixture.ts"
import { randomUUID } from "node:crypto"
import { cpSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { editCollection } from "../src/collections.ts"
import { getRun, init, read, runPath, saveConfig, write } from "../src/local.ts"
import { editMarker } from "../src/marker.ts"
import { configSchema, type Listing } from "../src/model.ts"
import { plan } from "../src/plan.ts"
import { start } from "../src/run.ts"
import { inspectProject, installProject } from "../src/work/projects.ts"

const goals = [
  "Search keeps its filters after a reload",
  "A removed traveller frees the selection",
  "The order total includes the discount",
  "Save and remove an article across reloads",
  "Both tickets follow the selected fare when the connection changes",
]
const verdicts = ["pass", "fail", "pass", "review", "pass", "inconclusive"] as const
const targets = ["reader", "storefront-staging", "timetable", "playground"]

// One real browser run provides the evidence. Copies with their own time, goal
// and outcome make a long history without opening a browser for each of them.
export async function longHistory(count: number, pins: number) {
  init()
  saveConfig(
    configSchema.parse({
      environments: { storefront: { url: "http://127.0.0.1:9/", description: "Isolated layout fixture" } },
      models: {},
    }),
  )
  const p = await plan({
    target: "control",
    goal: "The opening page is ready",
    checks: ["render", "layout"],
    widths: [390, 1280],
  })
  const source = await start(p).done
  const first = Date.parse(source.started)
  const ids = [source.id]
  for (let i = 1; i < count; i++) {
    const id = randomUUID()
    const started = new Date(first - i * 47 * 60_000).toISOString()
    const ended = new Date(first - i * 47 * 60_000 + 4200 + i * 130).toISOString()
    const verdict = verdicts[i % verdicts.length]!
    const goal = goals[i % goals.length]! + " · " + i
    const target = targets[i % targets.length]!
    cpSync(runPath(source.id), runPath(id), { recursive: true })
    const run = getRun(id)
    write(join(runPath(id), "run.json"), {
      ...run,
      id,
      started,
      ended,
      verdict,
      plan: { ...run.plan, goal, target, request: { ...run.plan.request, goal, target } },
    })
    const file = join(runPath(id), "summary.json")
    const listing: Listing = read(file)
    write(file, { ...listing, id, started, ended, verdict, goal, target, durationMs: 4200 + i * 130 })
    ids.push(id)
  }
  // The oldest records are pinned, so the list order differs from the dates.
  for (const [i, id] of ids.slice(-pins).entries())
    editMarker({ id, pinned: true, title: "Release review " + (i + 1) })
  editCollection({ op: "create", id: "autumn", title: "Autumn release", runs: ids.slice(20, 24) })
  return ids
}

export function projectWithFaults(id: string, name: string, faults = 2) {
  init()
  const dir = directory()
  git(dir, "init", "-q")
  const names = Array.from({ length: faults }, (_, i) => "value" + i)
  writeFileSync(join(dir, "values.mjs"), names.map((n) => `export const ${n}=1\n`).join(""))
  git(dir, "add", ".")
  git(dir, "commit", "-qm", "Add values")
  installProject(
    inspectProject(dir, {
      id,
      profile: {
        format: "qa.project/v1",
        name,
        checks: [{ id: "values", title: "Values add up", report: "tap", command: ["node", "--test"] }],
        controls: names.map((n) => ({
          id: n,
          check: "values",
          title: "Change " + n,
          path: "values.mjs",
          before: n + "=1",
          after: n + "=2",
          failure: "sum",
        })),
      },
    }).project,
  )
}
export { temp }
