import { randomUUID } from "node:crypto"
import { chmodSync, existsSync, mkdirSync, readFileSync } from "node:fs"
import { join } from "node:path"
import { DatabaseSync } from "node:sqlite"
import { z } from "zod"
import { InputError } from "../model.ts"
import { assessed, evidenceDir, workDir } from "./artifacts.ts"
import { cleanDirectory } from "./cleanup.ts"
import { selection } from "./summary.ts"
import { advances } from "./git.ts"
import { hash, project as registration } from "./projects.ts"
import { summary, type Order, type Patch, type Summary, type Work, type WorkPlan } from "./types.ts"

const file = join(workDir, "queue.sqlite")
export const scratch = (id: string) => join(workDir, "scratch", z.uuidv4().parse(id))
let connection: DatabaseSync | undefined
function store() {
  if (connection) return connection
  mkdirSync(workDir, { recursive: true, mode: 0o700 })
  const db = new DatabaseSync(file)
  chmodSync(file, 0o600)
  db.exec("PRAGMA busy_timeout=5000")
  db.exec("PRAGMA trusted_schema=OFF")
  db.exec("PRAGMA foreign_keys=ON")
  // The sequence (rowid) determines FIFO order even for simultaneous arrivals.
  db.exec(
    "CREATE TABLE IF NOT EXISTS work (id TEXT PRIMARY KEY, project TEXT NOT NULL, delivery TEXT," +
      " verdict TEXT NOT NULL, owner TEXT, detail TEXT NOT NULL, summary TEXT NOT NULL, UNIQUE(project,delivery))",
  )
  db.exec("CREATE INDEX IF NOT EXISTS work_state ON work(verdict)")
  db.exec("CREATE INDEX IF NOT EXISTS work_project ON work(project)")
  db.exec("CREATE UNIQUE INDEX IF NOT EXISTS one_worker ON work(verdict) WHERE verdict='running'")
  db.exec(
    "CREATE TABLE IF NOT EXISTS patches (id TEXT PRIMARY KEY REFERENCES work(id) ON DELETE CASCADE, bytes BLOB NOT NULL)",
  )
  connection = db
  return db
}
function edit<T>(action: (db: DatabaseSync) => T): T {
  const db = store()
  db.exec("BEGIN IMMEDIATE")
  try {
    const result = action(db)
    db.exec("COMMIT")
    return result
  } catch (e) {
    db.exec("ROLLBACK")
    throw e
  }
}

// Include the boot and start ticks on Linux. A recycled PID isn't the owner.
function identity(pid: number) {
  try {
    const stat = readFileSync("/proc/" + pid + "/stat", "utf8")
    const fields = stat.slice(stat.lastIndexOf(")") + 2).split(" ")
    if (fields[0] === "Z" || fields[0] === "X") return ""
    return [pid, fields[19], readFileSync("/proc/sys/kernel/random/boot_id", "utf8").trim()].join("/")
  } catch {
    return String(pid)
  }
}
function live(owner: string) {
  const pid = Number(owner.split("/")[0])
  if (!Number.isSafeInteger(pid) || pid <= 0) return false
  try {
    process.kill(pid, 0)
  } catch (e) {
    return (e as NodeJS.ErrnoException).code !== "ESRCH"
  }
  const who = identity(pid)
  return who === owner || who === String(pid)
}
type Row = { detail: string; owner: string | null }
function get(row: unknown): Work {
  if (!row) throw new InputError("Work item not found.")
  return JSON.parse((row as Row).detail)
}
function update(db: DatabaseSync, item: Work, owner: string | null) {
  db.prepare("UPDATE work SET verdict=?, owner=?, detail=?, summary=? WHERE id=?").run(
    item.verdict,
    owner,
    JSON.stringify(item),
    JSON.stringify(summary(item)),
    item.id,
  )
}
function recover(db: DatabaseSync) {
  const row = db.prepare("SELECT detail, owner FROM work WHERE verdict='running'").get() as Row | undefined
  if (!row) return false
  if (row.owner && live(row.owner)) return true
  const w = get(row)
  try {
    cleanDirectory(scratch(w.id))
  } catch {
    w.error = "Temporary project files could not be removed."
  }
  w.verdict = w.stopped ? "cancelled" : w.results.some((c) => c.outcome === "fail") ? "fail" : "inconclusive"
  w.error =
    "Worker stopped during verification. Completed attempts are retained. " +
    (w.error ?? "The item was not repeated.")
  w.ended = new Date().toISOString()
  delete w.current
  update(db, w, null)
  return false
}
export function readyToRun() {
  if (!existsSync(file)) return false
  // An interrupted last item needs recovery even if no new delivery follows.
  // This is a hint only. claim() still assigns the next owner under a write lock.
  recoverIfNeeded()
  return !!store()
    .prepare(
      "SELECT 1 FROM work WHERE verdict='queued' AND NOT EXISTS (SELECT 1 FROM work WHERE verdict='running') LIMIT 1",
    )
    .get()
}

// Do this both before accessing the checkout and inside the enqueue
// transaction. Redeliveries still work after a branch is deleted, and the
// second check covers a concurrent writer between lookup and insertion.
export function redelivery(order: Order, previous?: string, patch?: Patch) {
  if (!order.key || !existsSync(file)) return
  const match = store()
    .prepare("SELECT detail FROM work WHERE project=? AND delivery=?")
    .get(order.project, order.key)
  if (!match) return
  const w = get(match)
  if (
    JSON.stringify(w.plan.order) !== JSON.stringify(order) ||
    previous !== w.previous ||
    patch?.sha256 !== w.plan.source.patch?.sha256 ||
    patch?.origin !== w.plan.source.patch?.origin
  )
    throw new InputError("That delivery key belongs to a different work order.")
  return w
}

export function patchFor(item: Work) {
  const p = item.plan.source.patch
  if (!p) throw new InputError("This work did not run a patch trial.")
  const input = store().prepare("SELECT bytes FROM patches WHERE id=?").get(item.id)?.bytes
  if (input instanceof Uint8Array && input.length === p.size && hash(Buffer.from(input)) === p.sha256)
    return { origin: p.origin, bytes: Buffer.from(input) }
  throw new InputError("The original patch is unavailable or changed.")
}

export function enqueue(
  plan: WorkPlan,
  previous?: string,
  onlyIdle: boolean | ReadonlySet<string> = false,
  bytes?: Buffer,
) {
  return edit((db) => {
    const { project, key } = plan.order
    const existing = redelivery(plan.order, previous, plan.source.patch)
    if (existing) return existing
    if (
      onlyIdle &&
      db
        .prepare("SELECT id FROM work WHERE project=? AND verdict IN ('queued','running')")
        .all(project)
        .some((row) => onlyIdle === true || !onlyIdle.has(String(row.id)))
    )
      throw new InputError("Work already pending.")
    const w: Work = {
      format: "qa.work/v1",
      id: randomUUID(),
      submitted: new Date().toISOString(),
      verdict: "queued",
      plan,
      previous,
      results: [],
    }
    if (plan.order.criteria && !plan.source.patch) {
      w.request = w.id
      if (previous) {
        const prior = get(db.prepare("SELECT detail FROM work WHERE id=?").get(previous))
        if (prior.plan.reference && plan.reference?.commit !== prior.plan.reference.commit)
          throw new InputError(
            "Keep the original reference commit for this request. Start separate work for a different comparison.",
          )
        if (
          !prior.ended ||
          prior.plan.order.project !== project ||
          prior.plan.source.patch ||
          prior.plan.order.brief !== plan.order.brief ||
          JSON.stringify(prior.plan.order.criteria?.map((c) => c.text)) !==
            JSON.stringify(plan.order.criteria.map((c) => c.text))
        )
          throw new InputError("A follow-up must keep the original project's complete list of criteria.")
        w.request = prior.request ?? prior.id
        const latest = db
          .prepare(
            "SELECT id FROM work WHERE project=? AND (id=? OR json_extract(detail,'$.request')=?) AND verdict!='cancelled' ORDER BY rowid DESC LIMIT 1",
          )
          .get(project, w.request, w.request)
        if (latest && latest.id !== (prior.verdict === "cancelled" ? prior.previous : prior.id))
          throw new InputError("A newer follow-up exists. Open the latest request before revising it.")
        if (
          prior.plan.source.commit !== plan.source.commit &&
          !advances(registration(project).root, prior.plan.source.commit, plan.source.commit)
        )
          throw new InputError(
            "A request can only advance to a descendant of its tested commit. Use qa work run for an independent measurement.",
          )
      }
    }
    db.prepare("INSERT INTO work(id,project,delivery,verdict,detail,summary) VALUES (?,?,?,?,?,?)").run(
      w.id,
      project,
      key ?? null,
      w.verdict,
      JSON.stringify(w),
      JSON.stringify(summary(w)),
    )
    if (plan.source.patch) {
      if (!bytes || hash(bytes) !== plan.source.patch.sha256)
        throw new InputError("The trial patch changed before submission.")
      db.prepare("INSERT INTO patches(id,bytes) VALUES (?,?)").run(w.id, bytes)
    }
    return w
  })
}

export function claim() {
  return edit((db) => {
    if (recover(db)) return
    const row = db.prepare("SELECT detail FROM work WHERE verdict='queued' ORDER BY rowid LIMIT 1").get()
    if (!row) return
    const w = get(row)
    w.started = new Date().toISOString()
    w.verdict = "running"
    update(db, w, identity(process.pid))
    return w
  })
}

function unresolvedFailures(latest: Work, previous: Work[]) {
  const concerns: NonNullable<Work["concerns"]> = []
  // An intact corrective run can settle an old failure even if today's
  // suite has since grown. A replacement test alone never can.
  const passed = new Set<string>()
  for (const item of [latest, ...previous]) {
    const prior = item === latest ? latest : assessed(item)
    for (const check of prior.results) {
      const signature = selection(prior, check)
      if (check.outcome === "pass" && signature && !prior.concerns?.some((c) => c.check === check.id))
        passed.add(signature)
      if (check.outcome !== "fail") continue
      if (concerns.some((c) => c.check === check.id)) continue
      if (!signature || !passed.has(signature))
        concerns.push({
          kind: "changed" as const,
          id: prior.id,
          check: check.id,
          reason: "An earlier failure used different tests or setup.",
        })
      else if (
        latest.plan.source.commit === prior.plan.source.commit &&
        latest.results.some((r) => selection(latest, r) === signature)
      )
        concerns.push({
          kind: "mixed" as const,
          id: prior.id,
          check: check.id,
          reason: "This commit both passed and failed the same check.",
        })
    }
  }
  return concerns
}

// Only earlier rows can support a request at the time it was measured.
// Reassess the supporting files on read along with the latest evidence.
export function reviewed(w: Work, previous?: Work[]): Work {
  if (!w.previous || !w.request || w.verdict !== "pass") return w
  const older =
    previous ??
    store()
      .prepare(
        "SELECT detail FROM work WHERE project=? AND rowid < (SELECT rowid FROM work WHERE id=?) " +
          "AND (id=? OR json_extract(detail,'$.request')=?) AND verdict!='cancelled' ORDER BY rowid DESC",
      )
      .all(w.plan.order.project, w.id, w.request, w.request)
      .map(get)
  const concerns = unresolvedFailures(w, older)
  return concerns.length ? { ...w, concerns, verdict: "review" } : w
}

export function work(id: string): Work {
  if (!existsSync(file)) throw new InputError("Work item not found.")
  const row =
    id === "latest"
      ? store().prepare("SELECT * FROM work ORDER BY rowid DESC LIMIT 1").get()
      : store().prepare("SELECT * FROM work WHERE id=?").get(z.uuidv4().parse(id))
  const w = get(row)
  if (w.verdict === "running" && !live(String(row!.owner))) {
    edit(recover)
    return reviewed(assessed(get(store().prepare("SELECT * FROM work WHERE id=?").get(w.id))))
  }
  return reviewed(assessed(w))
}

function recoverIfNeeded() {
  const running = store().prepare("SELECT owner FROM work WHERE verdict='running'").get()
  if (running && !live(String(running.owner))) edit(recover)
}
export function recent(project?: string, limit = 50, read = assessed): Summary[] {
  if (!existsSync(file)) return []
  recoverIfNeeded()
  return store()
    .prepare("SELECT detail FROM work WHERE (? IS NULL OR project=?) ORDER BY rowid DESC LIMIT ?")
    .all(project ?? null, project ?? null, limit)
    .map((r) => summary(reviewed(read(get(r)))))
}
export function pending(): Summary[] {
  if (!existsSync(file)) return []
  recoverIfNeeded()
  return store()
    .prepare("SELECT summary FROM work WHERE verdict IN ('running','queued') ORDER BY rowid")
    .all()
    .map((r) => JSON.parse(String(r.summary)))
}
export function projectHistory(id: string): Work[] {
  if (!existsSync(file)) return []
  return store().prepare("SELECT detail FROM work WHERE project=? ORDER BY rowid DESC").all(id).map(get)
}
export function requests(project?: string) {
  if (!existsSync(file)) return []
  recoverIfNeeded()
  return store()
    .prepare(
      "SELECT detail FROM work WHERE (? IS NULL OR project=?) AND verdict!='cancelled' " +
        "AND json_type(detail,'$.plan.order.criteria')='array' AND json_type(detail,'$.plan.source.patch') IS NULL ORDER BY rowid DESC",
    )
    .all(project ?? null, project ?? null)
    .map(get)
}

export function stopping(id: string) {
  return !!get(store().prepare("SELECT detail FROM work WHERE id=?").get(id)).stopped
}

// A stop can race a new attempt or its final write. It wins until completion
// commits, and a delayed worker can never overwrite a recovered item.
export function checkpoint(w: Work) {
  edit((db) => {
    const row = db.prepare("SELECT detail, owner FROM work WHERE id=?").get(w.id)
    if (!row || row.owner !== identity(process.pid))
      throw new InputError("This worker no longer owns the item.")
    if (get(row).stopped) {
      w.stopped = true
      if (w.ended) w.verdict = "cancelled"
    }
    update(db, w, w.ended ? null : String(row.owner))
  })
}
export function stopWork(id: string) {
  // Commit an interruption even when the stop itself will report "finished".
  recoverIfNeeded()
  return edit((db) => {
    const row = db.prepare("SELECT * FROM work WHERE id=?").get(z.uuidv4().parse(id))
    const w = get(row)
    if (w.ended) throw new InputError("This work has already finished.")
    w.stopped = true
    if (w.verdict === "queued") {
      w.verdict = "cancelled"
      w.ended = new Date().toISOString()
    }
    update(db, w, row!.owner as string | null)
    return summary(w)
  })
}
export function deleteWork(id: string) {
  recoverIfNeeded()
  const w = get(store().prepare("SELECT detail FROM work WHERE id=?").get(z.uuidv4().parse(id)))
  if (!w.ended) throw new InputError("Stop the item and wait for it to finish before removing it.")
  // Completed IDs are never reassigned. Keep the receipt and patch until disk
  // cleanup succeeds, without holding the queue's write lock during removal.
  try {
    cleanDirectory(scratch(id))
    cleanDirectory(evidenceDir(id))
  } catch {
    throw new InputError("Could not remove all work files. Check file permissions and retry removal.")
  }
  edit((db) => db.prepare("DELETE FROM work WHERE id=?").run(id))
  return { id, removed: true }
}
