import { homedir } from "node:os"
import { stageProblem } from "../android/staging-spec.ts"
import type { Handoff } from "../handoff.ts"
import { configDir, dataDir } from "../local.ts"
import { InputError } from "../model.ts"
import { redact } from "../pi.ts"
import { changeNotes } from "../work/change-notes.ts"
import { changeGroups } from "../work/movement.ts"
import { challengeLabel } from "./challenge-notes.ts"
import { challengeVerdict } from "./challenge-types.ts"
import { investigationLabel } from "./investigation-notes.ts"
import { checkedResult, type Target, type Verification } from "./result.ts"
import type { Progress, Verified } from "./run.ts"
import { cleanupOutstanding, stagingCounts, stagingIssue, stagingNext } from "./staging-notes.ts"

type Verdict = Verification["verdict"]
type Row = Target["rows"][number]
type Stage = NonNullable<NonNullable<Target["android"]>["staging"]>
type Case = {
  name: string
  verdict: Verdict
  /** Stable machine-readable cause, separate from the wording. */
  type: string
  message: string
  lines: string[]
  seconds?: number
  /** A journey step that never ran because an earlier step already reports the problem. */
  dependent?: true
}
type Suite = { kind: string; id: string; cases: Case[]; properties: [string, string | number | undefined][] }
type Header = Pick<Verification, "id" | "title" | "started" | "ended" | "verdict">
export type Junit = { xml: string; tests: number; failures: number; errors: number; skipped: number }

const maximum = 10 * 1024 ** 2
const examples = 10
const labels: Record<string, string> = {
  fail: "Failed",
  review: "Needs review",
  inconclusive: "Not verified",
  cancelled: "Cancelled",
  separate: "Needs a separate run",
  agent: "Needs a model run",
  unavailable: "Unavailable",
  withdrawn: "Expectation withdrawn",
}

const literal = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")
const ownFolders = new RegExp(
  "(?:" +
    [dataDir, configDir, homedir()]
      .filter((path) => path.length > 1)
      .sort((a, b) => b.length - a.length)
      .map(literal)
      .join("|") +
    ")(?![\\w-])[^\\s<>\"']*",
  "g",
)
// Runner checkouts and mounts are wider than the folders hidden in a local
// export. An API route such as /items/3 stays readable.
const hostPath =
  /(?<![\w./-])(?:file:\/\/)?(?:\/(?:home|Users|tmp|var|run|root|opt|srv|mnt|etc|usr|private\/(?:var|tmp|etc)|Volumes|builds|workspace|__w|proc|nix)\/|[A-Za-z]:[\\/](?![\\/])|\\\\[\w.-]+\\)[^\s<>"']*/g
const credential =
  /(?<![\w-])([\w-]*(?:password|passwd|passphrase|secret|token|api[_-]?key|credential|cookie|authorization)[\w-]*["']?\s*[:=]\s*)(?:"[^"]*"|'[^']*'|(?:basic|digest)\s+\S+|[^\s,;}]+)/gi
const knownToken =
  /\b(?:gh[pousr]_|github_pat_|glpat-|xox[abeprs]-|sk-|sk_(?:live|test)_|AKIA|ASIA|AIza)[\w-]{16,}|-----BEGIN [^-]+-----.*?(?:-----END [^-]+-----|$)/g

// Every authored or recorded string passes through here. Hidden characters go
// first, so they cannot split a secret, and the length is cut last, so a
// partial secret cannot remain. Job logs also interpret ##[command] text.
function text(value: string, limit = 200) {
  const clean = redact(
    value
      .slice(0, 4000)
      .replace(/(?:\u001b\[|\u009b)[0-?]*[ -/]*[@-~]|\u001b\][^\u0007\u001b]*(?:\u0007|\u001b\\)?/g, "")
      .replace(/[\s\p{Cc}]+/gu, " ")
      .replace(/[\p{Cf}\p{Cs}\p{Co}\uFFFE\uFFFF]/gu, ""),
  )
    .replace(knownToken, "[private]")
    .replace(credential, "$1[private]")
    .replace(ownFolders, "[local path]")
    .replace(hostPath, "[local path]")
    .replace(/##(?=\w*\[)/g, "# #")
    .trim()
  const characters = [...clean]
  return characters.length > limit ? characters.slice(0, limit - 1).join("") + "…" : clean
}

const label = (status: string) => labels[status] ?? "Not verified"
const plural = (n: number, unit: string) => n + " " + unit + (n === 1 ? "" : "s")
const named = (id: string, title: string) => (title === id ? id : id + " · " + text(title, 160))
function list(heading: string, names: string[], limit = examples) {
  const lines = names.slice(0, limit).map((name) => heading + " · " + text(name))
  return names.length > limit ? [...lines, heading + " · " + (names.length - limit) + " more"] : lines
}
function problem(name: string, verdict: Verdict, type: string, reason?: string, lines: string[] = []): Case {
  const detail = reason && text(reason)
  return { name, verdict, type, message: label(type) + (detail ? " · " + detail : ""), lines }
}

function savedProof(item: Target, row: Row, proofs: Verified["proofs"]) {
  const proof = item.proof && proofs.find((p) => p.folder === item.proof!.folder)
  if (proof && "saved" in proof) return proof.saved.results.find((r) => r.result.run.id === row.run)?.result
}
function seconds(item: Target, row: Row, proofs: Verified["proofs"]) {
  const run = savedProof(item, row, proofs)?.run
  if (run) return Math.max(0, Date.parse(run.ended) - Date.parse(run.started)) / 1000
  const proof = item.proof && proofs.find((p) => p.folder === item.proof!.folder)
  if (proof && "work" in proof)
    return (
      (proof.work.results.find((r) => r.id === row.id)?.attempts.reduce((n, a) => n + a.durationMs, 0) ?? 0) /
      1000
    )
}

// Name what was checked, where and how. The observed and expected values can
// be page text or response data, so they stay in the local report.
function observations(proof: Handoff) {
  const findings = proof.findings.map((group) => {
    const relevant = group.observations.filter((o) => o.status !== "pass")
    const widths = [...new Set(relevant.flatMap((o) => (o.width ? [o.width] : [])))]
    const api = relevant.find((o) => o.proof)?.proof
    return [
      label(group.status),
      text(group.title, 160),
      widths.length && widths.join(" / ") + " px",
      api && [text(api.name, 60), api.op, api.path && text(api.path, 100)].filter(Boolean).join(" "),
      api?.status !== undefined && "HTTP " + api.status,
      api?.ms !== undefined && api.ms + " ms",
    ]
      .filter(Boolean)
      .join(" · ")
  })
  const { reached, required, missing, gaps } = proof.coverage
  return [
    ...findings.slice(0, examples),
    ...(findings.length > examples ? [findings.length - examples + " more findings"] : []),
    reached + " of " + plural(required, "check") + " reached",
    ...list("Not reached", missing, 5),
    ...(gaps.length ? [plural(gaps.length, "declared coverage gap")] : []),
  ]
}

function rowCase(item: Target, row: Row, index: number, proofs: Verified["proofs"]): Case {
  const name = named(row.id, row.title)
  const time = seconds(item, row, proofs)
  const suite = item.kind === "collection" || item.kind === "environment"
  // A dispute is recorded on the target. Report it once, on the check it names.
  const dispute = item.issues.find((issue) => issue.startsWith(row.id + " · "))?.slice(row.id.length + 3)
  if (row.status === "pass" && item.proof && !dispute && !(suite && row.reason))
    return { name, verdict: "pass", type: "pass", message: "", lines: [], seconds: time }
  // Later steps depend on the first one that stopped. The earlier entry is red.
  if (
    item.kind === "android" &&
    !row.screen &&
    !row.recorded &&
    row.status !== "fail" &&
    item.rows.slice(0, index).some((r) => r.status !== "pass" && !r.recorded)
  )
    return {
      ...problem(name, "cancelled", "not-run"),
      message: "Not run after an earlier step stopped.",
      dependent: true,
    }

  const proof = savedProof(item, row, proofs)
  const found = proof ? observations(proof) : []
  const lines: string[] = []
  let status: string = row.status
  let reason = row.reason ?? found.shift()?.replace(label(row.status) + " · ", "")
  if (row.status === "pass") {
    status = item.proof ? "review" : "inconclusive"
    reason = item.proof ? (dispute ?? row.reason) : "The recorded pass has no current proof."
  } else if (dispute) lines.push("Disputed · " + text(dispute))
  // Stopping kills the active command. Its missing files are not the cause.
  if (item.verdict === "cancelled" && row.status === "inconclusive" && !row.recorded) {
    status = "cancelled"
    if (reason) lines.push("Recorded reason · " + text(reason))
    reason = "No result before the run stopped."
  }
  if (row.recorded) lines.push("Recorded outcome · " + text(row.recorded, 40))
  if (row.status === "fail" && !item.proof) lines.push("The recorded failure has no current proof.")
  if (row.confirmation)
    lines.push(
      row.confirmation === "reproduced"
        ? "Reproduced in a second clean copy"
        : "Repeat · " + text(row.confirmation, 40),
    )
  if (row.comparison) lines.push("Comparison · " + text(row.comparison, 40))
  const groups =
    row.movement && item.proof
      ? changeGroups(row.movement)
      : [{ label: "Failed test", names: row.failures ?? [] }]
  for (const group of groups) lines.push(...list(group.label, group.names))
  const d = item.investigation
  if (d && d.check === row.id && item.reference && item.commit)
    lines.push("Regression search · " + text(investigationLabel(d, item.reference, item.commit)))
  lines.push(...found)
  if (row.simulated) lines.push("Simulated environment")
  if (row.run) lines.push("Inspect · qa show " + row.run)
  const verdict = ["fail", "review", "cancelled"].includes(status) ? (status as Verdict) : "inconclusive"
  return { ...problem(name, verdict, status, reason, lines), seconds: time }
}

// Step titles and reasons can name controls inside the APK. A staged journey
// uses the stable step ID and fixed wording. The local report has the detail.
function stagedSteps(item: Target): Target {
  return {
    ...item,
    rows: item.rows.map((row) => ({
      ...row,
      title: row.id,
      reason: row.status === "fail" ? "The expected app state was not observed." :
        row.status === "cancelled" ? "Stopped before completing this step." : "The step could not be verified.",
    })),
  }
}

// One stable entry per question, so CI history can follow each of them. An
// unanswered question is skipped only next to the entry that explains it.
function stagingCases(item: Target, stage: Stage): Case[] {
  const { policy, blocked, errors, verification, cleanup } = stage
  const n = stagingCounts(item, stage)
  const stopped = item.rows.some((r) => r.status !== "pass")
  const pass = (name: string): Case =>
    item.proof ? { name, verdict: "pass", type: "pass", message: "", lines: [] }
      : problem(name, "inconclusive", "inconclusive", "The recorded pass has no current proof.")
  const skip = (name: string, message: string): Case =>
    ({ name, verdict: "cancelled", type: "not-run", message, lines: [], dependent: true })
  const open = (name: string, verdict: Verdict, type: string, reason: string, lines: string[] = []): Case =>
    ({ ...problem(name, verdict, verdict, reason, lines), type })

  const cases: Case[] = []
  const traffic = "Staging traffic"
  if (n.complete) cases.push(pass(traffic))
  else if (stopped && !blocked && !errors)
    cases.push(skip(traffic, n.contacted ? "Incomplete because the journey stopped." : "No staging request was recorded."))
  else
    cases.push(open(traffic, "inconclusive", "staging-traffic",
      blocked ? "The gateway refused a request." : errors ? "An approved request did not complete." : "A required request is missing.",
      [
        n.completed + " of " + plural(n.required, "required endpoint") + " completed",
        n.received + " received · " + n.delivered + " delivered · " + blocked + " refused · " + errors + " failed",
      ]))
  if (policy.verify) {
    const name = "Backend assertion"
    cases.push(
      verification === "matched" ? pass(name) :
      verification === "mismatch" ? open(name, "fail", "staging-assertion", "The backend state differed from the expected state.") :
      verification === "unavailable" ? open(name, "inconclusive", "staging-assertion", "The backend gave no usable answer.") :
      skip(name, "Not run. The journey or its traffic did not finish cleanly."))
  }
  if (policy.cleanup) {
    const name = "State cleanup"
    cases.push(
      cleanup === "verified" ? pass(name) :
      cleanupOutstanding(stage) ? open(name, "inconclusive", "staging-cleanup", "Test data may remain on the backend.",
        ["The local report has the command to review this cleanup."]) :
      skip(name, "Not needed. No approved request was sent."))
  }
  return cases
}

function targetCases(item: Target, proofs: Verified["proofs"]) {
  const stage = item.android?.staging
  const visible = stage ? stagedSteps(item) : item
  const cases = visible.rows.map((row, i) => rowCase(visible, row, i, proofs))
  if (stage) {
    if (!stagingCounts(item, stage).observed)
      for (const c of cases) if (c.dependent) c.message = "Not run. No app step was confirmed."
    cases.push(...stagingCases(item, stage))
  }
  const open = new Set(item.rows.filter((_, i) => cases[i]!.verdict !== "pass").map((r) => r.id))
  const has = (test: (c: Case) => boolean) => cases.some((c) => !c.dependent && test(c))

  for (const [i, criterion] of (item.criteria ?? []).entries()) {
    const { checks, outcome } = criterion
    const title = "Criterion " + (i + 1)
    if (!checks.length)
      cases.push(
        problem(title, "inconclusive", "coverage-gap", "No check is assigned to this acceptance criterion."),
      )
    // A failed check already explains the criteria that depend on it.
    else if (outcome !== "pass" && !checks.some((link) => open.has(link.split("/")[0]!)))
      cases.push(problem(title, outcome, "criterion", "Not established by " + checks.join(", ") + "."))
  }
  if (item.challenge) {
    const { faults } = item.challenge
    if (!faults.length)
      cases.push(problem("Deliberate faults", "review", "challenge-gap", challengeLabel(item.challenge)))
    for (const f of faults) {
      if (f.state === "caught") continue
      const verdict = challengeVerdict({ ...item.challenge, faults: [f] })
      const lines = ["Check · " + f.check]
      if (f.work) lines.push("Inspect · qa work show " + f.work + " --summary")
      cases.push(problem("Deliberate fault " + named(f.id, f.title), verdict, "fault-" + f.state, f.reason, lines))
    }
  }

  // Anything not already attached to a check remains visible as one entry.
  // New wording elsewhere can add an entry here. It can never hide a gap.
  const reasons = new Set(item.rows.map((r) => r.reason))
  const explained = (issue: string) =>
    reasons.has(issue) ||
    item.rows.some((r) => issue.startsWith(r.id + " · ")) ||
    (issue.startsWith("No assigned proof for ") && has((c) => c.type === "coverage-gap")) ||
    (issue.startsWith("Review the outstanding evidence") && has((c) => c.verdict === "review")) ||
    (issue.startsWith("A deliberate fault ") && has((c) => c.type.startsWith("fault-"))) ||
    (!item.proof &&
      /recorded result is retained|proof is missing/.test(issue) &&
      has((c) => c.verdict === "inconclusive"))
  const obstacle = stage && stageProblem(stage)
  const unexplained = item.issues.filter((issue) => issue !== obstacle && !explained(issue) && !(stage && stagingIssue(stage, issue)))
  const remaining = stage && unexplained.length
    ? [plural(unexplained.length, "other recorded problem") + ". Open the local report for details."] : unexplained
  const changes = item.changes?.review
    ? changeNotes(item.changes, "review").filter((note) => !note.startsWith("Added "))
    : []
  const represented = has((c) => c.verdict === item.verdict)
  if (item.verdict !== "pass" && (!represented || remaining.length || changes.length)) {
    const verdict = !represented ? item.verdict : remaining.length ? "inconclusive" : "review"
    const [first = "This target did not pass.", ...rest] = [...remaining, ...changes]
    cases.push(problem("Overall result", verdict, verdict, first, rest.slice(0, examples).map((s) => text(s))))
  }
  const main = cases.find((c) => c.verdict !== "pass" && !c.dependent)
  if (main) {
    if (item.work) main.lines.push("Inspect · qa work show " + item.work + " --summary")
    const next = stage ? stagingNext(item, stage)
      : item.verdict === "cancelled" ? "Run the unfinished scope again." : item.next
    if (next) main.lines.push("Next · " + text(next))
  }
  return cases
}

function targetSuite(item: Target, proofs: Verified["proofs"], window: Verification["releaseWindow"]): Suite {
  const { android, tests, challenge, criteria } = item
  const reading = item.kind === "environment" ? window?.checks.find((c) => c.environment === item.id) : undefined
  const of = (n: number, all: number) => n + " of " + all
  const stage = android?.staging
  const n = stage && stagingCounts(item, stage)
  const ids = (values: string[] = []) => values.join(", ") || undefined
  return {
    kind: item.kind,
    id: item.id,
    cases: targetCases(item, proofs),
    properties: [
      ["target.verdict", item.verdict],
      ["target.title", text(item.title)],
      ["proof.verified", item.proof?.verified ?? 0],
      ["work", item.work],
      ["commit", item.commit],
      ["reference", item.reference],
      ["patch.sha256", item.patch],
      ["excluded.tracked-edits", item.trackedChanges && !item.patch ? "true" : undefined],
      ["excluded.checks", ids(item.omitted)],
      ["examples.passed", tests?.passed],
      ["examples.failed", tests?.failed],
      ["examples.skipped", tests?.skipped],
      [
        "criteria.verified",
        criteria && of(criteria.filter((c) => c.checks.length && c.outcome === "pass").length, criteria.length),
      ],
      [
        "faults.caught",
        challenge && of(challenge.faults.filter((f) => f.state === "caught").length, challenge.faults.length),
      ],
      ["faults.uncovered", ids(challenge?.uncovered)],
      ["simulated", ids(item.rows.filter((r) => r.simulated).map((r) => r.id))],
      ["release.expected", item.release && text(item.release.plan.expected)],
      ["release.before", item.release?.before.status],
      ["release.after", item.release?.after?.status],
      ["release.attempts", item.release?.attempts],
      ["release.suite.expected", reading && text(reading.release.expected)],
      ["release.suite.before", reading && (reading.before?.status ?? "not-read")],
      ["release.suite.after", reading && (reading.after?.status ?? "not-read")],
      ["android.package", stage ? undefined : android?.package],
      ["android.version", android && !stage ? text(android.version, 128) : undefined],
      ["android.apk.sha256", android?.sha256],
      ["android.device", android?.device],
      ["android.boot-retry", android?.bootRetry && "true"],
      ["android.guest.requests", android?.guest?.requests],
      ["android.guest.delivered", android?.guest?.delivered],
      ["android.guest.bytes", android?.guest?.bytes],
      ["android.staging.app", n && (n.observed ? "observed" : "not-confirmed")],
      ["android.staging.required", n?.required],
      ["android.staging.completed", n?.completed],
      ["android.staging.received", n?.received],
      ["android.staging.delivered", n?.delivered],
      ["android.staging.refused", stage?.blocked],
      ["android.staging.failed", stage?.errors],
      ["android.staging.assertion", stage?.verification.replaceAll(" ", "-")],
      ["android.staging.cleanup", stage?.cleanup.replaceAll(" ", "-")],
      ["android.staging.screenshots", stage && (stage.policy.screenshots ? "on" : "off")],
    ],
  }
}

const escape = (value: string) =>
  value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&apos;")
const attributes = (values: Record<string, string | number>) =>
  Object.entries(values)
    .map(([name, value]) => " " + name + '="' + escape(String(value)) + '"')
    .join("")
const total = (cases: Case[]) => {
  const open = cases.filter((c) => c.verdict !== "pass" && !c.dependent)
  const failures = open.filter((c) => c.verdict === "fail").length
  return {
    tests: cases.length,
    failures,
    errors: open.length - failures,
    skipped: cases.filter((c) => c.dependent).length,
  }
}
const elapsed = (cases: Case[]) => cases.reduce((n, c) => n + (c.seconds ?? 0), 0).toFixed(3)

function render(report: Header, suites: Suite[]): Junit {
  // Most readers look at counts, some only at the suite. A result other than
  // a pass has to be red in both, and an empty suite must never look finished.
  for (const { cases } of suites) {
    const { failures, errors } = total(cases)
    if (!cases.length || (cases.some((c) => c.verdict !== "pass") && !failures && !errors))
      throw new InputError("The JUnit file would hide an unverified result. Use the JSON report.")
  }
  const all = total(suites.flatMap((s) => s.cases))
  if (!suites.length || (report.verdict === "pass") !== (all.failures + all.errors + all.skipped === 0))
    throw new InputError("The JUnit file would contradict the verdict. Use the JSON report.")
  const lines = [
    '<?xml version="1.0" encoding="UTF-8"?>',
    "<testsuites" +
      attributes({
        name: "QA Workbench · " + text(report.title),
        ...all,
        time: (Math.max(0, Date.parse(report.ended) - Date.parse(report.started)) / 1000).toFixed(3),
      }) +
      ">",
  ]
  for (const { kind, id, cases, properties } of suites) {
    lines.push(
      "  <testsuite" +
        attributes({ name: kind + "/" + id, ...total(cases), time: elapsed(cases), timestamp: report.started.slice(0, 19) }) +
        ">",
      "    <properties>",
    )
    const shared: Suite["properties"] = [
      ["verification", report.id],
      ["verdict", report.verdict],
      ["ended", report.ended],
    ]
    for (const [name, value] of [...shared, ...properties])
      if (value !== undefined) lines.push("      <property" + attributes({ name: "qa." + name, value }) + "/>")
    lines.push("    </properties>")
    for (const c of cases) {
      const open =
        "    <testcase" +
        attributes({ classname: "qa." + kind + "." + id, name: c.name, time: (c.seconds ?? 0).toFixed(3) })
      if (c.verdict === "pass") lines.push(open + "/>")
      else if (c.dependent)
        lines.push(open + ">", "      <skipped" + attributes({ message: c.message }) + "/>", "    </testcase>")
      else {
        const tag = c.verdict === "fail" ? "failure" : "error"
        const body = [c.message, ...c.lines, "Report · qa verify --result " + report.id]
        lines.push(
          open + ">",
          "      <" + tag + attributes({ message: c.message, type: "qa." + c.type }) + ">",
          escape(body.join("\n")),
          "      </" + tag + ">",
          "    </testcase>",
        )
      }
    }
    lines.push("  </testsuite>")
  }
  const xml = lines.concat("</testsuites>", "").join("\n")
  if (/[^\t\n\r\u0020-\uD7FF\uE000-\uFFFD\u{10000}-\u{10FFFF}]/u.test(xml))
    throw new InputError("The JUnit file would contain invalid characters. Use the JSON report.")
  if (Buffer.byteLength(xml) > maximum)
    throw new InputError("The JUnit file is too large. Verify fewer targets together.")
  return { xml, ...all }
}

/** Convert the evidence-checked result. A stored verdict alone is never enough for a pass. */
export function junit({ result, proofs }: Verified): Junit {
  const report = checkedResult(result)
  return render(
    report,
    report.items.map((item) => targetSuite(item, proofs, report.releaseWindow)),
  )
}

/** A stopped coordinator or an unreadable record leaves no result. Report that, not an absent file. */
export function unfinishedJunit(
  p: Pick<Progress, "id" | "title" | "started" | "targets"> & { ended?: string },
  reason: string,
) {
  const suites = (p.targets.length ? p.targets : [undefined]).map((t): Suite => {
    const lines = [
      ...(t?.issue ? [text(t.issue)] : []),
      ...(t?.work ? ["Inspect · qa work show " + t.work + " --summary"] : []),
      ...(t?.runs ?? []).slice(-examples).map((run) => "Inspect · qa show " + run),
    ]
    return {
      kind: t?.kind ?? "verification",
      id: t?.id ?? "record",
      cases: [problem("Overall result", "inconclusive", "inconclusive", reason, lines)],
      properties: [["target.verdict", "inconclusive"], ["target.phase", t?.phase]],
    }
  })
  return render({ ...p, ended: p.ended ?? new Date().toISOString(), verdict: "inconclusive" }, suites)
}
