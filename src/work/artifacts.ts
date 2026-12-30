import {
  constants,
  closeSync,
  fstatSync,
  lstatSync,
  mkdirSync,
  openSync,
  readFileSync,
  readdirSync,
  writeFileSync,
} from "node:fs"
import { join } from "node:path"
import { PNG } from "pngjs"
import { z } from "zod"
import { dataDir } from "../local.ts"
import { InputError, key } from "../model.ts"
import { parseJson } from "../request-json.ts"
import { inconsistent } from "./consistency.ts"
import { hash } from "./projects.ts"
import { replayJSON, type Replay } from "./replay.ts"
import { judge } from "./reports.ts"
import type { Execution } from "./sandbox.ts"
import type { Artifact, Attempt, CheckSpec, Patch, Work } from "./types.ts"

export const workDir = join(dataDir, "work")
export const evidenceDir = (id: string) => join(workDir, "evidence", z.uuidv4().parse(id))
const filename = /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,119}$/
const artifactName = (s: string) =>
  s.split("/").length <= 4 && s.split("/").every((part) => filename.test(part))
const limit = 8 * 1024 * 1024

function folder(id: string, a: Pick<Attempt, "kind" | "check">) {
  return join(
    evidenceDir(id),
    key.parse(a.check),
    z.enum(["candidate", "confirmation", "reference"]).parse(a.kind),
  )
}
function readRegular(path: string) {
  const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
  try {
    const s = fstatSync(fd)
    if (!s.isFile() || s.nlink !== 1 || s.size > limit)
      throw new InputError("Expected a single, regular file of at most 8 MiB.")
    return readFileSync(fd)
  } finally {
    closeSync(fd)
  }
}

// Ignore producer filenames on disk after import. Only immutable offsets from
// the receipt can select a file. Never keep project-created links or devices.
export function collect(
  id: string,
  attempt: Pick<Attempt, "kind" | "check">,
  proof: string,
  report: Execution,
  spec: CheckSpec,
  commit: string,
  patch?: Patch,
  input?: Replay,
) {
  const dest = folder(id, attempt)
  mkdirSync(dest, { recursive: true, mode: 0o700 })
  const artifacts: Artifact[] = []
  const issues: string[] = []
  let size = 0,
    count = 0
  function save(name: string, bytes: Buffer) {
    if (size + bytes.length > 32 * 1024 * 1024 || artifacts.length >= 64)
      throw new InputError("Too many artifacts.")
    size += bytes.length
    writeFileSync(join(dest, String(artifacts.length)), bytes, { mode: 0o600, flag: "wx" })
    artifacts.push({ name, size: bytes.length, sha256: hash(bytes) })
  }
  save(
    "invocation.log",
    Buffer.from(
      JSON.stringify(
        {
          commit,
          patch,
          check: spec.id,
          kind: attempt.kind,
          cwd: spec.cwd ?? ".",
          setup: spec.setup,
          command: spec.command,
          report: spec.report,
          replayArtifact: spec.replayArtifact,
          replayInput: input,
          exit: report.exit,
          signal: report.signal,
          blocked: report.blocked,
          isolation: "linux-bubblewrap",
          network: "private-loopback",
        },
        null,
        2,
      ) + "\n",
    ),
  )
  for (const k of ["setup", "stdout", "stderr"] as const) {
    if (!report[k]) continue
    const bytes = Buffer.from(report[k])
    if (bytes.length > limit) issues.push("The " + k + " log was truncated.")
    save(k + ".log", bytes.subarray(0, limit))
  }
  function visit(base: string, prefix: string) {
    for (const name of readdirSync(base).sort()) {
      if (++count > 120) throw new InputError("Too many artifacts.")
      const rel = prefix + name
      if (!artifactName(rel)) throw new InputError("Unsupported artifact name.")
      const file = join(base, name)
      const stat = lstatSync(file)
      if (stat.isDirectory()) {
        visit(file, rel + "/")
        continue
      }
      if (!stat.isFile() || !/\.(png|json|txt|csv)$/.test(rel)) throw new InputError("Unsupported artifact.")
      const bytes = readRegular(file)
      if (!bytes.length) throw new InputError("Empty artifact.")
      if (rel === spec.replayArtifact) {
        if (!replayJSON(bytes)) {
          issues.push("The replay artifact must be unambiguous UTF-8 JSON of at most 64 KiB.")
          continue
        }
      } else if (rel.endsWith(".json")) JSON.parse(bytes.toString())
      if (rel.endsWith(".png")) {
        if (
          bytes.length < 33 ||
          bytes.toString("hex", 0, 8) !== "89504e470d0a1a0a" ||
          bytes.readUInt32BE(16) * bytes.readUInt32BE(20) > 16000000
        )
          throw new InputError("Unsupported image.")
        PNG.sync.read(bytes, { checkCRC: true })
      }
      save(rel, bytes)
    }
  }
  try {
    visit(proof, "")
  } catch {
    issues.push("Some evidence was missing, invalid or over the file limit.")
  }
  const names = new Set(artifacts.map((a) => a.name))
  for (const name of spec.artifacts ?? []) if (!names.has(name)) issues.push("Missing evidence · " + name)
  const file = artifacts.find((f) => f.name === spec.replayArtifact)
  let replay: Replay | undefined
  if (file) {
    if (input && input.sha256 !== file.sha256) issues.push("The check reported different replay inputs.")
    else replay = input ?? { name: file.name, sha256: file.sha256 }
  }
  return { artifacts, ...(replay && { replay }), ...(issues.length ? { issues } : {}) }
}

export function evidence(id: string, attempt: Attempt, index: number) {
  const artifact = attempt.artifacts[index]
  if (!Number.isSafeInteger(index) || !artifact || !artifactName(artifact.name))
    throw new InputError("Choose an artifact from the work receipt.")
  try {
    const bytes = readRegular(join(folder(id, attempt), String(index)))
    if (bytes.length === artifact.size && hash(bytes) === artifact.sha256) return bytes
  } catch {}
  throw new InputError("Evidence has changed or is no longer available. Run this check again.")
}

export function attemptFor(w: Work, check: string, kind: string) {
  const a = w.results.find((r) => r.id === check)?.attempts.find((a) => a.kind === kind)
  if (!a) throw new InputError("Select an attempt from the work receipt.")
  return a
}

// A busy dashboard can read the same screenshots several times per minute.
// Only reuse a successful digest for an unchanged regular file. Downloads,
// explicit audits and exports always verify the actual contents.
const verified = new Map<string, string>()
function checkFile(id: string, a: Attempt, i: number, cache: boolean) {
  const file = join(folder(id, a), String(i))
  const s = lstatSync(file, { bigint: true })
  if (!s.isFile() || s.nlink !== 1n) throw new InputError("Expected a regular file.")
  const key = [a.artifacts[i]!.sha256, a.artifacts[i]!.size, s.dev, s.ino, s.ctimeNs, s.mtimeNs, s.size].join(
    "/",
  )
  if (cache && verified.get(file) === key) return
  const contents = evidence(id, a, i)
  if (a.artifacts[i]!.name === a.replay?.name && !replayJSON(contents))
    throw new InputError("Invalid replay artifact.")
  if (verified.size >= 4096) verified.clear()
  verified.set(file, key)
  return contents
}

// Rebuild the judgement from the command transcript. A parsed total in
// the queue is never a substitute for its log. Dashboard reads may reuse
// this only for the same attempt, suite, source and artifact hashes.
const verifiedLogs = new Set<string>()
function matchesLog(w: Work, a: Attempt, logs: Map<string, Buffer>) {
  const spec = w.plan.checks.find((c) => c.id === a.check)
  const source = a.kind === "reference" ? w.plan.reference : w.plan.source
  if (!spec || !source) return false
  const launch = parseJson(logs.get("invocation.log")!.toString())
  if (
    launch.check !== a.check ||
    launch.kind !== a.kind ||
    launch.report !== spec.report ||
    launch.replayArtifact !== spec.replayArtifact ||
    launch.replayInput?.from !== a.replay?.from ||
    launch.replayInput?.sha256 !== (a.replay?.from ? a.replay.sha256 : undefined) ||
    launch.replayInput?.name !== (a.replay?.from ? a.replay.name : undefined) ||
    launch.commit !== source.commit ||
    launch.patch?.sha256 !== source.patch?.sha256 ||
    launch.exit !== a.exit ||
    launch.blocked ||
    a.exit === null
  )
    return false
  const measured = judge(
    spec,
    a.exit,
    logs.get("stdout.log")?.toString() ?? "",
    logs.get("stderr.log")?.toString() ?? "",
    w.plan.control?.failure,
  )
  // Older receipts kept only an aggregate failure digest. They can still
  // verify the original result, without attributing individual changes.
  if (measured.tests) {
    if (!a.tests?.failureIds) delete measured.tests.failureIds
    if (!a.tests?.hookFailures) delete measured.tests.hookFailures
    for (const [i, detail] of (measured.tests.diagnostics ?? []).entries()) {
      const prior = a.tests?.diagnostics?.[i]
      if (!a.tests?.failureIds && !prior?.values) delete detail.values
      if (!prior?.frame) delete detail.frame
      if (!prior?.hook) delete detail.hook
    }
  }
  return (
    measured.outcome === a.outcome &&
    measured.reason === a.reason &&
    JSON.stringify(measured.tests) === JSON.stringify(a.tests)
  )
}

export function auditEvidence(w: Work, cache = false) {
  if (!w.ended) throw new InputError("Wait for the work to finish before checking its evidence.")
  let checked = 0
  const damaged = [...(w.integrity?.damaged ?? []), ...inconsistent(w)]
  for (const r of w.results)
    for (const attempt of r.attempts) {
      const signature =
        r.outcome === "pass" ||
        (r.attempts.some((t) => t.tests?.failureIds?.length) &&
          !attempt.issues?.length &&
          (attempt.outcome === "pass" || attempt.outcome === "fail"))
          ? hash(
              JSON.stringify([
                w.id,
                w.plan.source,
                w.plan.reference,
                w.plan.control,
                w.plan.checks.find((c) => c.id === r.id),
                attempt,
              ]),
            )
          : undefined
      const recheck = signature && (!cache || !verifiedLogs.has(signature))
      const logs = new Map<string, Buffer>()
      if (!attempt.artifacts.length && attempt.outcome !== "inconclusive")
        damaged.push(r.id + "/" + attempt.kind + "/invocation.log")
      for (const [i, artifact] of attempt.artifacts.entries()) {
        try {
          const log = recheck && artifact.name.endsWith(".log")
          const bytes = checkFile(w.id, attempt, i, cache && !log)
          if (bytes && log) logs.set(artifact.name, bytes)
          checked++
        } catch {
          damaged.push(r.id + "/" + attempt.kind + "/" + artifact.name)
        }
      }
      if (signature && recheck) {
        let matches = false
        try {
          matches = matchesLog(w, attempt, logs)
        } catch {}
        if (!matches) damaged.push(r.id + "/" + attempt.kind + "/result")
        else {
          if (verifiedLogs.size >= 4096) verifiedLogs.clear()
          verifiedLogs.add(signature)
        }
      }
    }
  if (w.patchIntact === false) damaged.push("stored patch")
  return {
    id: w.id,
    checked,
    damaged: [...new Set(damaged)],
    intact: checked > 0 && !damaged.length,
    ...(w.patchIntact !== undefined ? { patchIntact: w.patchIntact } : {}),
  }
}

// Keep the recorded outcomes in storage unchanged. A lost proof can only
// weaken a result on read. A recorded failure remains a reason to block.
export function assessed(w: Work): Work {
  // First attempts remain available as measured. Until a requested comparison
  // is complete, they cannot establish a passing check or criterion.
  if (w.plan.reference && w.results.some((r) => !r.comparison)) {
    w = {
      ...w,
      results: w.results.map((r) => {
        if (r.comparison || r.outcome === "fail" || r.outcome === "inconclusive") return r
        return {
          ...r,
          outcome: "inconclusive" as const,
          reason: w.ended
            ? "The reference check could not be completed."
            : "Waiting for the reference check.",
        }
      }),
    }
  }
  if (!w.ended || w.verdict === "queued" || w.integrity) return w
  const { damaged } = auditEvidence(w, true)
  if (!damaged.length) return w
  const affected = new Set(damaged.map((name) => name.split("/")[0]))
  const results = w.results.map((r) => {
    if (!affected.has(r.id) && !affected.has("receipt")) return r
    const outcome = r.outcome === "fail" ? ("fail" as const) : ("inconclusive" as const)
    return {
      ...r,
      recordedOutcome: r.outcome,
      outcome,
      confirmation: undefined,
      comparison: undefined,
      reason: "Evidence changed or disappeared after this check. Run it again to verify.",
    }
  })
  return {
    ...w,
    results,
    integrity: { recorded: w.verdict, damaged },
    verdict: w.verdict === "pass" || w.verdict === "review" ? "inconclusive" : w.verdict,
  }
}
