import { randomUUID } from "node:crypto"
import { chmodSync, existsSync, mkdirSync } from "node:fs"
import { join } from "node:path"
import { DatabaseSync } from "node:sqlite"
import { z } from "zod"
import { InputError } from "../model.ts"
import { identity, live } from "../process-owner.ts"
import { assessed, evidenceDir, workDir } from "./artifacts.ts"
import { cleanDirectory } from "./cleanup.ts"
import { controlResult } from "./control-result.ts"
import { selection } from "./summary.ts"
import { ancestry, unresolved } from "./history.ts"
import { advances } from "./git.ts"
import { hash, project as registration } from "./projects.ts"
import { summary, type Order, type Patch, type Summary, type Work, type WorkPlan } from "./types.ts"

const file = join(workDir, "queue.sqlite")
export const scratch = (id: string) => join(workDir, "scratch", z.uuidv4().parse(id))
let connection: DatabaseSync | undefined
const chronology =
  "(SELECT rowid AS pos,id,project,verdict,detail FROM work UNION ALL " +
  "SELECT pos,id,project,'removed',detail FROM withdrawn)"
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
  db.exec("CREATE TABLE IF NOT EXISTS withdrawn (pos INTEGER PRIMARY KEY,id TEXT,project TEXT,detail TEXT)")
  // Private patches do not belong in product history. Only remember an
  // older suggestion while its original and the trial itself both exist.
  db.exec(
    "CREATE TABLE IF NOT EXISTS superseded_trials (" +
      "trial TEXT PRIMARY KEY REFERENCES work(id) ON DELETE CASCADE, " +
      "original TEXT NOT NULL REFERENCES work(id) ON DELETE CASCADE)",
  )
  // Old receipts linked a retry to its predecessor without a stable root.
  // Preserve the chain when opening an existing workspace. The condition
  // also prevents a concurrent worker's completed result being overwritten.
  const legacy = db
    .prepare(
      "SELECT detail FROM work WHERE json_type(detail,'$.request') IS NULL " +
        "AND json_type(detail,'$.plan.order.criteria')='array' AND json_type(detail,'$.plan.source.patch') IS NULL ORDER BY rowid",
    )
    .all()
  for (const row of legacy) {
    const w = get(row)
    const prior =
      w.previous &&
      db
        .prepare("SELECT json_extract(detail,'$.request') AS root FROM work WHERE id=? AND project=?")
        .get(w.previous, w.plan.order.project)
    const root = prior && typeof prior.root === "string" ? prior.root : w.id
    db.prepare(
      "UPDATE work SET detail=json_set(detail,'$.request',?),summary=json_set(summary,'$.request',?) WHERE id=? AND json_type(detail,'$.request') IS NULL",
    ).run(root, root, w.id)
  }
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

function newestRequest(project: string, request: string) {
  const row = store()
    .prepare(
      "SELECT id FROM work WHERE project=? AND (id=? OR json_extract(detail,'$.request')=?) AND verdict!='cancelled' ORDER BY rowid DESC LIMIT 1",
    )
    .get(project, request, request)
  return row ? String(row.id) : undefined
}

// Follow explicit request links only. Similar words or a matching project
// name are never enough to inherit or close another request.
export function latestLinked(id: string) {
  const item = work(id)
  const latest = item.request && newestRequest(item.plan.order.project, item.request)
  return latest && latest !== id ? work(latest) : item
}

export function enqueue(
  plan: WorkPlan,
  previous?: string,
  onlyIdle: boolean | ReadonlySet<string> = false,
  bytes?: Buffer,
  challenge?: Work["challenge"],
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
      challenge,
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
        const latest = newestRequest(project, w.request)
        if (latest && latest !== (prior.verdict === "cancelled" ? prior.previous : prior.id))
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
    // A withdrawn last row can still qualify an earlier pass. Never reuse
    // its sequence number while the marker is needed for review.
    db.prepare(
      "INSERT INTO work(rowid,id,project,delivery,verdict,detail,summary) " +
        "VALUES (max(COALESCE((SELECT max(rowid) FROM work),0),COALESCE((SELECT max(pos) FROM withdrawn),0))+1,?,?,?,?,?,?)",
    ).run(w.id, project, key ?? null, w.verdict, JSON.stringify(w), JSON.stringify(summary(w)))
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

export function reviewContext(read = assessed) {
  const histories = new Map<string, Work[]>()
  const failures = new Map<string, Work[]>()
  const measured = new Map<string, Work>()
  function history(id: string) {
    if (!histories.has(id)) histories.set(id, projectHistory(id, true))
    return histories.get(id)!
  }
  return {
    later: ancestry(),
    history,
    observe(w: Work) {
      if (!measured.has(w.id)) measured.set(w.id, read(w))
      return measured.get(w.id)!
    },
    failed(id: string) {
      if (!failures.has(id))
        failures.set(
          id,
          history(id).filter(
            (w) =>
              (w.removed || w.verdict === "fail") &&
              !w.withdrawnControl &&
              !w.plan.source.patch &&
              !w.plan.isolation &&
              !w.plan.control,
          ),
        )
      return failures.get(id)!
    },
  }
}

// A passing measurement is an observation about what ran. Signing off on
// coverage also asks whether an earlier failure vanished from this suite.
export function forSignoff(w: Work, context = reviewContext()): Work {
  if (w.verdict !== "pass" || w.plan.source.patch || w.plan.control || w.plan.isolation) return w
  const project = w.plan.order.project
  const failed = context.failed(project).filter((item) => item.plan.profile === w.plan.profile)
  if (!failed.length) return w
  const history = context.history(project)
  const previous = history
    .slice(history.findIndex((r) => r.id === w.id) + 1)
    .filter(
      (r) =>
        !!(r.ended || r.removed) &&
        r.verdict !== "cancelled" &&
        !r.plan.isolation &&
        !r.plan.source.patch &&
        !r.plan.control &&
        r.plan.profile === w.plan.profile,
    )
  const concerns = w.plan.checks.flatMap((c) => {
    if (!failed.some((past) => past.results.some((r) => r.id === c.id && r.outcome === "fail"))) return []
    return unresolved(
      [w, ...previous.filter((r) => r.results.some((t) => t.id === c.id)).map(context.observe)],
      c.id,
      failed,
      context.later,
    )
  })
  return concerns.length ? { ...w, concerns, verdict: "review" } : w
}

// Only prior linked receipts can support a request. Conflicting observations
// of the very same tests count even if they came from an independent run.
export function reviewed(w: Work, previous?: Work[], context = reviewContext()) {
  if (w.previous && !store().prepare("SELECT 1 FROM work WHERE id=?").get(w.previous))
    w = { ...w, previousRemoved: true }
  if (w.plan.trial && !store().prepare("SELECT 1 FROM work WHERE id=?").get(w.plan.trial.id))
    w = { ...w, trialRemoved: true }
  if (!w.request || w.verdict !== "pass") return w
  const older =
    previous ??
    (!w.previous
      ? []
      : store()
          .prepare(
            "SELECT detail FROM " +
              chronology +
              " WHERE project=? AND pos < (SELECT rowid FROM work WHERE id=?) " +
              "AND (id=? OR json_extract(detail,'$.request')=?) AND verdict!='cancelled' ORDER BY pos DESC",
          )
          .all(w.plan.order.project, w.id, w.request, w.request)
          .map(get))
  const concerns = unresolved(
    [w, ...older.map(context.observe)],
    undefined,
    context.failed(w.plan.order.project),
    context.later,
  )
  return concerns.length ? { ...w, concerns, verdict: "review" as const } : forSignoff(w, context)
}

export function work(id: string): Work {
  if (!existsSync(file)) throw new InputError("Work item not found.")
  const row =
    id === "latest"
      ? store().prepare("SELECT * FROM work ORDER BY rowid DESC LIMIT 1").get()
      : store().prepare("SELECT * FROM work WHERE id=?").get(z.uuidv4().parse(id))
  let w = get(row)
  if (w.verdict === "running" && !live(String(row!.owner))) {
    edit(recover)
    w = get(store().prepare("SELECT * FROM work WHERE id=?").get(w.id))
  }
  const result = reviewed(assessed(w))
  if (result.ended && result.plan.source.patch) {
    try {
      patchFor(result)
      result.patchIntact = true
    } catch {
      result.patchIntact = false
    }
  }
  return result
}

function recoverIfNeeded() {
  const running = store().prepare("SELECT owner FROM work WHERE verdict='running'").get()
  if (running && !live(String(running.owner))) edit(recover)
}
export function recent(
  project?: string,
  limit = 50,
  read = assessed,
  includeDiagnostics = true,
  context = reviewContext(),
): Summary[] {
  if (!existsSync(file)) return []
  recoverIfNeeded()
  return store()
    .prepare(
      "SELECT detail FROM work WHERE (? IS NULL OR project=?) AND (? OR (json_type(detail,'$.plan.control') IS NULL AND json_type(detail,'$.plan.isolation') IS NULL)) ORDER BY rowid DESC LIMIT ?",
    )
    .all(project ?? null, project ?? null, Number(includeDiagnostics), limit)
    .map((r) => summary(reviewed(read(get(r)), undefined, context)))
}

// The Runs index only needs the original receipt. Opening a report checks
// its evidence and history. Filter before limiting so probes and linked work
// cannot crowd out independent runs or private patch trials.
export function recordedWork(linked: string[], limit: number): Summary[] {
  if (!existsSync(file)) return []
  recoverIfNeeded()
  return store()
    .prepare(
      "SELECT summary FROM work WHERE json_type(summary,'$.control') IS NULL " +
        "AND json_type(summary,'$.isolation') IS NULL AND id NOT IN (SELECT value FROM json_each(?)) " +
        "ORDER BY rowid DESC LIMIT ?",
    )
    .all(JSON.stringify(linked), limit)
    .map((row) => JSON.parse(String(row.summary)))
}
// What each delivery set out to check. A plan never changes once it is queued,
// so read each one once and keep only those the last request asked for. Removed
// work has no scope, whichever process removed it.
export type WorkScope = { id: string; project: string; ref: string; trial: boolean; checks: string[] }
let scopes = new Map<string, WorkScope>()
export function workScopes(ids: string[]) {
  const found: typeof scopes = new Map()
  if (ids.length && existsSync(file)) {
    const unread: string[] = []
    const present = store().prepare("SELECT id FROM work WHERE id IN (SELECT value FROM json_each(?))")
    for (const row of present.all(JSON.stringify(ids))) {
      const id = String(row.id)
      const known = scopes.get(id)
      if (known) found.set(id, known)
      else unread.push(id)
    }
    const rows = !unread.length ? [] : store()
      .prepare(
        "SELECT id,project,json_extract(detail,'$.plan.source.ref') AS ref,json_type(detail,'$.plan.source.patch') AS patch," +
          "(SELECT json_group_array(json_extract(value,'$.id')) FROM json_each(detail,'$.plan.checks')) AS checks " +
          "FROM work WHERE id IN (SELECT value FROM json_each(?))",
      )
      .all(JSON.stringify(unread))
    for (const { id, project, ref, patch, checks } of rows)
      found.set(String(id), {
        id: String(id),
        project: String(project),
        ref: String(ref),
        trial: !!patch,
        checks: JSON.parse(String(checks)),
      })
  }
  scopes = found
  return found
}
export function pending(): Summary[] {
  if (!existsSync(file)) return []
  recoverIfNeeded()
  return store()
    .prepare("SELECT summary FROM work WHERE verdict IN ('running','queued') ORDER BY rowid")
    .all()
    .map((r) => JSON.parse(String(r.summary)))
}
export function projectHistory(id: string, failures = false): Work[] {
  if (failures && existsSync(file))
    return store()
      .prepare("SELECT detail FROM " + chronology + " WHERE project=? ORDER BY pos DESC")
      .all(id)
      .map(get)
  if (!existsSync(file)) return []
  return store().prepare("SELECT detail FROM work WHERE project=? ORDER BY rowid DESC").all(id).map(get)
}
export function isolationProbes(id: string, check?: string): string[] {
  if (!existsSync(file)) return []
  return store()
    .prepare(
      "SELECT id FROM work WHERE json_extract(detail,'$.plan.isolation.id')=? AND " +
        "(? IS NULL OR json_extract(detail,'$.plan.isolation.check')=?) ORDER BY rowid DESC LIMIT 16",
    )
    .all(z.uuidv4().parse(id), check ?? null, check ?? null)
    .map((row) => String(row.id))
}
export function requests(project?: string) {
  if (!existsSync(file)) return []
  recoverIfNeeded()
  return store()
    .prepare(
      "SELECT detail FROM " +
        chronology +
        " WHERE (? IS NULL OR project=?) AND verdict!='cancelled' " +
        "AND json_type(detail,'$.plan.order.criteria')='array' AND json_type(detail,'$.plan.source.patch') IS NULL ORDER BY pos DESC",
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
export function supersededTrial(id: string) {
  return !!store().prepare("SELECT 1 FROM superseded_trials WHERE trial=?").get(id)
}

// Withdrawing a trial or its committed baseline can hide the latest attempt
// in a request. An earlier pass must not become a recommendation by deletion.
// Only the explicit request root (or an unticketed original) links trials.
function preventTrialFallback(db: DatabaseSync, w: Work) {
  const trial = w.plan.trial
  if (!trial && !w.request) return
  const project = w.plan.order.project
  const removed = trial
    ? db.prepare("SELECT rowid AS pos FROM work WHERE id=?").get(w.id)
    : db
        .prepare(
          "SELECT max(rowid) AS pos FROM work WHERE project=? AND json_extract(detail,'$.plan.trial.id')=?",
        )
        .get(project, w.id)
  if (!removed?.pos) return
  db.prepare(
    "INSERT OR IGNORE INTO superseded_trials(trial,original) " +
      "SELECT t.id,b.id FROM work t JOIN work b ON b.id=json_extract(t.detail,'$.plan.trial.id') " +
      "JOIN work target ON target.id=? " +
      "WHERE t.project=? AND t.verdict='pass' AND b.verdict='fail' AND t.rowid<? " +
      "AND coalesce(json_extract(b.detail,'$.request'),b.id)=" +
      "coalesce(json_extract(target.detail,'$.request'),target.id)",
  ).run(trial?.id ?? w.id, project, removed.pos)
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
  edit((db) => {
    preventTrialFallback(db, w)
    // Deleting another receipt cannot turn a changed suite into a fix.
    // Keep only identifiers for failed or challenged checks while measurements
    // still depend on them, never the order, text, ref, logs or patch.
    const project = w.plan.order.project
    const state = controlResult(w)?.state
    const fault = state === "missed" || state === "different" ? w.plan.control : undefined
    const failed = fault ? [] : w.results.filter((r) => r.outcome === "fail")
    if (
      fault ||
      ((failed.length || w.challenge) && !w.plan.source.patch && !w.plan.isolation && w.verdict !== "cancelled")
    ) {
      const marker: Work = {
        format: w.format,
        id,
        removed: true,
        submitted: "",
        verdict: failed.length ? "fail" : "review",
        challenge: w.challenge,
        request: w.request,
        plan: {
          project: "",
          title: "",
          profile: w.plan.profile,
          source: { ref: "", commit: w.plan.source.commit, checkout: "", trackedChanges: false },
          order: { project, budget: 1, confirm: false, criteria: w.request ? [] : undefined },
          checks: failed.map((c) => ({ id: c.id, title: "", report: "exit", timeout: 1 })),
          gaps: [],
          omitted: [],
        },
        results: failed.map((r) => ({ id: r.id, title: "", outcome: "fail", reason: "", attempts: [] })),
        withdrawnControl: fault && { id: fault.id, check: fault.check, fingerprint: fault.fingerprint },
        withdrawn: failed.map((r) => ({ check: r.id, signature: selection(w, r) })),
      }
      db.prepare("INSERT INTO withdrawn SELECT rowid,id,project,? FROM work WHERE id=?").run(
        JSON.stringify(marker),
        id,
      )
    }
    db.prepare("DELETE FROM work WHERE id=?").run(id)
    // A title can be assigned even before the first product measurement.
    db.prepare(
      "DELETE FROM withdrawn WHERE project=? AND json_type(detail,'$.withdrawnControl') IS NULL AND NOT EXISTS (" +
        "SELECT 1 FROM work w WHERE w.project=withdrawn.project AND verdict!='cancelled' " +
        "AND json_type(w.detail,'$.plan.source.patch') IS NULL AND json_type(w.detail,'$.plan.isolation') IS NULL " +
        "AND (w.rowid > withdrawn.pos OR json_type(withdrawn.detail,'$.challenge')='object' " +
        "OR (json_extract(w.detail,'$.plan.source.commit')=json_extract(withdrawn.detail,'$.plan.source.commit') " +
        "AND json_extract(w.detail,'$.plan.profile')=json_extract(withdrawn.detail,'$.plan.profile'))))",
    ).run(project)
  })
  return { id, removed: true }
}
