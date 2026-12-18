import { fork } from "node:child_process"
import { randomUUID } from "node:crypto"
import {
  appendFileSync,
  existsSync,
  linkSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs"
import { join } from "node:path"
import { setTimeout as delay } from "node:timers/promises"
import { dataDir, getRun, read, root, runDir, runPath, write } from "./local.ts"
import { InputError, type Listing, type Message, type Plan, type Run } from "./model.ts"
import { resolve, revision } from "./plan.ts"
import { coverage, outcome, summary } from "./results.ts"
import { report } from "./report.ts"
import { saveHandoff } from "./handoff.ts"

const lock = join(dataDir, "active.json")
function persist(r: Run) {
  r.coverage = coverage(r)
  write(join(runPath(r.id), "run.json"), r)
  write(join(runPath(r.id), "summary.json"), summary(r))
}
function finalizeReports(r: Run) {
  writeFileSync(join(runPath(r.id), "report.html"), report(r), { mode: 0o600 })
  saveHandoff(r)
}
export function active(): string | undefined {
  if (!existsSync(lock)) return
  let info
  try {
    info = read(lock)
  } catch {
    return
  }
  if (typeof info.pid !== "number" || info.pid <= 0) throw new InputError("The local run lock is invalid.")
  try {
    process.kill(info.pid, 0)
    return info.id
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== "ESRCH") return info.id
    if (existsSync(join(runPath(info.id), "run.json"))) {
      const r = getRun(info.id)
      if (r.verdict === "running") {
        r.events.push({ at: Date.now(), text: "Run interrupted. The result is incomplete.", kind: "warning" })
        r.verdict = outcome(r, false)
        r.ended = new Date().toISOString()
        persist(r)
        finalizeReports(r)
      }
    }
    if (existsSync(lock) && read(lock).id === info.id) rmSync(lock, { force: true })
  }
}
function acquire(id: string) {
  if (active()) throw new InputError("A run is already in progress. Wait for it or cancel it first.")
  const tmp = join(dataDir, id + ".lock")
  write(tmp, { id, pid: process.pid })
  try {
    linkSync(tmp, lock)
  } catch {
    throw new InputError("Another run is starting.")
  } finally {
    rmSync(tmp, { force: true })
  }
}
function release(id: string) {
  if (existsSync(lock) && read(lock).id === id) rmSync(lock, { force: true })
}
export function cancel(id: string) {
  if (active() !== id) throw new InputError("This run is no longer active.")
  write(join(runPath(id), "cancel.json"), true)
}
export function history(): Listing[] {
  active()
  const listings: Listing[] = []
  for (const id of readdirSync(runDir)) {
    try {
      const file = join(runPath(id), "summary.json")
      if (existsSync(file)) listings.push(read(file))
    } catch {
      /* An incomplete or unrelated directory does not hide other reports. */
    }
  }
  return listings.sort((a, b) => b.started.localeCompare(a.started))
}
export function removeRun(id: string) {
  if (active() === id) throw new InputError("Cancel the active run before removing its data.")
  getRun(id)
  rmSync(runPath(id), { recursive: true, force: true })
}
export function replay(id: string): Plan {
  const p = getRun(id).plan
  if (p.revision !== revision(resolve(p.target), p.checks))
    throw new InputError("The environment or recipe changed since this run. Review a new plan.")
  return {
    ...p,
    models: {},
    source: "explicit",
    request: { ...p.request, usePi: false },
    warnings: p.warnings.filter((w) => !w.startsWith("Configured roles")),
  }
}
export type Options = {
  allowCommit?: boolean
  previous?: string
  onChange?: (r: Run) => void
  timeoutMs?: number
}
export function start(plan: Plan, opts: Options = {}) {
  if (plan.effect === "commit" && !opts.allowCommit)
    throw new InputError("This plan submits a transaction. Authorize this one execution explicitly.")
  if (plan.revision !== revision(resolve(plan.target), plan.checks))
    throw new InputError("Environment changed. Refresh the plan first.")
  const id = randomUUID()
  acquire(id)
  const dir = runPath(id)
  const r: Run = {
    id,
    plan,
    previous: opts.previous,
    started: new Date().toISOString(),
    verdict: "running",
    events: [],
    rows: [],
    notes: {},
    coverage: { reached: 0, required: 0, missing: [] },
  }
  const update = (m: Message) => {
    if (m.type === "event") r.events.push(m.event)
    if (m.type === "browser") r.browser = m.version
    if (m.type === "note") r.notes[m.role] = m.text
    if (m.type === "row") r.rows.push(m.row)
    persist(r)
    appendFileSync(join(dir, "events.jsonl"), JSON.stringify(m) + "\n", { mode: 0o600 })
    opts.onChange?.(r)
  }
  const log = (text: string, warning = false) =>
    update({ type: "event", event: { at: Date.now(), kind: warning ? "warning" : "system", text } })
  let child
  try {
    log("Started the browser worker.")
    child = fork(join(root, "src/worker.ts"), [], {
      cwd: root,
      stdio: ["ignore", "ignore", "ignore", "ipc"],
      execArgv: [],
    })
  } catch (e) {
    release(id)
    throw e
  }
  let finished = false,
    cancelled = false,
    stopping = false,
    kill: NodeJS.Timeout | undefined
  const stop = (user = true) => {
    if (stopping || child.exitCode !== null) return
    stopping = true
    cancelled = user
    log(
      user
        ? "Cancellation requested. No further checks will start."
        : "Time budget exhausted. No retry was attempted.",
      true,
    )
    child.kill("SIGTERM")
    kill = setTimeout(() => child.kill("SIGKILL"), 4000)
  }
  const timeout = setTimeout(
    () => stop(false),
    opts.timeoutMs ??
      Math.min(
        600000,
        (plan.effect === "commit" ? 150000 : 60000) +
          plan.widths.length * plan.checks.length * 30000 +
          Object.keys(plan.models).length * 48000,
      ),
  )
  const poll = setInterval(() => {
    if (existsSync(join(dir, "cancel.json"))) stop()
  }, 250)
  const done = new Promise<Run>((resolveRun, reject) => {
    child.on("message", (m: Message) => {
      if (m.type === "finished") finished = true
      else update(m)
    })
    child.on("error", () => {
      log("The worker could not start.", true)
    })
    child.once("close", (status) => {
      clearTimeout(timeout)
      clearInterval(poll)
      clearTimeout(kill)
      try {
        const complete = finished && status === 0 && !stopping
        if (!complete && !stopping) log("Worker ended before completing the plan.", true)
        r.ended = new Date().toISOString()
        r.verdict = outcome(r, complete, cancelled)
        log(`Run ended · ${r.verdict}`)
        finalizeReports(r)
        resolveRun(r)
      } catch (e) {
        reject(e)
      } finally {
        release(id)
      }
    })
  })
  child.send({ id, plan })
  return { id, done, stop }
}
export async function* changes(id: string, signal: AbortSignal) {
  const file = join(runPath(id), "run.json")
  let previous = ""
  while (!signal.aborted) {
    const data = readFileSync(file, "utf8")
    if (data !== previous) {
      previous = data
      const run = JSON.parse(data) as Run
      yield run
      if (run.verdict !== "running") return
    }
    await delay(250)
  }
}
