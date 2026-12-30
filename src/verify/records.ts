import { chmodSync, existsSync, mkdirSync, rmSync } from "node:fs"
import { join } from "node:path"
import { DatabaseSync } from "node:sqlite"
import { z } from "zod"
import { InputError } from "../model.ts"
import { identity, live } from "../process-owner.ts"
import { parseJson } from "../request-json.ts"
import { workDir } from "../work/artifacts.ts"
import { hash } from "../work/projects.ts"
import { checkedResult, type Verification } from "./result.ts"
import type { Progress } from "./run.ts"

const file = join(workDir, "verifications.sqlite")
let connection: DatabaseSync | undefined
const owner = () => identity(process.pid)
function db() {
  if (connection) return connection
  mkdirSync(workDir, { recursive: true, mode: 0o700 })
  const database = new DatabaseSync(file)
  chmodSync(file, 0o600)
  database.exec("PRAGMA busy_timeout=5000; PRAGMA trusted_schema=OFF")
  database.exec(
    "CREATE TABLE IF NOT EXISTS verification (id TEXT PRIMARY KEY,stamp TEXT NOT NULL, owner TEXT," +
      "progress TEXT NOT NULL, stopped INTEGER NOT NULL DEFAULT 0, ended TEXT, verdict TEXT, result TEXT, error TEXT, selection TEXT)",
  )
  // Older reports have links and verdicts but no complete input to replay.
  const columns = database.prepare("PRAGMA table_info(verification)")
  const old = () => !columns.all().some(({ name }) => name === "selection")
  if (old()) {
    database.exec("BEGIN IMMEDIATE")
    try {
      if (old()) database.exec("ALTER TABLE verification ADD COLUMN selection TEXT")
      database.exec("COMMIT")
    } catch (e) {
      database.exec("ROLLBACK")
      throw e
    }
  }
  database.exec(
    "CREATE UNIQUE INDEX IF NOT EXISTS one_verification ON verification(stamp) WHERE ended IS NULL",
  )
  connection = database
  return database
}
const idSchema = z.uuidv4()

// The coordinator owns only the selection. A separate project worker may
// still be alive after it exits. Do not retry or take over those deliveries.
function recover() {
  const store = db()
  const pending = store.prepare("SELECT id,owner FROM verification WHERE ended IS NULL").all()
  for (const row of pending) {
    if (typeof row.owner === "string" && live(row.owner)) continue
    store
      .prepare("UPDATE verification SET ended=?,error=?,owner=NULL WHERE id=? AND ended IS NULL AND owner=?")
      .run(
        new Date().toISOString(),
        "Verification was interrupted. Check the linked work and recorded runs before trying again.",
        row.id!,
        row.owner!,
      )
  }
}

export function startRecord(p: Progress, selection?: string) {
  recover()
  const created = db()
    .prepare("INSERT OR IGNORE INTO verification(id,stamp,owner,progress,selection) VALUES(?,?,?,?,?)")
    .run(p.id, p.stamp, owner(), JSON.stringify(p), selection ?? null)
  if (!created.changes)
    throw new InputError("This verification is already running. Open the existing request.")
}
export function updateRecord(p: Progress) {
  if (
    !db()
      .prepare("UPDATE verification SET progress=? WHERE id=? AND owner=? AND ended IS NULL")
      .run(JSON.stringify(p), p.id, owner()).changes
  )
    throw new InputError("This process no longer owns the verification.")
}
export function wasStopped(id: string) {
  return !!db().prepare("SELECT stopped FROM verification WHERE id=? AND ended IS NULL").get(id)?.stopped
}
export function finishRecord(id: string, result?: Verification, error?: string) {
  const contents = result ? JSON.stringify(result) : null
  if (result) {
    const { progress } = record(id)
    if (!matches(progress, checkedResult(result)))
      throw new InputError("The final result differs from the submitted work.")
  }
  const saved = db()
    .prepare(
      "UPDATE verification SET ended=?,owner=NULL,verdict=?,result=?,error=?,progress=json_set(progress,'$.digest',?) WHERE id=? AND owner=? AND ended IS NULL",
    )
    .run(
      result?.ended ?? new Date().toISOString(),
      result?.verdict ?? null,
      contents,
      error ?? null,
      contents && hash(contents),
      id,
      owner(),
    )
  if (!saved.changes) throw new InputError("The verification is no longer active.")
}

export type Listing = Progress & {
  phase: "running" | "stopping" | "finished" | "interrupted"
  ended?: string
  recorded?: Verification["verdict"]
  error?: string
  repeatable?: true
}
type Row = {
  progress: string
  stopped: number
  ended: string | null
  verdict: Verification["verdict"] | null
  error: string | null
  repeatable?: number
}
function listing(raw: unknown): Listing {
  const r = raw as Row
  const { digest: _, ...p } = JSON.parse(r.progress) as Progress & { digest?: string }
  return {
    ...p,
    phase: r.ended ? (r.error ? "interrupted" : "finished") : r.stopped ? "stopping" : "running",
    ended: r.ended ?? undefined,
    recorded: r.verdict ?? undefined,
    error: r.error ?? undefined,
    repeatable: r.repeatable ? true : undefined,
  }
}
function matches(p: Progress, v: Verification) {
  return (
    p.id === v.id &&
    p.title === v.title &&
    p.stamp === v.stamp &&
    p.started === v.started &&
    p.targets.length === v.items.length &&
    v.items.every((item, i) => {
      const target = p.targets[i]!
      if (target.kind !== item.kind || target.id !== item.id || target.title !== item.title) return false
      if (item.verdict === "pass" && target.phase !== "measured") return false
      if (item.work !== target.work && (item.work || item.proof)) return false
      const runs = item.rows.flatMap((r) => (r.run ? [r.run] : []))
      return (!runs.length && !item.proof) || JSON.stringify(runs) === JSON.stringify(target.runs ?? [])
    })
  )
}
export function latestRecords(limit = 50) {
  if (!existsSync(file)) return []
  recover()
  return db()
    .prepare(
      "SELECT progress,stopped,ended,verdict,error,selection IS NOT NULL AND result IS NOT NULL AS repeatable FROM verification ORDER BY rowid DESC LIMIT ?",
    )
    .all(limit)
    .map(listing)
}
// Only what each report recorded, for an index that never judges evidence.
// A result that cannot be read adds no detail. Opening it explains why.
export type Recorded = Pick<Verification["items"][number], "verdict" | "work"> & {
  rows: Pick<Verification["items"][number]["rows"][number], "id" | "status">[]
}
export function recordedOutcomes(ids: string[]) {
  const found = new Map<string, Recorded[]>()
  if (!existsSync(file)) return found
  const rows = db()
    .prepare("SELECT id,result FROM verification WHERE result IS NOT NULL AND id IN (SELECT value FROM json_each(?))")
    .all(JSON.stringify(ids))
  for (const { id, result } of rows) {
    try {
      const { items } = JSON.parse(String(result)) as Verification
      found.set(String(id), items.map(({ verdict, work, rows }) => ({
        verdict,
        work,
        rows: rows.map(({ id, status }) => ({ id, status })),
      })))
    } catch {
      continue
    }
  }
  return found
}

// A suite covers several deployments, so match the subject at any position.
// Read only progress here. Its recorded verdict belongs to the whole report.
// Callers must open a record to check its digest before relying on a result.
export function deploymentRecords(subject?: { kind: string; id: string }, limit = 500) {
  if (!existsSync(file)) return []
  recover()
  const where = subject
    ? "EXISTS (SELECT 1 FROM json_each(progress,'$.targets') AS t " +
      "WHERE json_extract(t.value,'$.kind')=? AND json_extract(t.value,'$.id')=?)"
    : "json_extract(progress,'$.targets[0].kind') IN ('environment','android')"
  return db()
    .prepare(
      "SELECT progress,stopped,ended,verdict,error FROM verification WHERE " +
        where +
        " ORDER BY rowid DESC LIMIT ?",
    )
    .all(...(subject ? [subject.kind, subject.id] : []), limit)
    .map(listing)
}
export function record(id: string) {
  if (!existsSync(file)) throw new InputError("Verification not found.")
  recover()
  const raw =
    id === "latest"
      ? db().prepare("SELECT * FROM verification ORDER BY rowid DESC LIMIT 1").get()
      : db().prepare("SELECT * FROM verification WHERE id=?").get(idSchema.parse(id))
  if (!raw) throw new InputError("Verification not found.")
  const progress = listing({ ...raw, repeatable: Number(!!(raw.selection && raw.result)) })
  const contents = raw.result && String(raw.result)
  const digest = parseJson(String(raw.progress)).digest
  if (digest && (!contents || digest !== hash(contents)))
    throw new InputError(
      "The verification record changed since completion. Check the original work and browser runs.",
    )
  const result = contents ? checkedResult(parseJson(contents)) : undefined
  if (
    raw.id !== progress.id ||
    raw.stamp !== progress.stamp ||
    (result &&
      (!matches(progress, result) || result.ended !== progress.ended || result.verdict !== progress.recorded))
  )
    throw new InputError("The verification record could not be matched to its request.")
  return { progress, result, selection: typeof raw.selection === "string" ? raw.selection : undefined }
}

export function reportAvailable(id: string) {
  return !!db().prepare("SELECT 1 FROM verification WHERE id=? AND result IS NOT NULL").get(id)
}
// Completed reports that were started as a repeat of this exact report. A
// repeat keeps the order of its targets, so an index finds the same journey.
// Its verdict can differ from its suite's.
export function repeatsOf(id: string, index = 0, limit = 10) {
  return db()
    .prepare(
      "SELECT id,json_extract(progress,'$.started') AS started,verdict AS recorded,json_extract(result,?) AS phone " +
        "FROM verification WHERE CASE WHEN json_valid(result) THEN json_extract(result,'$.previous.id') END=? ORDER BY rowid DESC LIMIT ?",
    )
    .all("$.items[" + index + "].verdict", id, limit)
    .map((r) => ({ ...r }) as { id: string; started: string; recorded: Verification["verdict"]; phone: Verification["verdict"] })
}
export function requestStop(id: string) {
  const { progress } = record(idSchema.parse(id))
  if (
    !db().prepare("UPDATE verification SET stopped=1 WHERE id=? AND ended IS NULL").run(progress.id).changes
  )
    throw new InputError("This verification already ended.")
  return record(id).progress
}
export function forget(id: string) {
  idSchema.parse(id)
  recover()
  if (!db().prepare("SELECT 1 FROM verification WHERE id=?").get(id))
    throw new InputError("Verification not found.")
  if (!db().prepare("DELETE FROM verification WHERE id=? AND ended IS NOT NULL").run(id).changes)
    throw new InputError("Wait for this verification to finish before removing it.")
  rmSync(join(workDir, "android", id), { recursive: true, force: true })
  return { id, removed: true }
}
