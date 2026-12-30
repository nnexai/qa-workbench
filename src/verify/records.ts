import { chmodSync, existsSync, mkdirSync, rmSync } from "node:fs"
import { join } from "node:path"
import { DatabaseSync, type SQLOutputValue } from "node:sqlite"
import { z } from "zod"
import { InputError, key } from "../model.ts"
import { readDevice } from "../android/emulator/device.ts"
import type { EmulatorId } from "../android/emulator/profile.ts"
import { identity, live } from "../process-owner.ts"
import { parseJson } from "../request-json.ts"
import { runLimit } from "../stability/types.ts"
import { workDir } from "../work/artifacts.ts"
import { hash } from "../work/projects.ts"
import { selections } from "./deployments.ts"
import { releaseConfirmed } from "./release-window-types.ts"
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
  // Which reports one stability series started, in order. A row outlives its
  // report, so a removed attempt stays a known gap in the comparison.
  database.exec(
    "CREATE TABLE IF NOT EXISTS series_report (report TEXT PRIMARY KEY, series TEXT NOT NULL, " +
      "number INTEGER NOT NULL, runs INTEGER NOT NULL, UNIQUE(series,number))",
  )
  // The builds each ended report tested, so that a poll can date a build without
  // reading old results. A row goes with its report, whichever way that is
  // removed. Reports that ended without one are read once.
  database.exec(
    "CREATE TABLE IF NOT EXISTS tested_builds (report TEXT PRIMARY KEY REFERENCES verification(id) ON DELETE CASCADE, " +
      "started TEXT NOT NULL, builds TEXT NOT NULL)",
  )
  connection = database
  return database
}
const idSchema = z.uuidv4()

// The tests a target set out to run, in the private selection of its record.
export const plannedSchema = z.array(
  z.strictObject({ id: key, definition: z.string().regex(/^[0-9a-f]{64}$/).optional() }),
)
export type Planned = z.infer<typeof plannedSchema>
export const seal = (id: string, stamp: string, json: string) => hash(id + "/" + stamp + "/" + json) + ":" + json
export function unseal(id: string, stamp: string, selection: string) {
  const json = selection.slice(65)
  return seal(id, stamp, json) === selection ? json : undefined
}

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

export type Place = { series: string; number: number; runs: number }
export function startRecord(p: Progress, selection?: string, place?: Place) {
  recover()
  const store = db()
  // A report of a series is never stored without its place in it.
  store.exec("BEGIN IMMEDIATE")
  try {
    const created = store
      .prepare("INSERT OR IGNORE INTO verification(id,stamp,owner,progress,selection) VALUES(?,?,?,?,?)")
      .run(p.id, p.stamp, owner(), JSON.stringify(p), selection ?? null)
    if (!created.changes)
      throw new InputError("This verification is already running. Open the existing request.")
    if (place)
      store
        .prepare("INSERT INTO series_report(report,series,number,runs) VALUES(?,?,?,?)")
        .run(p.id, place.series, place.number, place.runs)
    store.exec("COMMIT")
  } catch (e) {
    store.exec("ROLLBACK")
    throw e
  }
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
      if (target.package && item.android && target.package !== item.android.package) return false
      if (item.verdict === "pass" && target.phase !== "measured") return false
      if (item.work !== target.work && (item.work || item.proof)) return false
      const runs = item.rows.flatMap((r) => (r.run ? [r.run] : []))
      return (!runs.length && !item.proof) || JSON.stringify(runs) === JSON.stringify(target.runs ?? [])
    })
  )
}
// The header follows the parent report even when its current step has no
// browser (an emulator, an API or a release check). Don't load past results.
export function activeVerification() {
  if (!existsSync(file)) return
  recover()
  const rows = db()
    .prepare("SELECT id,stopped FROM verification WHERE ended IS NULL ORDER BY rowid DESC LIMIT 2")
    .all()
  const id = idSchema.safeParse(rows[0]?.id)
  if (!id.success) return
  return { id: id.data, multiple: rows.length > 1, stopping: rows.every((r) => !!r.stopped) }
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
// What each report recorded, for an index that never judges evidence files.
// "answer" is the most a row can say about its check. A pass without proof or
// a confirmed release says nothing.
type Item = Verification["items"][number]
type Status = Item["rows"][number]["status"]
export type Recorded = {
  // False if the report or its saved selection changed since it was written.
  intact: boolean
  planned?: (Planned | undefined)[]
  // The app file or named release each target was meant to test.
  builds?: (string | undefined)[]
  // The exact steps each target was meant to run. For a phone they name its app.
  identities?: (string | undefined)[]
  items?: (Pick<Item, "verdict"> & {
    journey?: string
    emulator?: EmulatorId
    package?: string
    build?: string
    release?: { expected: string; confirmed: boolean }
    apk?: { version: string; sha256: string }
    rows: { id: string; status: Status; answer: Status; definition?: string; run?: string }[]
  })[]
}
const siteBuild = (id: string, expected?: string) => expected && id + "@" + expected
function answer(v: Verification, item: Item, row: Item["rows"][number]): Status {
  if (row.status !== "pass" && row.status !== "review") return row.status
  if (!releaseConfirmed(v, item)) return "inconclusive"
  const browser = item.kind === "environment" || item.kind === "collection"
  // A stale saved test can be marked for review at preview time. Without a
  // run that review is a setup issue, not a new observation of the failure.
  if (browser && (!row.run || !item.proof)) return "inconclusive"
  if (row.status === "review") return "review"
  if (!item.proof) return "inconclusive"
  return browser && row.reason ? "review" : "pass"
}
function outcome(raw: Stored): Recorded {
  let result: Verification | undefined
  try {
    result = checked(raw).result
  } catch {
    return { intact: false }
  }
  let planned: Recorded["planned"]
  let builds: Recorded["builds"]
  let identities: Recorded["identities"]
  let intact = true
  if (typeof raw.selection === "string")
    try {
      const { input, bindings } = JSON.parse(unseal(String(raw.id), String(raw.stamp), raw.selection) ?? "")
      builds = selections(input).map((s) => ("environment" in s ? siteBuild(s.environment, s.release?.expected) : undefined))
      const saved = z.array(z.object({ tests: plannedSchema.optional(), identity: z.string().optional() })).parse(bindings)
      planned = saved.map((b) => b.tests)
      identities = saved.map((b) => b.identity)
    } catch {
      intact = false
    }
  const items = result?.items.map((item, i) => {
    const definitions = new Map(planned?.[i]?.map((t) => [t.id, t.definition]))
    return {
      verdict: item.verdict,
      journey: item.android?.identity,
      emulator: item.android && readDevice(item.android.device).emulator,
      package: item.android?.package,
      release: item.release && { expected: item.release.plan.expected, confirmed: releaseConfirmed(result, item) },
      apk: item.android && { version: item.android.version, sha256: item.android.sha256 },
      build: item.android
        ? item.android.package + "@" + item.android.sha256
        : siteBuild(item.id, item.release?.plan.expected),
      rows: item.rows.map((row) => ({
        id: row.id,
        status: row.status,
        answer: answer(result, item, row),
        definition: definitions.get(row.id),
        run: row.run,
      })),
    }
  })
  return { intact, planned, builds, identities, items }
}
// The index is polled. Hash each ended record every time, but validate it only
// when its contents are new. Keep nothing beyond the reports just requested.
let outcomes = new Map<string, { key: string; value: Recorded }>()
const outcomeColumns = "id,stamp,progress,stopped,ended,verdict,error,result,selection"
export function recordedOutcomes(ids: string[]) {
  const latest: typeof outcomes = new Map()
  if (existsSync(file)) {
    const rows = db()
      .prepare(
        "SELECT " + outcomeColumns + " FROM verification " +
          "WHERE ended IS NOT NULL AND id IN (SELECT value FROM json_each(?))",
      )
      .all(JSON.stringify(ids))
    for (const row of rows) {
      const id = String(row.id)
      const key = hash(Object.values(row).join("\n"))
      const known = outcomes.get(id)
      latest.set(id, known?.key === key ? known : { key, value: outcome(row) })
    }
  }
  outcomes = latest
  return new Map([...latest].map(([id, { value }]) => [id, value]))
}

// Runs start only after the release matched, and only a measured phone has a
// journey. The build was there even if nothing usable came back.
function testedBuilds(raw: Stored) {
  const { intact, items, builds } = outcome(raw)
  if (!intact) return
  const { targets } = listing(raw)
  return targets.flatMap((t, i) => {
    const item = items?.[i]
    const build = item?.build ?? builds?.[i]
    return build && (item?.journey || t.runs?.length) ? [build] : []
  })
}
// A damaged report names no build. Try it once per process, not on every poll.
let damaged = new Set<string>()
function indexBuilds() {
  const store = db()
  // Compare the two ID indexes first. The end date can lie behind long progress.
  const missing = store
    .prepare(
      "SELECT id FROM verification WHERE id IN (SELECT id FROM verification EXCEPT SELECT report FROM tested_builds) " +
        "AND ended IS NOT NULL",
    )
    .all()
    .map((row) => String(row.id))
  damaged = new Set(missing.filter((id) => damaged.has(id)))
  const unread = missing.filter((id) => !damaged.has(id))
  const read = store.prepare("SELECT " + outcomeColumns + " FROM verification WHERE id=?")
  // Another process can remove the report in the meantime. Then add nothing.
  const add = store.prepare(
    "INSERT OR IGNORE INTO tested_builds(report,started,builds) " +
      "SELECT id,json_extract(progress,'$.started'),? FROM verification WHERE id=?",
  )
  // The first poll after an update reads the whole history. Read before taking
  // the lock and write in batches, so other processes can still save results.
  for (let i = 0; i < unread.length; i += 100) {
    const found: [string, string][] = []
    for (const id of unread.slice(i, i + 100)) {
      const raw = read.get(id)
      const builds = raw && testedBuilds(raw)
      if (builds) found.push([JSON.stringify(builds), id])
      else if (raw) damaged.add(id)
    }
    store.exec("BEGIN IMMEDIATE")
    try {
      for (const values of found) add.run(...values)
      store.exec("COMMIT")
    } catch (e) {
      store.exec("ROLLBACK")
      throw e
    }
  }
}
// When each build was first tested, over every report that still exists. The
// answer must not depend on how many reports the caller lists.
export function firstTested() {
  if (!existsSync(file)) return new Map<string, string>()
  indexBuilds()
  const rows = db()
    .prepare("SELECT value AS build,MIN(started) AS started FROM tested_builds,json_each(builds) GROUP BY value")
    .all()
  return new Map(rows.map((row) => [String(row.build), String(row.started)]))
}

// Android journeys always come first in a report. This names the build and
// journey each target tested, but it does not check the record. Callers must
// open a record before showing its result.
export type PhoneRecord = Listing & {
  tested: { package: string | null; sha256: string | null; identity: string | null; device: string | null }[]
}
export function phoneRecords(limit: number): PhoneRecord[] {
  if (!existsSync(file)) return []
  recover()
  const field = (name: string) => "'" + name + "',json_extract(t.value,'$.android." + name + "')"
  return db()
    .prepare(
      "SELECT progress,stopped,ended,verdict,error,(SELECT json_group_array(json_object(" +
        ["package", "sha256", "identity", "device"].map(field).join(",") +
        ")) FROM json_each(CASE WHEN json_valid(result) THEN result ELSE '{}' END,'$.items') AS t) AS tested " +
        "FROM verification WHERE json_extract(progress,'$.targets[0].kind')='android' ORDER BY rowid DESC LIMIT ?",
    )
    .all(limit)
    .map((r) => ({ ...listing(r), tested: JSON.parse(String(r.tested)) }))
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
// Which report each browser or API run belongs to. Progress holds only IDs, so
// this covers every report without reading a result or its evidence.
export type RunReport = {
  id: string
  title: string
  status: Verification["verdict"] | Listing["phase"]
  targets: { kind: Progress["targets"][number]["kind"]; id: string; runs: string[] }[]
}
export function runReports(): RunReport[] {
  if (!existsSync(file)) return []
  recover()
  return db()
    .prepare(
      "SELECT progress,stopped,ended,verdict,error FROM verification WHERE EXISTS " +
        "(SELECT 1 FROM json_each(progress,'$.targets') AS t WHERE json_array_length(t.value,'$.runs')>0) ORDER BY rowid DESC",
    )
    .all()
    .map(listing)
    .map((r) => ({
      id: r.id,
      title: r.title,
      status: r.recorded ?? r.phase,
      targets: r.targets.flatMap(({ kind, id, runs }) => (runs?.length ? [{ kind, id, runs }] : [])),
    }))
}
// The stability series each of these reports was started in, with every report
// that series started so far. Numbers are given out in order, so a series that
// skips one or disagrees with itself was damaged and is not offered at all.
// "reports" can name removed ones.
export type SeriesPlace = { number: number; runs: number; reports: string[] }
const seriesRows = z.array(z.object({
  report: idSchema, series: z.string(), number: z.int(), runs: z.int().min(runLimit.min).max(runLimit.max),
}))
export function seriesOf(ids: string[]) {
  const places = new Map<string, SeriesPlace>()
  if (!existsSync(file)) return places
  const rows = db()
    .prepare(
      "SELECT report,series,number,runs FROM series_report WHERE series IN " +
        "(SELECT series FROM series_report WHERE report IN (SELECT value FROM json_each(?))) ORDER BY series,number",
    )
    .all(JSON.stringify(ids))
  const groups = new Map<unknown, unknown[]>()
  for (const row of rows) groups.set(row.series, [...(groups.get(row.series) ?? []), row])
  for (const group of groups.values()) {
    const { data } = seriesRows.safeParse(group)
    const runs = data?.[0]?.runs
    if (!data || !runs || data.length > runs || data.some((r, i) => r.number !== i + 1 || r.runs !== runs)) continue
    const reports = data.map((r) => r.report)
    for (const { report, number } of data) places.set(report, { number, runs, reports })
  }
  return places
}
type Stored = Record<string, SQLOutputValue>
// The result must be the one this request finished with. Evidence files are
// not read here.
function checked(raw: Stored) {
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
  return { progress, result }
}
export function record(id: string) {
  if (!existsSync(file)) throw new InputError("Verification not found.")
  recover()
  const raw =
    id === "latest"
      ? db().prepare("SELECT * FROM verification ORDER BY rowid DESC LIMIT 1").get()
      : db().prepare("SELECT * FROM verification WHERE id=?").get(idSchema.parse(id))
  if (!raw) throw new InputError("Verification not found.")
  const { progress, result } = checked(raw)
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
