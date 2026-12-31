import { md } from "../handoff.ts"
import { bootNote, releaseNotes, siteNotes } from "./site-notes.ts"
import { windowNotes } from "./release-window-notes.ts"
import { cleanupIssue, stagingNotes } from "./staging-notes.ts"
import { changeLabel, changeNotes } from "../work/change-notes.ts"
import { changeGroups } from "../work/movement.ts"
import { challengeLabel, uncovered } from "./challenge-notes.ts"
import { investigationLabel } from "./investigation-notes.ts"
import type { Target, Verification } from "./run.ts"

const when = (iso: string) => iso.replace("T", " ").replace(/\.\d{3}Z$/, " UTC")
const labels: Record<string, string> = {
  pass: "Passed",
  fail: "Failed",
  review: "Review",
  inconclusive: "Incomplete",
  cancelled: "Cancelled",
  separate: "Separate run",
  agent: "Needs a model",
  unavailable: "Unavailable",
  withdrawn: "Withdrawn",
}
const label = (s: string) => labels[s] ?? s
const measurement = (s: Target) => {
  const t = s.tests
  return t
    ? [t.passed + " passed", t.failed + " failed", t.skipped + " skipped"].join(" · ")
    : s.rows.filter((r) => r.status === "pass").length + " of " + s.rows.length +
      (s.kind === "android" ? " steps passed" : " saved tests passed")
}
const proofPage = (s: Target) =>
  s.proof && s.proof.folder + (s.kind === "project" ? "index.html" : s.kind === "android" ? "receipt.json" : "brief.md")
const boundary = (s: Target) =>
  !s.commit
    ? ""
    : [
        s.patchOrigin === "tracked"
          ? "Tested a private copy with tracked edits. Untracked files were excluded."
          : s.patchOrigin === "file"
            ? "Tested the supplied patch against the base commit. Checkout edits were excluded."
            : s.trackedChanges
              ? "Tested committed files only. Local tracked edits were excluded. Use qa verify " +
                s.id +
                " --tracked to test them."
              : "Tested committed files only.",
        s.checkout && s.checkout !== s.commit && "The checkout was at " + s.checkout.slice(0, 10) + ".",
      ]
        .filter(Boolean)
        .join(" ")
const detail = (s: Target) =>
  [
    s.kind === "project" ? "Project" : s.kind === "android" ? "Android" : s.kind === "environment" ? "Deployment" : "Saved tests",
    s.id,
    s.android && s.android.package + " " + s.android.version,
    s.android?.device,
    s.android?.guest && "GET " + s.android.guest.environment + "/" + s.android.guest.source +
      " · " + s.android.guest.delivered + "/" + s.android.guest.requests + " delivered · " + s.android.guest.bytes + " bytes",
    s.android && "APK " + s.android.sha256,
    s.commit?.slice(0, 10),
    s.patch && "patch " + s.patch.slice(0, 10),
    s.reference && !s.patch && "reference " + s.reference.slice(0, 10),
    s.rows.length && measurement(s),
  ]
    .filter(Boolean)
    .join(" · ")
const caution =
  "The report covers the listed checks and revisions. File hashes detect changes but cannot identify the author. Review private names and requirements before sharing."

// The recovery command replaces the same command inside a sentence.
const issues = (s: Target) => {
  const stage = s.android?.staging
  return stage ? s.issues.filter((text) => !cleanupIssue(stage, text)) : s.issues
}
const action = (s: Target) => {
  const notes = stagingNotes(s)
  return notes ? notes.next : s.next
}
function staging(s: Target) {
  const notes = stagingNotes(s)
  if (!notes) return []
  const { lines, routes, limits, recovery } = notes
  return [
    "### Staging check", "",
    ...lines.map((n) => "- **" + n.label + " · " + n.state + "** · " + md(n.text)),
    ...(recovery ? ["", "Review the outstanding cleanup · `" + recovery.command + "`", "", md(recovery.text)] : []),
    "", ...limits.flatMap((text) => [md(text), ""]),
    "Reviewed requests", "",
    ...routes.map((r) => "- " + (r.met ? "" : "**Not met** · ") + md(r.text)), "",
    ...(issues(s).length ? ["Recorded issues", ""] : []),
  ]
}

function earlier(v: Verification, i: number) {
  const prior = v.previous?.targets[i]
  return prior
    ? "Earlier result · " + label(prior.verdict) + (prior.commit ? " · " + prior.commit.slice(0, 10) : "")
    : ""
}
export function brief(v: Verification) {
  const lines = [
    "# " + md(v.title),
    "",
    "**" + label(v.verdict) + "** · " + v.summary.passed + " of " + v.summary.targets + " targets passed",
    "",
    when(v.ended) + " · " + v.id,
    "",
  ]
  if (v.previous)
    lines.push("Previous report · " + v.previous.id + " · " + label(v.previous.verdict) + " as recorded", "")
  const w = windowNotes(v)
  if (w) {
    lines.push("## Suite-wide release check", "", "**" + (w.verified ? "Confirmed" : "Not confirmed") + "** · " + md(w.headline), "")
    for (const c of w.lines)
      lines.push("- **" + c.environment + " · " + c.state + "** · " + md(c.expected),
        "  - " + md(c.before), "  - " + md(c.after))
    lines.push("", ...w.limits.map(md), "")
  }
  for (const [i, s] of v.items.entries()) {
    lines.push("## " + md(s.title), "", "**" + label(s.verdict) + "** · " + md(detail(s)), "")
    const boot = bootNote(s)
    if (boot) lines.push(boot, "")
    if (s.release) lines.push(...releaseNotes(s.release).map((line) => "- " + md(line)), "")
    lines.push(...staging(s))
    if (v.previous) lines.push(earlier(v, i), "")
    if (s.commit) lines.push("Commit · " + s.commit, "")
    if (boundary(s)) lines.push(md(boundary(s)), "")
    if (s.patch) lines.push("Patch · " + s.patch, "")
    if (s.reference) lines.push("Reference · " + s.reference, "")
    if (s.work) lines.push("Work · " + s.work, "")
    if (s.changes)
      lines.push(md(changeLabel(s.changes)), ...changeNotes(s.changes).map((n) => "- " + md(n)), "")
    for (const text of issues(s)) lines.push("- " + md(text))
    const next = action(s)
    if (next) lines.push("", md(next), "")
    if (s.investigation && s.reference && s.commit) {
      const d = s.investigation
      lines.push("### Regression search", "", md(investigationLabel(d, s.reference, s.commit)), "")
      if ("probes" in d)
        for (const p of d.probes)
          lines.push(
            "- [" + p.commit + " · " + label(p.outcome) + " twice](" + p.proof.folder + "index.html)",
          )
      lines.push("")
    }
    if (s.challenge) {
      lines.push("### Test reliability", "", challengeLabel(s.challenge), "")
      for (const f of s.challenge.faults)
        lines.push(
          "- **" +
            md(f.state) +
            "** · " +
            md(f.title) +
            " · " +
            md(f.reason) +
            (f.proof ? " [Fault trial](" + f.proof.folder + "index.html)" : ""),
        )
      if (s.challenge.uncovered.length) lines.push("", md(uncovered(s.challenge.uncovered)))
      lines.push("")
    }
    if (s.criteria?.length) {
      lines.push("### Acceptance criteria", "")
      for (const c of s.criteria)
        lines.push(
          "- **" +
            label(c.outcome) +
            "** · " +
            md(c.text) +
            " · " +
            md(c.checks.join(", ") || "No check assigned"),
        )
    }
    if (s.rows.length) lines.push("", "### Checks", "")
    for (const r of s.rows) {
      lines.push("- **" + md(label(r.status)) + "** · " + md(r.title))
      if (r.site) for (const line of [...siteNotes(r.site), ...r.site.attention]) lines.push("  - " + md(line))
      if (r.simulated) lines.push("  - Simulated environment")
      if (r.recorded) lines.push("  - Recorded outcome · " + md(label(r.recorded)))
      for (const text of [r.reason, r.confirmation, r.comparison, ...(r.movement ? [] : (r.failures ?? []))])
        if (text) lines.push("  - " + md(text))
      for (const { label, names } of changeGroups(r.movement))
        for (const name of names) lines.push("  - **" + label + "** · " + md(name))
      if (r.run && s.proof)
        lines.push("  - [Run " + r.run + "](" + s.proof.folder + "runs/" + r.run + "/brief.md)")
    }
    if (s.omitted?.length) lines.push("", "Outside this scope · " + md(s.omitted.join(", ")))
    if (s.proof) lines.push("", "[Open supporting report](" + proofPage(s) + ")")
    lines.push("")
  }
  return lines.concat(caution, "").join("\n")
}

const e = (s: string) =>
  s.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;")
const badge = (status: string) => `<span class="badge ${e(status)}">${e(label(status))}</span>`
function stagingCard(s: Target) {
  const notes = stagingNotes(s)
  if (!notes) return ""
  const { lines, routes, limits, recovery } = notes
  const state = (tone: string, text: string) => `<span class="badge ${tone}">${e(text)}</span>`
  return `
    <h3>Staging check</h3>
    <ul class="window">${lines.map((n) => `<li>${state(n.tone, n.state)}<div><b>${e(n.label)}</b><small>${e(n.text)}</small></div></li>`).join("")}</ul>
    ${recovery ? `<div class="next"><b>Review the outstanding cleanup</b><div><code>${e(recovery.command)}</code></div>${e(recovery.text)}</div>` : ""}
    ${limits.map((text) => `<p class="meta">${e(text)}</p>`).join("")}
    <details${routes.every((r) => r.met) ? "" : " open"}><summary>Reviewed requests</summary><ul class="window">${routes.map((r) => `<li>${state(r.met ? "pass" : "inconclusive", r.met ? "Met" : "Not met")}<div>${e(r.text)}</div></li>`).join("")}</ul></details>`
}
const proofLabel = (s: Target) =>
  s.android?.staging?.policy.screenshots === false ? "Receipt only · screenshots off by choice"
    : s.proof!.verified + " " + (s.kind === "project" ? "files" : s.kind === "android" ? "screenshots" : "runs") + " verified"
function card(s: Target, i: number, v: Verification, images: boolean) {
  const d = s.investigation
  const search =
    d && s.reference && s.commit
      ? "<h3>Regression search</h3><p>" +
        e(investigationLabel(d, s.reference, s.commit)) +
        "</p>" +
        ("probes" in d && d.probes.length
          ? "<ul>" +
            d.probes
              .map(
                (p) =>
                  "<li>" +
                  badge(p.outcome) +
                  '<a href="' +
                  p.proof.folder +
                  'index.html">' +
                  e(p.commit.slice(0, 12)) +
                  " · Two attempts</a></li>",
              )
              .join("") +
            "</ul>"
          : "")
      : ""
  const c = s.challenge
  const faults = c
    ? `<h3>Test reliability</h3><p>${e(challengeLabel(c))}</p><ul>${c.faults.map((f) => `<li><b>${e(f.state)}</b><div>${e(f.title)}<small>${e(f.check + " · " + f.reason)}</small>${f.proof ? `<a href="${f.proof.folder}index.html">Fault trial</a>` : ""}</div></li>`).join("")}</ul>${c.uncovered.length ? `<p class="meta">${e(uncovered(c.uncovered))}</p>` : ""}`
    : ""
  const facts = (s.criteria ?? [])
    .map(
      (c) =>
        `<li>${badge(c.outcome)}<div><b>${e(c.text)}</b><small>${e(c.checks.join(", ") || "No check assigned")}</small></div></li>`,
    )
    .join("")
  const rows = [...s.rows]
    .sort((a, b) => s.kind === "android" ? 0 : Number(a.status === "pass") - Number(b.status === "pass"))
    .map((r) => {
      const notes = [
        r.simulated && "Simulated environment",
        r.recorded && "Recorded outcome · " + label(r.recorded),
        r.reason,
        ...(r.site ? [...siteNotes(r.site), ...r.site.attention] : []),
        r.confirmation === "reproduced" ? "Reproduced in a second clean copy" : r.confirmation,
        r.comparison && "Comparison · " + r.comparison,
      ]
        .filter(Boolean)
        .join(" · ")
      const proof = r.run && s.proof ? `<a href="${s.proof.folder}runs/${r.run}/brief.md">Run report</a>`
        : images && r.screen && s.proof
          ? `<a href="${s.proof.folder}${r.screen.file}">Open screenshot · ${e(r.id)}</a>` : ""
      const groups = r.movement
        ? changeGroups(r.movement)
        : [{ label: "Failed test", names: r.failures ?? [] }]
      const examples = groups
        .flatMap(({ label, names }) => names.map((f) => `<div><b>${label}</b> · ${e(f)}</div>`))
        .join("")
      return `<li>${badge(r.status)}<div><b>${e(r.title)}</b>${notes ? `<small>${e(notes)}</small>` : ""}${examples}${proof}</div></li>`
    })
    .join("")
  const proof = s.proof ? `<a href="${proofPage(s)}">Supporting report ↗</a>` : ""
  const next = action(s)
  const boot = bootNote(s)
  return `<section id="target-${i + 1}">
    <div class="line"><h2>${e(s.title)}</h2>${badge(s.verdict)}</div>
    <p class="meta">${e(detail(s))}</p>${boot ? `<p class="meta">${e(boot)}</p>` : ""}${stagingCard(s)}
    ${s.release ? releaseNotes(s.release).map((note) => `<p class="meta">${e(note)}</p>`).join("") : ""}
    ${v.previous ? `<p class="meta">${e(earlier(v, i))}</p>` : ""}
    ${boundary(s) ? `<p class="${s.trackedChanges || s.patch ? "issue" : "meta"}">${e(boundary(s))}</p>` : ""}
    ${s.changes ? [changeLabel(s.changes), ...changeNotes(s.changes)].map((t) => `<p class="${s.changes?.review ? "issue" : "meta"}">${e(t)}</p>`).join("") : ""}
    ${issues(s).map((n) => `<p class="issue">${e(n)}</p>`).join("")}
    ${next ? `<p class="next">${e(next)}</p>` : ""}
    ${search}
    ${faults}
    ${facts ? `<h3>Acceptance criteria</h3><ul>${facts}</ul>` : ""}
    ${rows ? `<details${s.verdict === "pass" && s.kind !== "android" ? "" : " open"}><summary>${s.rows.length === 1 ? "One check" : s.rows.length + " checks"}</summary><ul>${rows}</ul></details>` : ""}
    ${s.omitted?.length ? `<p class="meta">Outside this scope · ${e(s.omitted.join(", "))}</p>` : ""}
    ${proof ? `<div class="line tail">${proof}<small>${proofLabel(s)}</small></div>` : ""}
  </section>`
}

function windowCard(v: Verification) {
  const w = windowNotes(v)
  if (!w) return ""
  const state = (text: string) => `<span class="badge ${text === "Confirmed" ? "pass" : "inconclusive"}">${text}</span>`
  return `<section id="release-window">
    <div class="line"><h2>Suite-wide release check</h2>${state(w.verified ? "Confirmed" : "Not confirmed")}</div>
    <p class="${w.verified ? "meta" : "issue"}">${e(w.headline)}</p>
    <ul class="window">${w.lines.map((c) => `<li>${state(c.state)}<div><b>${e(c.environment)}</b><small>${e(c.expected)}</small><small>${e(c.before)}</small><small>${e(c.after)}</small></div></li>`).join("")}</ul>
    ${w.limits.map((text) => `<p class="meta">${e(text)}</p>`).join("")}
  </section>`
}

export function overview(v: Verification, images = false) {
  const ordered = v.items
    .map((s, i) => ({ s, i }))
    .sort((a, b) => Number(a.s.verdict === "pass") - Number(b.s.verdict === "pass"))
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'">
<title>${e(v.title)} · QA Workbench</title>
<style>
*{box-sizing:border-box}body{margin:0;background:#f6f7fb;font:15px/1.5 system-ui,sans-serif;color:#20283d;overflow-wrap:anywhere}
header{background:white;border-bottom:1px solid #dfe3ed}header>div,main,footer{max-width:1080px;padding:20px clamp(14px,4vw,36px);margin:auto}
.line,nav{display:flex;align-items:center;justify-content:space-between;gap:8px 18px;flex-wrap:wrap}
.brand:before{content:"";display:inline-block;width:11px;height:11px;background:#5746c9;border-radius:4px;margin-right:10px}
a{color:#4536ae;text-underline-offset:3px;font-weight:600;font-size:14px}a:hover{color:#272051}
h1,h2,h3,p{margin:0}h1{font-size:clamp(28px,4vw,43px);line-height:1.13;letter-spacing:-.04em;margin:12px 0}
h2{font-size:20px;letter-spacing:-.023em;line-height:1.3}h3{font-size:15px;margin-top:20px}
.meta,small,footer{display:block;color:#55637e;font-size:13px;margin-top:5px}
.badge{color:#615000;background:#fff2c2;display:inline-block;border-radius:20px;padding:4px 11px;font-size:13px;font-weight:650;line-height:1.4;justify-self:start}
.pass{color:#096547;background:#e1f6ef}.fail{color:#a62339;background:#ffecf0}.cancelled,.inconclusive{background:#e8ebf3;color:#465570}
.summary{display:flex;align-items:center;gap:10px;flex-wrap:wrap;margin:15px 0 25px}
.layout{display:grid;grid-template-columns:235px minmax(0,1fr);gap:22px;align-items:start}
aside,section{background:white;padding:clamp(15px,3vw,23px);border:1px solid #dee2ef;border-radius:13px;box-shadow:0 2px 6px #30447405;min-width:0}
aside{position:sticky;top:15px;padding:16px;max-height:90vh;overflow:auto}aside a{display:flex;gap:9px;font-weight:500;align-items:baseline;color:#35415b;padding:9px 0;text-decoration:none}
aside a:hover{text-decoration:underline}aside a:before{content:"";width:8px;height:8px;flex:none;border-radius:50%;background:#a06913}
aside .good:before{background:#118660}aside .bad:before{background:#c33251}
section+section{margin-top:17px}section{scroll-margin:20px}summary{cursor:pointer;color:#4636ad;font-size:14px;font-weight:600}
details,.tail{margin-top:16px;padding-top:13px;border-top:1px solid #e6e9f2}ul{list-style:none;padding:0;margin:13px 0 0}
li{display:grid;grid-template-columns:100px minmax(0,1fr);align-items:start;gap:8px;margin:12px 0;font-size:14px}
.window li{grid-template-columns:165px minmax(0,1fr)}
.failure,.issue{color:#952941;font-size:14px;margin-top:8px}.next{background:#f1f0ff;color:#362884;padding:12px 15px;border-radius:8px;margin-top:14px;font-size:14px}
@media(max-width:740px){.layout{grid-template-columns:minmax(0,1fr);gap:14px}aside{position:static;max-height:none;display:flex;flex-wrap:wrap;gap:0 16px}aside strong{width:100%}li,.window li{grid-template-columns:minmax(0,1fr)}}
@media print{body{background:white}header,aside{display:none}.layout{display:block}section{break-inside:avoid}details>*{display:block}}
</style></head>
<body><header><div class="line"><strong class="brand">QA Workbench</strong><nav><a href="brief.md">Markdown</a><a href="verification.json">Results</a><a href="manifest.json">File hashes</a></nav></div></header>
<main><p class="meta">Verification · ${e(when(v.ended))}</p>
<h1>${e(v.title)}</h1>
<div class="summary">${badge(v.verdict)}<b>${v.summary.passed} of ${v.summary.targets} targets passed</b></div>
${v.previous ? `<p class="meta">Previous report · ${e(v.previous.id)} · ${e(label(v.previous.verdict))} as recorded</p>` : ""}
<div class="layout"><aside><strong>In this report</strong>
${v.releaseWindow ? `<a href="#release-window" class="${windowNotes(v)!.verified ? "good" : ""}">Release check</a>` : ""}
${ordered.map(({ s, i }) => `<a href="#target-${i + 1}" class="${s.verdict === "pass" ? "good" : s.verdict === "fail" ? "bad" : ""}">${e(s.id)}</a>`).join("")}
</aside><div>${windowCard(v)}${ordered.map(({ s, i }) => card(s, i, v, images)).join("")}</div></div></main>
<footer>${caution}<p>${e(v.id)}</p></footer></body></html>`
}
