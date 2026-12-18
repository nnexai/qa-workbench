import { readFileSync } from "node:fs"
import { join } from "node:path"
import { runPath } from "./local.ts"
import type { Run } from "./model.ts"
import { groups } from "./results.ts"
import { measures } from "./metrics.ts"

function esc(s: string | number) {
  return String(s)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;")
}
// Intentionally self-contained. No executable page content, scripts or external requests.
export function report(r: Run) {
  const { plan: p, coverage: c } = r
  const gaps = [...p.coverageGaps, ...c.missing]
  const { usage, durationMs, actions } = measures(r)
  const price =
    usage.usd === undefined
      ? "Price unavailable"
      : (usage.priced < usage.calls ? "Partial · " : "") +
        (usage.pricing === "provider" ? "Provider price" : "Estimated price") +
        " $" +
        usage.usd.toFixed(4)
  const stats = usage.calls
    ? `<p>${(durationMs / 1000).toFixed(1)} s · ${actions} browser steps · ${usage.calls} model calls<br>
    ${usage.metered ? usage.total.toLocaleString("en-US") + " tokens" : "Tokens unavailable"} (${usage.metered}/${usage.calls} measured) · ${price}</p>`
    : ""
  const rows = groups(r)
    .flatMap((g) => g.rows)
    .map((row) => {
      let image = ""
      if (row.evidence && /^shot-\d+\.png$/.test(row.evidence)) {
        try {
          const png = readFileSync(join(runPath(r.id), row.evidence)).toString("base64")
          image = `<details><summary>View evidence</summary><img alt="Captured test state" src="data:image/png;base64,${png}"></details>`
        } catch {
          image = "<p>Image unavailable</p>"
        }
      }
      const clause = (p.agent ?? p.request.recording)?.checkpoints.find((c) => c.id === row.id)?.requirement
      const steps = row.steps ?? p.checks.find((c) => c.id === row.check)?.instructions ?? []
      return `<article><div><b class="${esc(row.status)}">${esc(row.status)}</b> · ${row.width} px · ${esc(row.check)} / ${esc(row.id)}</div>
      <h2>${esc(row.title)}</h2><dl><dt>Expected</dt><dd>${esc(row.expected)}</dd>
      <dt>Observed</dt><dd>${esc(row.actual)}</dd>${clause ? `<dt>Request</dt><dd>“${esc(clause)}”</dd>` : ""}${row.advice ? `<dt>Next step</dt><dd>${esc(row.advice)}</dd>` : ""}</dl>
      ${steps.length ? `<details><summary>Reproduce</summary><ol>${steps.map((s) => `<li>${esc(s)}</li>`).join("")}</ol></details>` : ""}${image}</article>`
    })
    .join("")
  return `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
  <meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data:; style-src 'unsafe-inline'">
  <title>${esc(p.goal)} · QA Workbench</title><style>
  body{max-width:820px;margin:40px auto;padding:0 20px 60px;font:16px/1.5 system-ui;color:#17233c;overflow-wrap:anywhere}
  small,b,dt{font-weight:650}b{text-transform:uppercase;letter-spacing:.07em;font-size:13px}.pass{color:#057057}.review{color:#8e5300}.fail{color:#b12a33}
  article{border-top:1px solid #d5dce2;margin:25px 0;padding-top:20px;break-inside:avoid}
  h1{line-height:1.13}h2{font-size:20px;margin:10px 0}dl{display:grid;grid-template-columns:100px 1fr;gap:8px}dd{margin:0}
  summary{cursor:pointer;color:#3444aa;margin:8px 0}img{max-width:100%;max-height:700px;border:1px solid #ddd}header{color:#47566e}
  </style><header>QA WORKBENCH &nbsp; / &nbsp; LOCAL REPORT</header><h1>${esc(p.goal)}</h1>
  <b class="${esc(r.verdict)}">${esc(r.verdict)}</b> · ${c.reached} of ${c.required} required observations reached
  <p>${esc(p.target)} · ${esc(p.locale)} · ${esc(p.timezone)} · Chrome ${esc(r.browser || "—")}<br>${esc(r.started)} · ${esc(r.id)}</p>
  ${stats}
  ${gaps.length ? `<h2>Coverage gaps</h2><ul>${gaps.map((g) => `<li>${esc(g)}</li>`).join("")}</ul>` : ""}
  ${rows}${Object.entries(r.notes)
    .map(([role, n]) => `<p>${esc(role)} (agent note) · ${esc(n)}</p>`)
    .join("")}
  <details><summary>Timeline</summary>${r.events.map((e) => `<p>${esc(new Date(e.at).toISOString())} · ${esc(e.text)}</p>`).join("")}</details>
  <small>Private report. Review for sensitive content before sharing.</small></html>`
}
