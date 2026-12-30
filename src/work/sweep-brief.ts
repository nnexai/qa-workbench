import { code, count, parts, sample, short, show } from "../brief-text.ts"
import { changeLabel, changeNotes } from "./change-notes.ts"
import type { ChangeSummary } from "./change-types.ts"
import { followup } from "./followup.ts"
import { reviewContext, work } from "./store.ts"
import { failureNames, testCounts } from "./summary.ts"
import type { sweep } from "./sweep.ts"

type Sweep = Awaited<ReturnType<typeof sweep>>
const max = 8

function reasons(c: ChangeSummary) {
  // A long list of extra checks must not crowd out why a review is needed.
  const notes = changeNotes(c, "review")
  const lines = notes.slice(0, 3).map((note) => short(note))
  if (notes.length > 3) lines.push(count(notes.length - 3, "more reason") + " in the JSON report.")
  return lines
}

function scope(p: Sweep["plans"][number]) {
  const title = p.repair ? "recheck repair" : p.previous ? "request" : (p.origin ?? "project")
  const range = p.from && "from " + p.from.slice(0, 10)
  const base = p.against && "compare with " + p.against.slice(0, 10)
  const lines = [
    parts(code(p.project), title, p.commit.slice(0, 10), range, base, p.budget + "s budget"),
    "Checks · " + p.checks.join(", "),
  ]
  if (p.previous) lines.push(parts(short(p.title), show(p.previous)))
  if (p.rechecks?.length) lines.push("Retain unresolved checks · " + p.rechecks.join(", "))
  const c = p.changes
  if (c) {
    lines.push(parts(changeLabel(c), c.review && "needs review"))
    lines.push(...reasons(c))
  }
  return lines
}

// Read only receipts already named by the sweep. Supplement its snapshot
// with verified private fixes without changing the decision or exit code.
function evidence(context: ReturnType<typeof reviewContext>, id: string) {
  const lines: string[] = []
  try {
    const w = work(id)
    if (w.integrity) return ["Evidence incomplete. Inspect the stored files.", show(id)]
    const t = testCounts(w)
    const failed = w.results.filter((r) => r.outcome === "fail")
    if (w.error) lines.push(short(w.error))
    else if (w.plan.gaps.length) lines.push(count(w.plan.gaps.length, "missing assignment"))
    else if (w.concerns?.length) lines.push(short(w.concerns[0]!.reason))
    const incomplete = w.results.filter((r) => r.outcome === "inconclusive" || r.outcome === "review")
    if (incomplete.length) lines.push("Check evidence · " + sample(incomplete.map((r) => r.id)))
    if (t.passed + t.failed + t.skipped)
      lines.push(parts(t.passed + " passed", t.failed + " failed", t.skipped + " skipped"))
    for (const r of failed.slice(0, 3)) {
      const names = failureNames(r.attempts[0])
      lines.push(
        parts(code(r.id), r.confirmation === "reproduced" ? "reproduced" : "unconfirmed", sample(names)),
      )
    }
    if (failed.length > 3) lines.push(count(failed.length - 3, "more failing check"))
    if (w.plan.changes?.review) lines.push(...reasons(w.plan.changes))
    const f = w.verdict === "fail" ? followup(w, context) : undefined
    if (f?.candidate && f.work === id) {
      const fix = f.candidate
      lines.push(
        parts(
          "Private patch at " + fix.commit.slice(0, 10),
          count(fix.recovered, "failure") + " cleared",
          "commit unverified",
        ),
      )
      lines.push(code(fix.retrieve))
    } else if (f?.earlierCandidate && f.work === id) {
      lines.push("Earlier patch needs a new trial · " + code(f.earlierCandidate.recheck))
    } else if (f && f.work !== id) {
      lines.push(parts("Newer request result", f.verdict, show(f.work)))
    }
  } catch {
    return ["The local receipt could not be opened. Check the project board."]
  }
  return [...lines.filter(Boolean), show(id)]
}

export function sweepBrief(s: Sweep, projects: string[] | undefined, exit: number) {
  const preview = s.preview,
    submitted = !preview && !s.status
  const label = preview
    ? "preview"
    : submitted
      ? "submission only"
      : exit
        ? "needs attention"
        : "clear in scope"
  const lines = [
    parts("# QA sweep", s.mode, label),
    "",
    parts(
      preview ? s.plans.length + " proposed" : s.items.length + " submitted",
      s.skipped.length + " skipped",
      (s.held?.length ?? 0) + " held",
      s.blocked.length + " blocked",
      s.remaining && count(s.remaining.length, "open request"),
    ),
  ]
  const context = reviewContext()
  const seen = new Set<string>()
  const review = (id: string) => {
    if (seen.has(id)) return []
    seen.add(id)
    return evidence(context, id)
  }
  let omitted = false
  function section<T>(title: string, rows: T[], describe: (r: T) => string[]) {
    if (!rows.length) return
    lines.push("", "## " + title, "")
    for (const r of rows.slice(0, max)) lines.push("- " + describe(r).join("\n  - "))
    if (rows.length > max) {
      omitted = true
      lines.push("- " + (rows.length - max) + " more in the JSON report.")
    }
  }
  section("Blocked", s.blocked, (b) => {
    const ref = b.work ?? b.previous
    return [parts(code(b.id), short(b.reason, 220)), ...(ref ? [show(ref)] : [])]
  })
  section("Still unresolved", s.held ?? [], (h) => [
    parts(code(h.id), h.verdict, h.origin === "request" && "request", h.commit.slice(0, 10)),
    ...(h.verdict === "fail" ? [] : [short(h.reason)]),
    ...review(h.work),
  ])
  if (preview) section("Proposed runs", s.plans, scope)
  else {
    const results = [...s.items].sort((a, b) => Number(a.verdict === "pass") - Number(b.verdict === "pass"))
    section(submitted ? "Queue" : "Measured", results, (w) => [
      parts(
        code(w.project),
        w.verdict,
        w.commit.slice(0, 10),
        !!w.request && "request",
        !submitted && w.passed + "/" + count(w.total, "check") + " passed",
      ),
      ...(submitted
        ? [code("qa work wait " + w.id + " --summary")]
        : w.verdict === "pass"
          ? [show(w.id)]
          : review(w.id)),
    ])
  }
  section(
    "Open requests",
    (s.remaining ?? []).filter((r) => !seen.has(r.id)),
    (r) => [parts(code(r.project), r.verdict, r.action), ...review(r.id)],
  )
  if (s.status && s.mode !== "requests") {
    const current = s.status.filter((p) => p.verdict !== "pass" || p.active.length)
    section("Project attention", current, (p) => [
      parts(
        code(p.id),
        p.verdict,
        sample(p.attention),
        !!p.active.length && count(p.active.length, "pending run"),
      ),
    ])
    if (!current.length && s.status.length)
      lines.push(
        "",
        count(s.status.length, "project") +
          " clear on the board. Requests and holds are assessed separately.",
      )
  }
  section("Skipped", s.skipped, (r) => [parts(code(r.id), short(r.reason), r.previous && show(r.previous))])
  if (omitted) lines.push("", "Read the full JSON before acting. Omit " + code("--brief") + ".")
  if (preview) {
    lines.push("", "Preview only. No tests started.")
    if (s.plans.length && !omitted) {
      const filter = projects ? " --project " + projects.join(",") : ""
      lines.push(
        "Run the proposed checks · " +
          code("qa work sweep --mode " + s.mode + filter + " --expect " + s.stamp + " --brief"),
      )
    }
  } else if (submitted) lines.push("", "Submission only. Check completed work before reporting a result.")
  return lines.join("\n") + "\n"
}
