import { code, count, parts, sample, short, show } from "../brief-text.ts"
import { md } from "../handoff.ts"
import { changeGroups } from "../work/movement.ts"
import type { Target, Verification } from "./result.ts"
import { investigationLabel } from "./investigation-notes.ts"
import { bootNote, isDeployment, releaseNotes, siteNotes, visibleScope } from "./site-notes.ts"
import { windowNotes } from "./release-window-notes.ts"
import { cleanupOutstanding, stagingIssue, stagingNext, stagingNotes } from "./staging-notes.ts"
import type { Followup } from "../work/followup.ts"

type VerificationResult = Verification & {
  bundle?: { intact: boolean; sha256?: string; include?: string }
  followups?: Followup[]
}

function measure(s: Target) {
  if (!s.rows.length) return s.kind === "android" ? "no phone steps recorded" : s.kind !== "project" ? "no saved tests recorded" : "no checks recorded"
  const passed = s.rows.filter((r) => r.status === "pass").length
  const unit = s.kind === "android" ? "step" : s.kind !== "project" ? "saved test" : "check"
  const scope = passed + "/" + count(s.rows.length, unit) + " passed"
  const t = s.tests
  if (!t || !(t.passed + t.failed + t.skipped)) return scope
  const counts = [
    count(t.passed, "test") + " passed",
    t.failed && t.failed + " failed",
    t.skipped && t.skipped + " skipped",
  ]
  return parts(scope, counts.filter(Boolean).join(", "))
}

function next(s: Target) {
  const stage = s.android?.staging
  if (stage) {
    const action = stagingNext(s, stage)
    return action && short(action)
  }
  const failed = s.rows.filter((r) => r.status !== "pass")
  const confirmed =
    failed.length > 0 && failed.every((r) => r.status === "fail" && r.confirmation === "reproduced")
  if (
    s.verdict === "fail" &&
    s.work &&
    s.commit &&
    s.proof?.verified &&
    !s.patch &&
    !s.issues.length &&
    !s.tests?.skipped &&
    confirmed
  ) {
    if (s.investigation) return s.next && short(s.next)
    const regression = failed.find((r) => r.comparison === "regression" && r.movement?.newFailures.length)
    return regression
      ? "Preview isolation · " + code("qa work isolate " + s.work + " --check " + regression.id + " --plan")
      : "Preview a proposed fix · " + code("qa work trial " + s.work + " --patch FILE --plan")
  }
  return s.next && short(s.next)
}

function details(s: Target, later?: Followup) {
  const lines: string[] = []
  const rows = s.rows
    .filter((r) => r.status !== "pass" || r.movement || r.simulated || (s.kind !== "project" && s.kind !== "android" && r.reason))
    .sort((a, b) => priority(a.status) - priority(b.status))
  for (const r of rows.slice(0, 3)) {
    const explain =
      s.kind !== "project" ||
      (r.status !== "pass" && (!r.failures?.length || r.confirmation === "unverified"))
    const check = parts(
      code(r.id),
      r.status,
      r.recorded && "recorded " + short(r.recorded),
      !!r.simulated && "simulated",
      r.confirmation === "reproduced" ? "reproduced" : r.confirmation && "repeat " + short(r.confirmation),
      r.comparison && "comparison " + short(r.comparison),
      r.run && code("qa show " + r.run),
      r.reason && explain && short(r.reason),
    )
    const groups =
      r.movement && s.proof
        ? changeGroups(r.movement)
        : r.failures?.length
          ? [{ label: "Failed examples", names: r.failures }]
          : []
    const observations = r.site
      ? [...siteNotes(r.site), ...r.site.attention.slice(0, 3)].map((s) => short(s, 220))
      : []
    lines.push([check, ...groups.map((g) => g.label + " · " + sample(g.names)), ...observations].join("\n    - "))
  }
  if (rows.length > 3)
    lines.push(
      count(rows.length - 3, "more row") + " in the report · " + sample(rows.slice(3).map((r) => r.id)),
    )
  const stage = s.android?.staging
  const issues = stage ? s.issues.filter((issue) => !stagingIssue(stage, issue)) : s.issues
  if (issues.length) lines.push(sample(issues))
  const gaps = (s.criteria ?? []).flatMap((c, i) => {
    if (c.checks.length && c.outcome === "pass") return []
    const state = c.checks.length ? c.outcome + " via " + c.checks.join(", ") : "unassigned"
    return ["Criterion " + (i + 1) + " " + state]
  })
  if (gaps.length) lines.push(sample(gaps))
  const missing = s.criteria?.findIndex((c) => !c.checks.length) ?? -1
  if (missing >= 0 && s.work && s.proof?.verified && !s.patch && !later) {
    lines.push("Choose an installed check · " + code("qa project show " + s.id))
    lines.push(
      "Preview coverage · " +
        code("qa work revise " + s.work + " --assign " + (missing + 1) + "=CHECK --plan"),
    )
  }
  const changes = s.changes
  if (changes?.review) {
    const { outside, partial, removed } = changes.tests
    if (outside.count) lines.push("Outside selected checks · " + sample(outside.examples, outside.count))
    if (partial.count) lines.push("Partly covered test files · " + sample(partial.examples, partial.count))
    if (removed.count) lines.push("Removed or moved tests · " + sample(removed.examples, removed.count))
    if (changes.attention.length) lines.push(sample(changes.attention.map((a) => a.reason)))
  }
  if (s.investigation && s.reference && s.commit)
    lines.push(
      "Regression search · " + short(investigationLabel(s.investigation, s.reference, s.commit), 210),
    )
  if (s.challenge) {
    const { faults, uncovered } = s.challenge
    const problems = faults.filter((f) => f.state !== "caught")
    const coverage = faults.length
      ? faults.length - problems.length + "/" + count(faults.length, "deliberate fault") + " caught"
      : "No deliberate faults registered"
    lines.push(parts(coverage, !!uncovered.length && "No control for " + sample(uncovered)))
    for (const f of problems.slice(0, 2)) {
      const reason = (!f.work || f.state === "inconclusive") && short(f.reason)
      lines.push(parts(code(f.id), f.state, "check " + code(f.check), reason, f.work && show(f.work)))
    }
    if (problems.length > 2) lines.push(count(problems.length - 2, "more unresolved fault") + ".")
  }
  if (s.omitted?.length) lines.push("Checks outside scope · " + sample(s.omitted))
  if (later) {
    if (later.work !== later.original)
      lines.push(parts("Latest linked request", later.verdict, later.commit.slice(0, 12), show(later.work)))
    const prior = later.earlierCandidate
    if (prior) {
      lines.push(
        parts("Earlier patch at " + prior.commit.slice(0, 12), "needs a new trial", show(prior.work)),
      )
      lines.push("Preview against the latest request · " + code(prior.recheck))
    }
    const fix = later.candidate
    if (fix) {
      lines.push(
        parts(
          "Private patch tested on " + fix.commit.slice(0, 12),
          count(fix.recovered, "failure") + " cleared",
          fix.passed + " passed",
          "commit unverified",
          show(fix.work),
        ),
      )
      lines.push("Retrieve the tested patch · " + code(fix.retrieve))
    }
  } else {
    const action = next(s)
    if (action) lines.push(action)
  }
  return lines
}

// The local terminal shows only the endpoints that need attention.
function staging(s: Target) {
  const notes = stagingNotes(s)
  if (!notes) return []
  const open = notes.routes.filter((r) => !r.met)
  const lines = notes.lines.map((n) => parts(n.label, "**" + n.state.toLowerCase() + "**", md(n.text)))
  lines.splice(1, 0, ...open.slice(0, 3).map((r) => md(r.text)),
    ...(open.length > 3 ? [count(open.length - 3, "more unmet endpoint") + " in the full report"] : []))
  if (notes.recovery)
    lines.push("Review the outstanding cleanup · " + code(notes.recovery.command), md(notes.recovery.text))
  return [...lines, ...notes.limits.map(md)]
}

function priority(status: string) {
  if (status === "fail") return 0
  if (status === "inconclusive") return 1
  return status === "pass" ? 3 : 2
}

// This local handoff is independent of the longer Markdown report inside a ZIP.
export function brief(v: VerificationResult) {
  const tally = visibleScope(v.items) ?? v.summary.passed + "/" + count(v.summary.targets, "target") + " passed"
  const lines = [
    parts("# QA", v.verdict, tally),
    "",
    parts(code("qa verify --result " + v.id), v.ended.slice(0, 16).replace("T", " ") + " UTC"),
  ]
  if (v.previous) {
    const previous = code("qa verify --result " + v.previous.id)
    lines.push("", parts("Previously recorded " + v.previous.verdict, previous))
  }
  if (v.bundle?.intact === false) lines.push("", "**Archive unavailable.** The local result is retained.")

  const w = windowNotes(v)
  if (w) {
    lines.push("", "## Suite-wide release check", "", parts(w.verified ? "**Confirmed**" : "**Not confirmed**", w.headline), "")
    for (const c of w.lines) {
      lines.push("- " + parts("**" + c.environment + "**", c.state.toLowerCase(), short(c.expected, 256)))
      if (c.state !== "Confirmed") lines.push("  - " + short(c.before, 256), "  - " + short(c.after, 256))
    }
    for (const text of w.limits) lines.push("- " + short(text, 256))
  }

  // Keep the original index for comparisons and proof folders when prioritizing action.
  const indexed = v.items.map((s, i) => ({ s, prior: v.previous?.targets[i] }))
  indexed.sort((a, b) => priority(a.s.verdict) - priority(b.s.verdict))
  // Show every target of a release suite. Its size is already limited.
  const shown = isDeployment(v.items[0]) ? indexed.length : 8
  for (const [i, { s, prior }] of indexed.slice(0, shown).entries()) {
    const pass = s.verdict === "pass"
    if (i === 0 || (pass && indexed[i - 1]!.s.verdict !== "pass"))
      lines.push("", pass ? "## Passed in scope" : "## Needs action", "")
    const source = parts(
      s.commit?.slice(0, 12),
      s.patch && (s.patchOrigin === "tracked" ? "tracked patch " : "patch ") + s.patch.slice(0, 12),
      s.patchOrigin === "tracked" && "untracked files excluded",
      s.patchOrigin === "file" && "checkout edits excluded",
      s.reference && "vs reference " + s.reference.slice(0, 12),
      !!s.trackedChanges && !s.patch && "tracked edits excluded",
      s.checkout && s.checkout !== s.commit && "checkout " + s.checkout.slice(0, 12),
    )
    const history =
      prior &&
      (prior.verdict !== s.verdict || prior.commit !== s.commit) &&
      "was " + prior.verdict + (prior.commit ? " at " + prior.commit.slice(0, 12) : "")
    // A staged journey can leave out screenshots. Its receipt is still proof.
    const proven = !!s.proof && (!!s.proof.verified || s.android?.staging?.policy.screenshots === false)
    const proof = parts(
      !proven && "No current proof",
      !!v.bundle?.intact && proven && code(s.proof!.folder),
    )
    const title = "**" + s.kind + " " + s.id + " · " + s.verdict + "**"
    lines.push("- " + parts(title, source, history, measure(s), proof))
    if (s.release) for (const note of releaseNotes(s.release)) lines.push("  - " + short(note, 256))
    if (s.android) lines.push("  - " + parts(code(s.android.package), short(s.android.version), s.android.device, "APK " + code(s.android.sha256)))
    const boot = bootNote(s)
    if (boot) lines.push("  - " + boot)
    if (s.android?.guest) {
      const g = s.android.guest
      lines.push("  - " + parts("Guest GET", code(g.environment + "/" + g.source), g.delivered + "/" + g.requests + " delivered", g.bytes + " bytes"))
    }
    for (const line of staging(s)) lines.push("  - " + line)
    const later = v.followups?.find((f) => f.original === s.work)
    for (const item of details(s, later)) lines.push("  - " + item)
    if (
      s.challenge?.faults.length === 0 &&
      s.proof &&
      (!later || later.original === later.work) &&
      !v.items.some((i) => i.patch)
    )
      lines.push(
        "  - After registering controls · " + code("qa verify --repeat " + v.id + " --add-controls --plan"),
      )
    if (s.work && (!pass || !v.bundle?.intact)) lines.push("  - " + show(s.work))
  }
  const rest = indexed.slice(shown)
  if (rest.length) {
    const open = rest.filter(({ s }) => s.verdict !== "pass").length
    const action = open === 1 ? "1 needs action." : open + " need action."
    lines.push("", parts(count(rest.length, "more target") + " in the full report", action))
  }
  if (v.followups?.length)
    lines.push(
      "",
      "Follow-ups show later local work. The original verdict and ZIP cover only this verification.",
    )
  const reviseFirst = v.items.some(
    (s) =>
      s.challenge?.faults.length === 0 ||
      (s.criteria?.some((c) => !c.checks.length) &&
        !v.followups?.some((f) => f.original === s.work && f.work !== s.work)),
  )
  if (!v.ready && !reviseFirst && !v.items.some((s) => s.patch))
    lines.push(
      "",
      (v.items.some((s) => s.android?.staging ? cleanupOutstanding(s.android.staging) :
        s.kind === "android" && s.issues.includes("Cleanup is unconfirmed."))
        ? "After the cleanup is confirmed, preview a repeat with " : "Preview a repeat with ") +
        code("qa verify --repeat " + v.id + " --plan") + ".",
    )
  if (v.bundle?.intact && v.bundle.sha256) {
    const mode =
      v.bundle.include === "evidence" ? "Evidence " : v.bundle.include === "summary" ? "Summary " : ""
    lines.push("", mode + "ZIP SHA-256 " + code(v.bundle.sha256))
  }
  return lines.join("\n") + "\n"
}
