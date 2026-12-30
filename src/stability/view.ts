import { code, count, parts } from "../brief-text.ts"
import { md } from "../handoff.ts"
import type { CheckReadings, Finding, Measurement, Outside, Reading, Stability, TestAgreement } from "./types.ts"

const findings: Record<Finding, string> = {
  stable: "Stable in this series",
  failing: "Fails consistently",
  review: "Needs a decision",
  unstable: "Unstable",
  unconfirmed: "Unconfirmed",
}
const labels: Record<string, string> = {
  pass: "Passed",
  fail: "Failed",
  review: "Review",
  inconclusive: "Inconclusive",
  cancelled: "Cancelled",
  missing: "No result",
  absent: "Not observed",
  running: "Running",
  interrupted: "Interrupted",
}
const label = (s: string) => labels[s] ?? s
const when = (iso?: string) => iso && iso.replace("T", " ").replace(/\.\d{3}Z$/, " UTC")

function agreement(t: TestAgreement) {
  const total = t.results.length
  const missing = t.counts.missing + t.counts.inconclusive + t.counts.cancelled
  const tally = (["pass", "fail", "review"] as const)
    .filter((s) => t.counts[s])
    .map((s) => t.counts[s] + " " + { pass: "passed", fail: "failed", review: "to review" }[s])
  if (missing) tally.push(missing + " without a result")
  return parts(
    { same: "Same result " + total + " of " + total + " times", contradictory: "Contradictory", incomplete: "Incomplete" }[
      t.agreement
    ],
    tally.join(", "),
  )
}
const checkTitle = (c: CheckReadings) => parts(c.title, !!c.width && c.width + " px")
const reading = (r: Reading) =>
  parts(
    r.measurement + " " + label(r.status),
    r.http !== undefined && "HTTP " + r.http,
    r.ms !== undefined && r.ms + " ms",
    r.status !== "pass" && r.actual,
  )
function measurementNotes(m: Measurement) {
  return [
    m.recorded && "Recorded as " + label(m.recorded).toLowerCase() + " when it finished.",
    m.release && "Release before · " + m.release.before.reason,
    m.release && "Release after · " + (m.release.after?.reason ?? "No final reading."),
    ...m.issues,
  ].filter((s): s is string => !!s)
}
const status = (m: Measurement) => (m.state === "finished" ? label(m.verdict) : m.state === "not-run" ? "Not run" : label(m.state === "unavailable" ? "missing" : m.state))
const outsideTitle = (o: NonNullable<Stability["outside"]>) =>
  count(o.total, "other local report") + " of this exact scope" + (o.failed ? ", " + o.failed + " failed" : "")
const outsideLine = (r: Outside) => parts(label(r.verdict) + " when recorded", when(r.started))
const ordered = (tests: TestAgreement[]) =>
  tests
    .map((t, i) => ({ t, i, rank: t.agreement === "contradictory" ? 0 : t.outcome === "fail" ? 1 : t.agreement === "incomplete" ? 2 : t.outcome === "review" ? 3 : 4 }))
    .sort((a, b) => a.rank - b.rank || a.i - b.i)
    .map(({ t }) => t)

export function brief(s: Stability) {
  const lines = [
    "# Stability · " + md(s.title),
    "",
    "**" + findings[s.finding] + "** · " + md(s.headline),
    "",
    parts(when(s.started), s.release && "release " + md(s.release.expected), s.finished + " of " + s.planned + " measurements finished"),
    "",
  ]
  for (const issue of s.issues) lines.push("- " + md(issue))
  for (const next of s.next) lines.push("- " + md(next))
  if (s.issues.length || s.next.length) lines.push("")
  lines.push("## Tests", "")
  for (const t of ordered(s.tests)) {
    lines.push("- **" + md(t.name) + "** · " + agreement(t))
    lines.push("  - " + t.results.map((r) => r.measurement + " " + label(r.status)).join(" · "))
    for (const r of t.results)
      if (r.reason || r.recorded)
        lines.push(
          "  - Measurement " + r.measurement + " · " +
            parts(!!r.recorded && "recorded as " + label(r.recorded).toLowerCase(), !!r.reason && md(r.reason)),
        )
    for (const c of t.checks) {
      lines.push("  - " + md(checkTitle(c)) + (c.differs ? " · differs" : " · same each time"))
      for (const r of c.readings) lines.push("    - " + md(reading(r)))
    }
    if (t.moreChecks) lines.push("  - " + count(t.moreChecks, "more check") + " in the linked runs")
    for (const next of t.next) lines.push("  - Next · " + md(next))
    const runs = t.results.flatMap((r) => (r.run && r.status !== "pass" ? [r.measurement + " " + code("qa show " + r.run)] : []))
    if (runs.length) lines.push("  - Evidence · " + runs.join(" · "))
  }
  lines.push("", "## Measurements", "")
  for (const m of s.measurements) {
    lines.push(
      "- " + parts(m.number + " **" + status(m) + "**", when(m.started), !!m.id && code("qa verify --result " + m.id + " --brief")),
    )
    for (const note of measurementNotes(m)) lines.push("  - " + md(note))
  }
  if (s.outside) {
    lines.push("", "## Outside this series", "", outsideTitle(s.outside), "")
    for (const r of s.outside.reports) lines.push("- " + parts(outsideLine(r), code("qa verify --result " + r.id + " --brief")))
  }
  lines.push("", "## Limits", "", ...s.limits.map((n) => "- " + md(n)))
  if (s.recheck) lines.push("", "Check the saved evidence again with " + code(s.recheck) + ".")
  return lines.join("\n") + "\n"
}

const e = (s: string) =>
  s.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;")
const badge = (kind: string, name: string) => `<span class="badge ${e(kind)}">${e(name)}</span>`
const items = (values: string[], kind = "") =>
  values.length ? `<ul${kind ? ` class="${kind}"` : ""}>${values.map((v) => `<li>${e(v)}</li>`).join("")}</ul>` : ""

function testCard(t: TestAgreement) {
  const quiet = t.agreement === "same" && t.outcome === "pass"
  const steps = t.results
    .map((r) => `<li>${badge(r.status, r.measurement + " " + label(r.status))}</li>`)
    .join("")
  const reasons = t.results
    .filter((r) => r.reason || r.recorded)
    .map((r) => parts("Measurement " + r.measurement, !!r.recorded && "recorded as " + label(r.recorded).toLowerCase(), r.reason))
  const checks = t.checks
    .map(
      (c) =>
        `<h4>${e(checkTitle(c))} <small>${c.differs ? "Differs" : "Same each time"}</small></h4>${items(c.readings.map(reading))}`,
    )
    .join("")
  const runs = t.results
    .filter((r) => r.run)
    .map((r) => `<li>${r.measurement} ${e(label(r.status))}<code>qa show ${e(r.run!)}</code></li>`)
    .join("")
  return `<section><h3>${e(t.name)}</h3><p class="meta">${e(agreement(t))}</p>
<ol class="steps" aria-label="Results in order">${steps}</ol>
${items(reasons, "issues")}${checks}${t.moreChecks ? `<p class="meta">${e(count(t.moreChecks, "more check"))} in the linked runs</p>` : ""}
${items(t.next, "next")}
${runs ? `<details${quiet ? "" : " open"}><summary>Original runs<span class="hidden"> of ${e(t.name)}</span></summary><ul>${runs}</ul></details>` : ""}</section>`
}

export function page(s: Stability) {
  const tone = { stable: "pass", failing: "fail", unstable: "fail", review: "review", unconfirmed: "inconclusive" }[s.finding]
  const measurements = s.measurements
    .map(
      (m) => `<li><b>Measurement ${m.number}</b> ${badge(m.verdict, status(m))}
${m.started ? `<p class="meta">${e(when(m.started)!)}</p>` : ""}${items(measurementNotes(m))}
${m.id ? `<code>qa verify --result ${e(m.id)} --brief</code>` : ""}</li>`,
    )
    .join("")
  const outside = s.outside
    ? `<h2>Outside this series</h2><section><p>${e(outsideTitle(s.outside))}</p><ul>${s.outside.reports
        .map((r) => `<li>${e(outsideLine(r))}<code>qa verify --result ${e(r.id)} --brief</code></li>`)
        .join("")}</ul></section>`
    : ""
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'">
<title>Stability · ${e(s.title)} · QA Workbench</title>
<style>
*{box-sizing:border-box}body{margin:0;background:#f6f7fb;color:#20283d;font:15px/1.5 system-ui,sans-serif;overflow-wrap:anywhere}
main{max-width:860px;margin:auto;padding:24px clamp(14px,4vw,36px)}
h1,h2,h3,h4,p{margin:0}h1{font-size:clamp(24px,4vw,34px);line-height:1.2;margin:8px 0 14px}h2{font-size:20px;margin:30px 0 12px}
h3{font-size:17px}h4{font-size:14px;margin-top:16px}.lead{font-size:17px;margin:12px 0}
.meta,small,footer{color:#55637e;font-size:13px}h4 small{font-weight:400}
section,.measurements>li{background:white;border:1px solid #dee2ef;border-radius:12px;padding:16px clamp(14px,3vw,22px);margin:0 0 12px}
ul,ol{margin:10px 0 0;padding-left:20px}li{margin:5px 0}.steps,.measurements{list-style:none;padding:0}
.steps{display:flex;flex-wrap:wrap;gap:8px}.steps li{margin:0}
.badge{display:inline-block;border-radius:20px;padding:3px 11px;font-size:13px;font-weight:650;color:#465570;background:#e8ebf3}
.pass{color:#096547;background:#e1f6ef}.fail{color:#a62339;background:#ffecf0}.review{color:#615000;background:#fff2c2}
.issues{color:#952941}.next{background:#f1f0ff;color:#362884;border-radius:8px;padding:10px 14px 10px 32px}
code{display:block;font-size:13px;background:#f1f3f9;border-radius:6px;padding:5px 9px;margin-top:4px}
details{margin-top:14px}summary{cursor:pointer;color:#4636ad;font-weight:600;font-size:14px}
.hidden{position:absolute;width:1px;height:1px;overflow:hidden;clip-path:inset(50%)}
footer{margin-top:26px}@media print{body{background:white}section,.measurements>li{break-inside:avoid}}
</style></head><body><main>
<p class="meta">Stability report${s.started ? " · " + e(when(s.started)!) : ""}</p>
<h1>${e(s.title)}</h1>
${badge(tone, findings[s.finding])}
<p class="lead">${e(s.headline)}</p>
${s.release ? `<p class="meta">Expected release ${e(s.release.expected)}</p>` : ""}
${items(s.issues, "issues")}${items(s.next, "next")}
<h2>Tests</h2>${ordered(s.tests).map(testCard).join("\n")}
<h2>Measurements</h2><ol class="measurements">${measurements}</ol>
${outside}
<footer>${items(s.limits)}${s.recheck ? `<p>Check the saved evidence again on the original workspace.</p><code>${e(s.recheck)}</code>` : ""}</footer>
</main></body></html>
`
}
