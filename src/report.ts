import { blockers, blockerLabels, hostNotes, simulated, skillLabels } from "./run-context.ts"
import { scopeLabel, plannedCriteria } from "./scopes.ts"
import { lstatSync, readFileSync } from "node:fs"
import { join } from "node:path"
import { runPath } from "./local.ts"
import type { Run } from "./model.ts"
import type { Marker } from "./marker.ts"
import { regionStyle } from "./regions.ts"
import { findingHeading, groups, wordingLabels } from "./results.ts"
import { diagnostic, journeyOverview, overview, requirementTitle, separateBlockers } from "./overview.ts"
import { measures, timingSummary } from "./metrics.ts"

function esc(s: string | number) {
  return String(s)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;")
}
// Intentionally self-contained. No executable page content, scripts or external requests.
export function report(r: Run, correction?: Marker["correction"], images = true) {
  const { plan: p, coverage: c } = r
  const { lead, rest, fallback, gaps, count, byWidth } = overview(r)
  const title = requirementTitle(p.goal)
  const journey = journeyOverview(r)
  const separate = separateBlockers(r)
  const details = (summary: string, content: string) =>
    `<details><summary>${esc(summary)}</summary>${content}</details>`
  const unverified = Array.from(
    byWidth,
    ([width, labels]) =>
      `${width ? `<b>${width} px</b>` : ""}<ul>${labels.map((s) => `<li>${esc(s)}</li>`).join("")}</ul>`,
  ).join("")
  const notes = Object.entries(r.notes)
    .filter(([role]) => role !== "reporter" || r.updatedSummary)
    .map(([role, text]) => `<p>${esc(role)} · ${esc(text)}</p>`)
    .join("")
  const { usage, durationMs, actions, browserTimings, interruption } = measures(r)
  const price =
    usage.usd === undefined
      ? "Price unavailable"
      : (usage.priced < usage.calls ? "Partial · " : "") +
        (usage.pricing === "provider" ? "Provider price" : "Estimated price") +
        " $" +
        usage.usd.toFixed(4)
  const stats =
    (usage.calls
      ? `<p>${(durationMs / 1000).toFixed(1)} s · ${actions} browser steps · ${usage.calls} model calls<br>
    ${usage.metered ? usage.total.toLocaleString("en-US") + " tokens" : "Tokens unavailable"} (${usage.metered}/${usage.calls} measured) · ${price}</p>`
      : "") +
    (interruption?.usageMayBeIncomplete
      ? "<p>Model usage may be incomplete. The run stopped before all calls could be accounted for.</p>"
      : "")
  const rows = groups(r)
    .flatMap((g) => g.rows)
    .map((row) => {
      let image = ""
      if (images && row.evidence && /^shot-\d+\.png$/.test(row.evidence)) {
        try {
          const path = join(runPath(r.id), row.evidence)
          if (!lstatSync(path).isFile()) throw new Error("Missing screenshot")
          const png = readFileSync(path).toString("base64")
          const marks =
            row.regions?.map((box) => `<i aria-hidden="true" style="${regionStyle(box)}"></i>`).join("") ?? ""
          const toggle = marks
            ? `<label><input type="checkbox" checked> Highlight ${row.regions?.length === 1 ? "element" : "elements"}</label>`
            : ""
          image = `<details><summary>View evidence</summary>${toggle}<span class="bitmap ${esc(row.status)}"><img alt="${esc(row.title)}" src="data:image/png;base64,${png}">${marks}</span></details>`
        } catch {
          image = "<p>Image unavailable</p>"
        }
      }
      const clause =
        !row.quality &&
        plannedCriteria(p).find(({ check, checkpoint }) => check === row.check && checkpoint.id === row.id)
          ?.checkpoint.requirement
      const steps = row.steps ?? p.checks.find((c) => c.id === row.check)?.instructions ?? []
      const explanation = row.wordingReview
        ? `<dt>AI review · ${esc(wordingLabels[row.wordingReview.conclusion])}</dt><dd>${esc(row.wordingReview.explanation)}</dd>`
        : row.advice
          ? `<dt>Next step</dt><dd>${esc(row.advice)}</dd>`
          : ""
      const card = `<article><div><b class="${esc(row.status)}">${esc(row.status)}</b> · ${esc(scopeLabel(row))} · ${esc(row.check)} / ${esc(row.id)}</div>
      <h2>${row.quality ? "Quality · " : ""}${esc(findingHeading(row))}</h2><dl><dt>Expected</dt><dd>${esc(row.expected)}</dd>
      <dt>Observed</dt><dd>${esc(row.actual)}</dd>${clause && clause !== row.expected ? `<dt>Request</dt><dd>“${esc(clause)}”</dd>` : ""}${explanation}</dl>
      ${steps.length ? `<details><summary>Reproduce</summary><ol>${steps.map((s) => `<li>${esc(s)}</li>`).join("")}</ol></details>` : ""}${image}</article>`
      return diagnostic(row) ? details(row.title + " · " + scopeLabel(row), card) : card
    })
    .join("")
  return `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
  <meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data:; style-src 'unsafe-inline'">
  <title>${esc(title)} · QA Workbench</title><style>
  body{max-width:820px;margin:40px auto;padding:0 20px 60px;font:16px/1.5 system-ui;color:#17233c;overflow-wrap:anywhere}
  small,b,dt{font-weight:650}b{text-transform:uppercase;letter-spacing:.07em;font-size:13px}.pass{color:#057057}.review{color:#8e5300}.fail{color:#b12a33}
  article{border-top:1px solid #d5dce2;margin:25px 0;padding-top:20px;break-inside:avoid}
  h1{line-height:1.13}h2{font-size:20px;margin:10px 0}dl{display:grid;grid-template-columns:100px 1fr;gap:8px}dd{margin:0}
  summary{cursor:pointer;color:#3444aa;margin:8px 0}img{display:block;max-width:100%;max-height:700px}
  label{display:block;margin:10px 0;cursor:pointer}.bitmap{position:relative;display:inline-block;max-width:100%;line-height:0;box-shadow:0 0 0 1px #ddd}
  .bitmap i{position:absolute;box-shadow:0 0 0 1px white,0 0 0 4px currentColor,0 0 0 5px white;outline:1px solid currentColor;border-radius:4px;pointer-events:none}
  label:has(input:not(:checked))+.bitmap i{display:none}header{color:#47566e}
  </style><header>QA WORKBENCH &nbsp; / &nbsp; LOCAL REPORT</header><h1>${esc(title)}</h1>
  ${correction ? `<p class="review"><strong>Test expectation withdrawn.</strong> Check the corrected expectation before filing an issue.${correction.correctedBy ? " Corrected run <code>" + esc(correction.correctedBy) + "</code>." : ""}</p>` : ""}
  ${title !== p.goal ? details("Full requirement", `<p>${esc(p.goal)}</p>`) : ""}
  <b class="${esc(r.verdict)}">${esc(r.verdict)}</b> · ${c.reached} of ${c.required} required observations reached
  ${simulated(r) ? '<p class="review"><b>Simulated setup</b> · This run covers the web view with a simulated host or input.</p>' : ""}
  ${(separate.length ? [] : blockers(r))
    .map((k) => "<strong>" + esc(blockerLabels[k]) + "</strong>")
    .join(" · ")}
  ${
    r.skills?.length
      ? details(
          "Skills used",
          r.skills
            .map(
              (s) =>
                "<p><b>" +
                esc(s.name) +
                "</b> · " +
                skillLabels[s.kind] +
                " · " +
                (s.status === "ready" ? "prepared" : "blocked") +
                "<br>" +
                esc(s.summary) +
                hostNotes(s.hostVisits)
                  .map((v) => "<br>" + esc(v))
                  .join("") +
                "</p>",
            )
            .join(""),
        )
      : ""
  }
  ${lead || fallback ? `<h2>${lead ? "Reporter summary" : "What happened"}</h2><p>${esc(lead || fallback)}</p>` : ""}
  ${rest ? details("More from the reporter", `<p>${esc(rest)}</p>`) : ""}
  ${separate.map(({ label, detail }) => `<p class="review"><b>Also blocked · ${esc(label)}</b>${detail ? "<br>" + esc(detail) : ""}</p>`).join("")}
  ${journey ? `<p>Requested behavior · <b class="${esc(journey.behavior)}">${esc(journey.behavior)}</b>${journey.planned ? ` · ${journey.passed} of ${journey.planned} planned checks passed` : ""}<br>${esc(journey.headline)}</p>${details("What was checked?", `<p>${esc(journey.detail)}</p>`)}` : ""}
  ${gaps.map((gap) => `<p>${esc(gap)}</p>`).join("")}
  ${count ? details(`${count} unverified observation${count === 1 ? "" : "s"}`, unverified) : ""}
  <p>${esc(p.target)} · ${esc(p.locale)} · ${esc(p.timezone)} · Chrome ${esc(r.browser || "—")}<br>${esc(r.started)} · ${esc(r.id)}</p>
  ${stats}
  ${browserTimings.length ? details("Browser timings in this test", browserTimings.map((t) => `<p>${t.width} px · ${esc(timingSummary(t))}</p>`).join("")) : ""}
  ${rows}
  ${notes ? details("Agent notes", notes) : ""}
  <details><summary>Timeline</summary>${r.events.map((e) => `<p>${esc(new Date(e.at).toISOString())} · ${esc(e.text)}</p>`).join("")}</details>
  <small>Private report. Review for sensitive content before sharing.</small></html>`
}
