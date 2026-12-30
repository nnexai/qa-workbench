import { blockerLabels, blockers, hostActivity, simulated, skillLabels } from "../src/run-context.ts"
import {
  expectedCount,
  observationRef,
  plannedCriteria,
  widthsLabel,
  widthLabel,
  sourceLabels,
  scopeLabel,
} from "../src/scopes.ts"
import { useEffect, useLayoutEffect, useRef, useState } from "preact/hooks"
import { findingDraft } from "../src/draft.ts"
import { selectedNames, selectedTitle } from "../src/data-selection.ts"
import { ApiEvidence } from "./page-api.tsx"
import { ExportDialog } from "./export.tsx"
import { Comparison } from "./comparison.tsx"
import { RecentReports } from "./project-runs.tsx"
import { Evaluate, EvaluationNotice } from "./evaluation.tsx"
import type { Catalog, Listing, Outcome, Plan, Row, Run } from "../src/model.ts"
import { modes, selectRuns } from "../src/history-view.ts"
import {
  api,
  Badge,
  displayDate,
  findingLink,
  duration,
  Icon,
  Mark,
  message,
  Modal,
  Notice,
  statuses,
  targetLabel,
  reuseRequirement,
  type Open,
  type Refresh,
} from "./ui.tsx"

import { EnvironmentEditor, type Setup } from "./environment.tsx"
import { editableRequest, isAddress } from "../src/request.ts"
import { Organize, CollectionFilter, applies } from "./collections.tsx"
import { browserTimings, measures } from "../src/metrics.ts"
import {
  diagnostic,
  journeyOverview,
  overview,
  requirementTitle,
  separateBlockers,
  smokeRun,
} from "../src/overview.ts"
import { AgentWork, count, Promote, usageLabel } from "./agent-work.tsx"
import { VisualCompare } from "./visual.tsx"
import { EditRunJourney } from "./journey.tsx"
import { Screenshot, Storyboard, Viewer } from "./storyboard.tsx"
import {
  findingHeading,
  groupHeading,
  followUps,
  groups,
  primaryObservation,
  rank,
  storyboard,
  wordingLabels,
  type Group,
} from "../src/results.ts"

export function PlanInfo({ p, env }: { p: Plan; env?: Catalog["environments"][number] }) {
  const total = expectedCount(p)
  const data = selectedNames(p.fixture).map((id) => (env ? selectedTitle(env, id) : id))
  if (p.inputKeys?.length) data.push("One-run data")
  return (
    <section class="planinfo">
      <div class="summary-pairs">
        <div>
          <small>Environment</small>
          <strong>{targetLabel(p.target)}</strong>
          {p.destination && <small>{p.destination}</small>}
        </div>
        <div>
          <small>{p.widths.length ? "Viewport widths" : "Execution"}</small>
          <strong>{widthsLabel(p.widths)}</strong>
        </div>
        {!!p.widths.length && (
          <div>
            <small>Account</small>
            <strong>{p.account ? env?.accountNames?.[p.account] || p.account : "Guest"}</strong>
          </div>
        )}
        <div>
          <small>Test data</small>
          <strong>
            {data.join(", ") ||
              (p.availableData?.length ? p.availableData.length + " available if needed" : "None")}
          </strong>
          {!!data.length && !!p.availableData?.length && (
            <small>{p.availableData.length} available if needed</small>
          )}
        </div>
        {!!p.widths.length && (
          <div>
            <small>Language / time</small>
            <strong>
              {p.locale} · {p.timezone}
            </strong>
          </div>
        )}
        <div>
          <small>Permission</small>
          <strong>{{ inspect: "Inspect", interact: "Interact", commit: "Submit once" }[p.effect]}</strong>
        </div>
      </div>
      {p.skills?.length ? (
        <div class="criteria">
          <h3>Skills for this test</h3>
          {p.skills.map((u) => (
            <div key={u.name}>
              <b>{u.name.replaceAll("-", " ")}</b>
              {Object.keys(u.args).length > 0 && (
                <p>
                  {Object.entries(u.args)
                    .map(([k, v]) => k.replaceAll("-", " ") + " · " + v)
                    .join(" / ")}
                </p>
              )}
            </div>
          ))}
        </div>
      ) : null}
      <div class="row spread">
        <h3>{p.agent ? "Execution plan" : "Planned checks"}</h3>
        <span class="muted">{count(total, "required observation")}</span>
      </div>
      {p.agent && (
        <div class="strategy">
          <p>{p.agent.strategy}</p>
          {p.widths.length > 0 ? (
            <small>
              {p.maxSteps} steps per width ·{" "}
              {p.scripts ? "Isolated scripts and browser tools" : "Browser tools only"}
            </small>
          ) : (
            <small>Read each source once. No browser actions.</small>
          )}
        </div>
      )}
      <ol class="planchecks">
        {p.checks.map((c, i) => (
          <li key={c.id}>
            <span>{i + 1}</span>
            <div>
              <b>{c.title}</b>
              {c.instructions.map((s) => (
                <div key={s}>{s}</div>
              ))}
              {c.id === "assertions" && p.request.assertions?.map((a) => <div>{a.title}</div>)}
            </div>
          </li>
        ))}
      </ol>
      {(p.agent || p.checks.some((c) => c.scope === "run")) && (
        <div class="criteria">
          <h3>Acceptance criteria</h3>
          {plannedCriteria(p).map(({ checkpoint: c, check }) => (
            <div key={c.id}>
              <b>{c.title}</b>
              <p>{c.expected}</p>
              {c.live && (
                <small>
                  {c.live.against
                    ? "Compared with " +
                      (plannedCriteria(p).find(({ checkpoint }) => checkpoint.id === c.live?.against)
                        ?.checkpoint.title ?? "the starting value")
                    : "Measured again on each visit"}
                </small>
              )}
              {c.download && (
                <small>
                  Downloaded {c.download.format.toUpperCase()} ·{" "}
                  {c.download.against
                    ? "Compared with " +
                      (plannedCriteria(p).find(({ checkpoint }) => checkpoint.id === c.download?.against)
                        ?.checkpoint.title ?? "the page list")
                    : "Checked at each width"}
                </small>
              )}
              {c.condition === "reversed-responses" && (
                <small>Controlled timing · Deliver the earlier response last</small>
              )}
              {c.condition === "price-sum" && <small>Compare the total with the visible line amounts</small>}
              {check === "sources" && (
                <small>
                  Once per run ·{" "}
                  {
                    p.checks.find((item) => item.scope === "run")?.probes?.find((item) => item.id === c.id)
                      ?.read.source
                  }
                </small>
              )}
              {c.requirement && <small>From the request · “{c.requirement}”</small>}
            </div>
          ))}
        </div>
      )}
      {p.coverageGaps.map((g) => (
        <Notice key={g} kind="warn">
          {g}
        </Notice>
      ))}
      {p.warnings.map((w) => (
        <Notice key={w} kind={p.effect === "commit" || w.includes("changed") ? "warn" : "info"}>
          {w}
        </Notice>
      ))}
      {p.previewUsage?.calls ? <p class="minor">Planning · {usageLabel(p.previewUsage)}</p> : null}
      <p class="minor">
        Planned by {{ rules: "local matching", explicit: "explicit checks", pi: "Agent" }[p.source]} ·{" "}
        {!p.widths.length ? "Source checks" : p.screenshots ? "Screenshots allowed" : "Screenshots off"}
        {Object.keys(p.models).length ? " · " + Object.keys(p.models).join(", ") : " · No models"}
      </p>
    </section>
  )
}
function briefObservation(row: Row, multiWidth: boolean) {
  if (row.source !== "browser" || (!row.wording && row.status !== "fail") || row.actual.length > 160) return
  const width = multiWidth ? " at " + row.width + " px" : ""
  return "Observed" + width + " · " + row.actual
}

function failureSummary(group: Group) {
  const row = primaryObservation(group)
  return briefObservation(row, group.rows.length > 1) ?? findingHeading(row)
}

function Evidence({
  g,
  run,
  first,
  width,
  selectWidth,
  jump,
  openImage,
  amend,
}: {
  amend: Open
  g: Group
  run: Run
  first: boolean
  width?: number
  selectWidth: (width: number) => void
  jump?: Row
  openImage: (r: Row) => void
}) {
  const [expanded, setExpanded] = useState(first)
  const primary = primaryObservation(g)
  const brief = briefObservation(primary, g.rows.length > 1)
  const heading = useRef<HTMLButtonElement>(null)
  useEffect(() => {
    if (!jump) return
    setExpanded(true)
    const frame = requestAnimationFrame(() => {
      heading.current?.focus({ preventScroll: true })
      heading.current?.scrollIntoView({ block: "start" })
    })
    return () => cancelAnimationFrame(frame)
  }, [jump])
  const row = g.rows.find((r) => r.width === width) ?? primary
  const against = row.live?.against ?? row.downloadProof?.against ?? row.priceProof?.comparison?.against
  const baseline =
    against &&
    run.rows.find((base) => base.check === row.check && base.width === row.width && base.id === against)
  const draft = findingDraft(run, row)
  const source =
    !row.quality &&
    plannedCriteria(run.plan).find(({ check, checkpoint }) => check === row.check && checkpoint.id === row.id)
      ?.checkpoint.requirement
  const hasImage = (r: Row) => !!(r.evidence && (!run.imageHashes || run.imageHashes[r.evidence]))
  const how = row.steps ?? run.plan.checks.find((c) => c.id === row.check)?.instructions ?? []
  return (
    <article class={`finding ${expanded ? "expanded" : ""}`}>
      <button
        ref={heading}
        class="finding-title"
        aria-expanded={expanded}
        onClick={() => setExpanded(!expanded)}
      >
        <Mark value={g.status} />
        <span class="finding-name">
          {primary.quality && <span class="quality-label">Quality · </span>}
          {groupHeading(g, expanded && primary.id === "health" ? row : primary)}
          {!expanded && brief && <small class="wording-summary">{brief}</small>}
          {!expanded && primary.wordingReview && (
            <small class="wording-summary">
              AI review · {wordingLabels[primary.wordingReview.conclusion]}
              {g.rows.length > 1 ? " at " + primary.width + " px" : ""}
            </small>
          )}
        </span>
        <span class="finding-tail">
          {g.rows.some(hasImage) && <Icon name="image" size={16} />}
          {g.rows.length > 1
            ? g.rows.length + " widths"
            : row.proof
              ? sourceLabels[row.proof.kind]
              : widthLabel(row.width)}
          <Icon name={expanded ? "down" : "right"} size={16} />
        </span>
      </button>
      {expanded && (
        <div class="finding-detail">
          {g.rows.length > 1 && (
            <div class="row wrap viewports">
              {g.rows.map((r) => (
                <button
                  key={r.width}
                  class={"tiny " + (r.width === row.width ? "selected" : "")}
                  aria-pressed={r.width === row.width}
                  onClick={() => r.width !== undefined && selectWidth(r.width)}
                >
                  <Icon name={r.width !== undefined && r.width < 600 ? "phone" : "screen"} size={14} />
                  {r.width} px <span class={`dot ${r.status}`} />
                </button>
              ))}
            </div>
          )}
          <div class={"facts " + (hasImage(row) ? "with-image" : "")}>
            <div>
              <div class="metric">
                <label>{source === row.expected ? "Expected · From the request" : "Expected"}</label>
                <p>{row.expected}</p>
              </div>
              <div class="metric">
                <label>
                  Observed{" "}
                  {!row.wordingReview && <span class={`ink ${row.status}`}>· {statuses[row.status]}</span>}
                </label>
                <p>{row.actual}</p>
              </div>
              {baseline && (
                <div class="metric">
                  <label>
                    {baseline.live?.op === "read-list"
                      ? "Original list"
                      : row.priceProof
                        ? "Original price"
                        : "Starting value"}
                  </label>
                  <a class="link baseline-link" href={findingLink(run.id, observationRef(baseline))}>
                    {baseline.title} · {scopeLabel(baseline)} <Icon name="right" size={14} />
                  </a>
                </div>
              )}
              {row.downloadProof && (
                <div class="metric">
                  <label>Browser download</label>
                  <p>
                    {row.downloadProof.format.toUpperCase()}
                    {row.downloadProof.bytes !== undefined
                      ? " · " + row.downloadProof.bytes.toLocaleString() + " bytes"
                      : ""}{" "}
                    · File not retained
                  </p>
                </div>
              )}
              {row.apiProof && <ApiEvidence proof={row.apiProof} counts={row.listProof} />}
              {row.order && (
                <div class="metric">
                  <label>Controlled timing</label>
                  <p>
                    {row.order.outcome === "reordered"
                      ? "Reversed delivery verified"
                      : "Reversed delivery unverified"}
                    {row.order.heldMs !== undefined
                      ? " · First response held for " + row.order.heldMs + " ms"
                      : ""}
                  </p>
                </div>
              )}
              {row.proof && (
                <div class="metric">
                  <label>Evidence source</label>
                  <p>
                    {scopeLabel(row)}
                    {row.proof.readAt ? " · " + displayDate(row.proof.readAt) : ""}
                    {row.proof.status ? " · HTTP " + row.proof.status : ""}
                    {row.proof.ms !== undefined && " · " + row.proof.ms + " ms"}
                    {row.proof.bytes !== undefined && " · " + row.proof.bytes + " bytes"}
                  </p>
                </div>
              )}
              {source && source !== row.expected && (
                <div class="metric">
                  <label>From the request</label>
                  <p>“{source}”</p>
                </div>
              )}
              {row.wordingReview ? (
                <div class="metric">
                  <label>AI review · {wordingLabels[row.wordingReview.conclusion]}</label>
                  <p>{row.wordingReview.explanation}</p>
                </div>
              ) : (
                row.advice && (
                  <div class="metric">
                    <label>Next step</label>
                    <p>{row.advice}</p>
                  </div>
                )
              )}
              {draft && (
                <button
                  class="link add-criterion"
                  onClick={() =>
                    amend({
                      input: { ...draft, usePi: true },
                      addedCriterion: true,
                      describe: true,
                      inputKeys: run.plan.inputKeys,
                    })
                  }
                >
                  <Icon name="plus" size={14} /> Add to requirement
                </button>
              )}
              {!!how.length && (
                <details class="how">
                  <summary>Reproduction steps</summary>
                  <ol>
                    {how.map((t, i) => (
                      <li key={i}>{t}</li>
                    ))}
                  </ol>
                </details>
              )}
            </div>
            {hasImage(row) && (
              <button
                class="preview"
                onClick={() => openImage(row)}
                aria-label={"View screenshot for " + row.title + " at " + row.width + " px"}
              >
                <div class="preview-canvas">
                  <Screenshot runId={run.id} row={row} alt={row.title + " at " + row.width + " px"} />
                </div>
                <span>
                  <Icon name="expand" size={14} /> View screenshot
                </span>
              </button>
            )}
          </div>
        </div>
      )}
    </article>
  )
}
function TimingTable({ run }: { run: Run }) {
  const values = browserTimings(run)
  if (!values.length) return null
  return (
    <section class="timing-table" aria-label="Browser timings">
      <strong>Browser timings</strong>
      <table>
        <thead>
          <tr>
            <th>Width</th>
            <th>Largest paint</th>
            <th>Layout shift</th>
            <th>Slowest response</th>
          </tr>
        </thead>
        <tbody>
          {values.map((t, i) => (
            <tr key={i}>
              <td>{t.width} px</td>
              <td>{t.lcpMs === undefined ? "—" : t.lcpMs + " ms"}</td>
              <td>{t.cls === undefined ? "—" : t.cls.toFixed(3)}</td>
              <td>{t.interactionMs === undefined ? "—" : t.interactionMs + " ms"}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <p>
        Highest readings during this test. A dash means there was no reading. Real users may see different
        timings.
      </p>
    </section>
  )
}

function Summary({ run, jump }: { run: Run; jump: (row: Row) => void }) {
  const journey = journeyOverview(run)
  const { lead, rest, fallback, gaps, count: missing, byWidth } = overview(run)
  const separate = separateBlockers(run)
  const reasons = separate.length ? [] : blockers(run)
  if (
    !run.skills?.length &&
    !journey &&
    !separate.length &&
    !reasons.length &&
    !lead &&
    !fallback &&
    !gaps.length &&
    !missing &&
    !browserTimings(run).length
  )
    return null
  return (
    <section class="run-summary" aria-label="Run summary">
      {simulated(run) && (
        <p class="plan-limit">
          <strong>Simulated setup</strong> · This result covers the web view with simulated inputs.
        </p>
      )}
      {(lead || fallback || reasons.length > 0) && (
        <>
          <h3>
            {reasons.length
              ? reasons.map((k) => blockerLabels[k]).join(" · ")
              : lead
                ? "Reporter summary"
                : "What happened"}
          </h3>
          {(lead || fallback) && <p class="lead">{lead || fallback}</p>}
          {rest && (
            <details class="report-more">
              <summary>More from the reporter</summary>
              <p>{rest}</p>
            </details>
          )}
        </>
      )}
      {separate.map(({ label, detail }) => (
        <p key={label} class="plan-limit">
          <strong>Also blocked · {label}</strong>
          {detail && (
            <>
              <br />
              {detail}
            </>
          )}
        </p>
      ))}
      {run.skills?.length ? (
        <details class="report-more">
          <summary>Skills used · {run.skills.map((s) => s.name.replaceAll("-", " ")).join(", ")}</summary>
          {run.skills.map((s) => (
            <div key={s.name}>
              <p>
                <strong>
                  {run.skills!.length > 1 ? s.name.replaceAll("-", " ") + " · " : ""}
                  {skillLabels[s.kind]}
                </strong>
                {s.status === "blocked" && " · blocked"}
                {s.ms > 0 && " · " + (s.ms < 100 ? "<0.1" : (s.ms / 1000).toFixed(1)) + " s"}
                <br />
                {s.summary}
              </p>
              {hostActivity(s.hostVisits).map(({ title, calls }) => (
                <div class="host-activity" key={title}>
                  <strong>Page activity · {title}</strong>
                  {calls.length === 1 ? (
                    <div>{calls[0]}</div>
                  ) : (
                    <ul>
                      {calls.map((call) => (
                        <li>{call}</li>
                      ))}
                    </ul>
                  )}
                </div>
              ))}
            </div>
          ))}
        </details>
      ) : null}
      {journey && (
        <div class="quality-line">
          {journey.findings.length ? (
            <details class="also-found">
              <summary>{journey.headline}</summary>
              {journey.findings.map((g) => {
                const first = primaryObservation(g)
                return (
                  <button key={g.name} class="result-jump" onClick={() => jump(first)}>
                    <Mark value={first.status} decorative />
                    <span>{groupHeading(g, first)}</span>
                    <span class="minor">
                      {g.rows.length === 1 ? scopeLabel(first) : g.rows.length + " widths"}
                    </span>
                    <Icon name="right" size={15} />
                  </button>
                )
              })}
            </details>
          ) : (
            <span class="no-signals">{journey.headline}</span>
          )}
          <details class="test-scope">
            <summary>What was checked?</summary>
            {journey.requested.map((item, i) => (
              <button
                key={i}
                class="result-jump"
                disabled={!item.row}
                onClick={() => item.row && jump(item.row)}
              >
                <Mark value={item.status} />
                <span>{item.title}</span>
                {item.row && <Icon name="right" size={15} />}
              </button>
            ))}
            <p>{journey.detail}</p>
            <TimingTable run={run} />
          </details>
        </div>
      )}

      {!journey && smokeRun(run) ? (
        <div class="quality-line">
          <details class="test-scope">
            <summary>What was checked?</summary>
            <p>
              This guest test opens the initial page and samples it without activating controls. Test a
              requirement to follow a user journey.
            </p>
            {groups(run)
              .filter((g) => g.rows[0]?.check === "smoke" && !diagnostic(g.rows[0]))
              .map((g) => {
                const row = primaryObservation(g)
                return (
                  <button key={g.name} class="result-jump" onClick={() => jump(row)}>
                    <Mark value={row.status} />
                    <span>{groupHeading(g, row)}</span>
                    <Icon name="right" size={15} />
                  </button>
                )
              })}
            <TimingTable run={run} />
          </details>
        </div>
      ) : (
        !journey && <TimingTable run={run} />
      )}
      {gaps.map((gap) => (
        <p key={gap} class="plan-limit">
          {gap}
        </p>
      ))}
      {missing > 0 && (
        <details class="unverified">
          <summary>{count(missing, "unverified observation")}</summary>
          {Array.from(byWidth, ([width, labels]) => (
            <div key={width}>
              {width > 0 && <b>{width} px</b>}
              <ul>
                {labels.map((label, index) => (
                  <li key={index}>{label}</li>
                ))}
              </ul>
            </div>
          ))}
        </details>
      )}
    </section>
  )
}

function Results({ r, initial, amend }: { r: Run; initial?: Row; amend: Open }) {
  const [filter, setFilter] = useState<"all" | Outcome>("all")
  const [image, setImage] = useState<Row>()
  const [chosen, selectWidth] = useState<number | undefined>(initial?.width)
  const [jump, setJump] = useState<Row | undefined>(initial)
  const all = groups(r).filter(
    (g) => !g.rows.every((row) => row.source === "completion" && row.status === "pass"),
  )
  const widths = r.plan.widths.filter((w) => r.rows.some((row) => row.width === w))
  const ready = r.rows.filter((row) => row.evidence && (!r.imageHashes || r.imageHashes[row.evidence]))
  const firstIssue =
    all[0] && (all[0].status === "fail" || all[0].status === "review")
      ? primaryObservation(all[0])
      : all[0]?.rows.find((row) => row.status === all[0]?.status && ready.includes(row))
  const width = chosen ?? firstIssue?.width ?? ready[0]?.width ?? widths[0] ?? r.plan.widths[0]
  const screens = width === undefined ? [] : storyboard(r, width)
  const openImage = (row: Row) => {
    selectWidth(row.width)
    setImage(row)
  }
  const reveal = (row: Row) => {
    setImage(undefined)
    setFilter("all")
    selectWidth(row.width)
    setJump({ ...row })
  }
  const filtered = all.filter((g) => filter === "all" || g.status === filter)
  const diagnosticsOnly = all.length > 0 && r.rows.every(diagnostic)
  return (
    <div class="results">
      <Summary run={r} jump={reveal} />
      {ready.length > 0 && width !== undefined && (
        <Storyboard
          runId={r.id}
          screens={screens}
          widths={widths}
          width={width}
          selectWidth={selectWidth}
          openImage={openImage}
        />
      )}
      {diagnosticsOnly ? (
        <h3>Run details</h3>
      ) : (
        <div class="row wrap filters">
          {(["all", ...rank] as const).map((f) => {
            const n = f === "all" ? all.length : all.filter((g) => g.status === f).length
            return n > 0 ? (
              <button
                key={f}
                onClick={() => {
                  setJump(undefined)
                  setFilter(f)
                }}
                class={"tiny " + (filter === f ? "selected" : "")}
                aria-pressed={f === filter}
              >
                {f !== "all" && <span class={"dot " + f} />}
                {f === "all" ? "All results" : statuses[f]} <span class="number">{n}</span>
              </button>
            ) : null
          })}
        </div>
      )}
      {filtered.length > 0 ? (
        <div class="findings">
          {filtered.map((g, i) => (
            <Evidence
              key={(r.ended ? "done" : "live") + filter + "/" + g.name}
              first={i === 0 && !g.rows.every(diagnostic)}
              g={g}
              run={r}
              openImage={openImage}
              amend={amend}
              width={width}
              selectWidth={selectWidth}
              jump={
                jump && g.rows.some((row) => row.id === jump.id && row.check === jump.check)
                  ? jump
                  : undefined
              }
            />
          ))}
        </div>
      ) : (
        <p class="placeholder">
          {r.ended
            ? "No observations were recorded. Check the timeline."
            : "Waiting for the first checkpoint…"}
        </p>
      )}
      {!r.activity?.length &&
        Object.entries(r.notes)
          .filter(([role]) => role !== "reporter")
          .map(([role, text]) => (
            <Notice key={role}>
              <b>{role[0]!.toUpperCase() + role.slice(1)} · note</b>
              <p>{text}</p>
            </Notice>
          ))}
      {image && (
        <Viewer
          runId={r.id}
          screens={screens}
          image={image}
          openImage={openImage}
          close={() => setImage(undefined)}
          jump={reveal}
        />
      )}
    </div>
  )
}
function Menu({
  run,
  open,
  remove,
  visual,
  setup,
}: {
  run: Run
  setup?: () => void
  open: Open
  remove: () => void
  visual?: () => void
}) {
  const ref = useRef<HTMLDetailsElement>(null)
  const [sheet, show] = useState(false)
  useEffect(() => {
    const close = (e: Event) => {
      if (ref.current && !ref.current.contains(e.target as Node)) ref.current.open = false
    }
    const esc = (e: KeyboardEvent) => {
      if (e.key === "Escape" && ref.current?.open) {
        ref.current.open = false
        ref.current.querySelector("summary")?.focus()
      }
    }
    document.addEventListener("click", close)
    document.addEventListener("keydown", esc)
    return () => {
      document.removeEventListener("click", close)
      document.removeEventListener("keydown", esc)
    }
  }, [])
  const path = "/api/runs/" + run.id + "/"
  const request = editableRequest(run.plan)
  const actions = (
    <div
      class="pop"
      onClick={() => {
        if (ref.current) ref.current.open = false
        show(false)
      }}
    >
      <button onClick={() => open({ input: run.plan.target })}>
        <Icon name="play" /> Test a requirement here
      </button>
      <button onClick={() => open(reuseRequirement(run.plan, { run: run.id }))}>
        <Icon name="copy" /> Reuse requirement
      </button>
      {setup && (
        <button onClick={setup}>
          <Icon name="globe" />
          {isAddress(run.plan.target) ? "Save as environment" : "Environment permissions"}
        </button>
      )}
      <button
        onClick={() =>
          open({
            input: request,
            inputKeys: run.plan.inputKeys,
            describe:
              !request.recording && !request.agentPlan && !request.assertions?.length && !request.checks?.length,
          })
        }
      >
        <Icon name="edit" />
        Edit request
      </button>
      {run.ended && !run.plan.inputKeys?.length && (
        <button onClick={() => open({ previous: run.id, name: "" })}>
          <Icon name="save" />
          Save as test
        </button>
      )}
      {visual && (
        <button onClick={visual}>
          <Icon name="image" />
          Compare screenshots
        </button>
      )}
      <a href={path + "report.html"} download>
        <Icon name="export" />
        HTML report
      </a>
      <a href={path + "result.json"} download>
        <Icon name="file" />
        Result JSON
      </a>
      {run.ended && (
        <button class="danger" onClick={remove}>
          <Icon name="trash" />
          Delete run
        </button>
      )}
    </div>
  )
  return (
    <>
      <details class="menu" ref={ref}>
        <summary
          class="btn icon"
          aria-label="Run options"
          onClick={(e) => {
            if (!matchMedia("(max-width: 720px)").matches) return
            e.preventDefault()
            show(true)
          }}
        >
          <Icon name="more" size={20} />
        </summary>
        {!sheet && actions}
      </details>
      {sheet && (
        <Modal title="Run actions" onClose={() => show(false)}>
          {actions}
        </Modal>
      )}
    </>
  )
}
export function Requirement({
  goal,
  label,
  heading: Heading = "h1",
}: {
  goal: string
  label?: string
  heading?: "h1" | "h2"
}) {
  const title = label || requirementTitle(goal)
  if (goal === title) return <Heading>{title}</Heading>
  return (
    <>
      <Heading>{title}</Heading>
      <details class="long-goal">
        <summary>Full requirement</summary>
        <p>{goal}</p>
      </details>
    </>
  )
}
function Detail({
  r,
  data,
  refresh,
  open,
  select,
}: {
  r: Run
  data: Catalog
  refresh: Refresh
  open: Open
  select: (id?: string) => void
}) {
  const mark = data.runs.find((a) => a.id === r.id)?.mark
  const correction = mark?.correction
  const replacement = correction?.correctedBy && data.runs.find((a) => a.id === correction.correctedBy)
  const [tab, setTab] = useState(
    r.ended && location.hash === "#runs/" + r.id + "/evaluate" ? "Evaluate" : "Checks",
  )
  const [initial, clearInitial] = useState(() =>
    r.rows.find((row) => location.hash === findingLink(r.id, observationRef(row))),
  )
  useEffect(() => clearInitial(undefined), [])
  const sections = useRef<HTMLDivElement>(null)
  function showWork(usage = false) {
    setTab("Agent work")
    requestAnimationFrame(() => {
      const strip = sections.current
      if (!strip) return
      const details = strip.parentElement?.querySelector<HTMLDetailsElement>(".usage-details")
      if (usage && details) details.open = true
      const target =
        usage && details ? details.querySelector("summary") : strip.querySelector("button.current")
      if (target instanceof HTMLElement) target.focus({ preventScroll: true })
      if (strip.getBoundingClientRect().bottom + (usage ? 360 : 220) > innerHeight)
        strip.scrollIntoView({ block: "start" })
    })
  }
  const [error, setError] = useState("")
  const [origin, setOrigin] = useState("")
  const [remove, setRemove] = useState(false)
  const [setup, editSetup] = useState<Setup>()
  const [ready, setReady] = useState("")
  const env = data.environments.find((e) => e.name === r.plan.target && !e.builtin)
  const configure = r.ended
    ? isAddress(r.plan.target)
      ? () => editSetup({ kind: "create", from: r.plan })
      : env
        ? () => editSetup({ kind: "access", env })
        : undefined
    : undefined
  const collections = data.collections.filter((g) => g.runs.includes(r.id)).map((g) => g.id)
  const [exporting, setExporting] = useState(false)
  const [comparing, setComparing] = useState(false)
  const visual = r.ended && r.rows.some((row) => row.evidence) ? () => setComparing(true) : undefined
  const active = r.verdict === "running"
  const request = editableRequest(r.plan)
  const stats = measures(r)
  const journey = journeyOverview(r)
  const slices = groups(r)
  const extra = followUps(r)
  const problem = slices.filter((g) => g.status === "fail").length
  const onlyFailure = problem === 1 ? slices.find((g) => g.status === "fail") : undefined
  const toReview = slices.filter((g) => g.status === "review").length
  useEffect(() => {
    if (!active) {
      setOrigin("")
      return
    }
    const get = () =>
      api("runs/" + r.id + "/pending")
        .then((d) => setOrigin(d.origin || ""))
        .catch(() => {})
    get()
    const t = setInterval(get, 1500)
    return () => clearInterval(t)
  }, [active, r.id])
  const act = async (type: string) => {
    try {
      await api(type, type === "allow-origin" ? { origin, id: r.id } : { id: r.id })
      if (type === "remove") {
        select()
        setRemove(false)
      }
      if (type === "allow-origin") setOrigin("")
      await refresh()
    } catch (e) {
      setError(message(e))
    }
  }
  return (
    <section class="detail">
      <div class="report-header">
        <div class="row spread">
          <div class="row wrap statusline">
            {correction && <strong>Original result</strong>}
            <Badge value={r.verdict} />
            <span class="muted">{displayDate(r.started)}</span>
          </div>
          <div class="row actions">
            {active ? (
              <button class="btn danger" onClick={() => act("cancel")}>
                <Icon name="stop" />
                Cancel
              </button>
            ) : (
              <button
                class="btn"
                onClick={() =>
                  open(
                    r.plan.inputKeys?.length
                      ? { input: request, inputKeys: r.plan.inputKeys }
                      : { previous: r.id },
                  )
                }
              >
                <Icon name="refresh" size={15} />
                {correction ? "Run original test" : r.plan.inputKeys?.length ? "New run" : "Run again"}
              </button>
            )}
            {r.ended && (
              <button
                class="btn agent-export"
                aria-label="Export for agents"
                title="Export for agents"
                onClick={() => setExporting(true)}
              >
                <Icon name="export" size={16} />
                <span>Export</span>
              </button>
            )}
            <Menu run={r} setup={configure} open={open} visual={visual} remove={() => setRemove(true)} />
          </div>
        </div>
        <Requirement goal={r.plan.goal} label={mark?.title} />
        {correction && (
          <Notice kind="warn">
            <strong>Test expectation withdrawn.</strong> Check the corrected expectation before filing an
            issue.{" "}
            {replacement ? (
              <a class="correction-link" href={"#runs/" + replacement.id}>
                {replacement.mark?.correction ? "Review the next correction" : "Open corrected run"}
              </a>
            ) : correction.correctedBy ? (
              "The linked run is unavailable."
            ) : (
              ""
            )}
          </Notice>
        )}
        {!!r.dataUsed?.length && (
          <p class="data-used">
            Data referenced · {r.dataUsed.map((name) => (env ? selectedTitle(env, name) : name)).join(", ")}
          </p>
        )}
        <Organize data={data} item={{ run: r.id }} refresh={refresh} />
        {mark?.note && (
          <div class="run-note">
            <strong>Local note</strong>
            <p>{mark.note}</p>
          </div>
        )}
        <div class="row metadata wrap">
          <span>
            <Icon name="globe" size={15} />
            {targetLabel(r.plan.target)}
          </span>
          <span>
            <Icon name={r.plan.widths.length ? "screen" : "file"} size={15} />
            {widthsLabel(r.plan.widths)}
          </span>
          {r.browser && <span>Chrome {r.browser.split(".")[0]}</span>}
          <span>
            <Icon name="time" size={14} />
            {duration(stats.durationMs)}
          </span>
          <span>
            {modes[stats.mode]}
            {stats.mode === "recording" && !stats.usage.calls ? " · 0 model calls" : ""}
          </span>
          {(stats.usage.calls > 0 || stats.interruption?.usageMayBeIncomplete) && (
            <button class="usage-link" title="View model usage" onClick={() => showWork(true)}>
              {stats.interruption?.usageMayBeIncomplete
                ? stats.usage.calls
                  ? usageLabel(stats.usage) + " · Partial"
                  : "Model usage unavailable"
                : usageLabel(stats.usage)}
            </button>
          )}
        </div>
        <div class="scoreline">
          <div class="row spread">
            <span class="score-title">
              {journey?.behavior === "pass"
                ? "Behavior passed"
                : problem > 0
                  ? `${problem} failed check${problem === 1 ? "" : "s"}`
                  : r.verdict === "pass"
                    ? "All checks passed"
                    : r.verdict === "review" && toReview
                      ? count(toReview, "check") + (toReview === 1 ? " needs" : " need") + " review"
                      : statuses[r.verdict]}
            </span>
            <span>
              {journey?.planned
                ? `${journey.passed} / ${journey.planned} planned checks passed`
                : `${r.coverage.reached} / ${r.coverage.required} observations`}
            </span>
          </div>
          <div class="bar" aria-hidden="true">
            {rank.map((status) => {
              const n = r.rows.filter(
                (row) =>
                  row.status !== "inconclusive" &&
                  row.status === status &&
                  (r.plan.checks.some((c) => c.id === row.check && c.required.includes(row.id)) ||
                    (row.check === "agent" &&
                      extra.some((e) => e.width === row.width && e.checkpoint.id === row.id))),
              ).length
              return n ? <i key={status} style={{ flex: n }} class={status} /> : null
            })}
            {r.coverage.missing.length > 0 && (
              <i style={{ flex: r.coverage.missing.length }} class="missing" />
            )}
          </div>
        </div>
        {r.plan.agent && r.ended && onlyFailure && (
          <div class="result-line">
            <b>{failureSummary(onlyFailure)}</b>
            {onlyFailure.rows.map((o) => (
              <span key={o.width}>
                <span class={"dot " + o.status} />
                {statuses[o.status]}
                {o.width !== undefined ? " at " + widthLabel(o.width) : " · " + scopeLabel(o)}
              </span>
            ))}
          </div>
        )}
        {r.plan.agent && (
          <div class="row wrap spread agent-links">
            <button class="link" onClick={() => showWork()}>
              <Icon name="list" size={15} />
              {count(r.activity?.length || 0, "agent event")} · {count(r.scratch?.length || 0, "file")}
            </button>
            <Promote key={r.id} run={r} refresh={refresh} />
          </div>
        )}
        {r.ended && <EditRunJourney run={r} data={data} />}
        {r.baseline && <Comparison r={r} select={select} visual={visual} />}
        {r.previous && !r.baseline && (
          <div class="comparison">
            This run has no comparable baseline. Review the original setup and results.{" "}
            <button class="link previous" onClick={() => select(r.previous)}>
              View original run <Icon name="arrow" size={14} />
            </button>
          </div>
        )}
        {active && (
          <div role="status" class="live">
            <Mark value="running" />
            {(r.activity?.at(-1)?.at ?? 0) > (r.events.at(-1)?.at ?? 0)
              ? r.activity?.at(-1)?.description
              : r.events.at(-1)?.text}
          </div>
        )}
        {origin && (
          <Notice kind="warn">
            Approve this HTTPS origin for this run only if you recognize it. <strong>{origin}</strong>
            <button class="btn small" onClick={() => act("allow-origin")}>
              Allow this origin once
            </button>
          </Notice>
        )}
        {ready ? (
          <Notice>
            Saved settings for <strong>{ready}</strong>. This report is unchanged.
            <button
              class="btn small"
              onClick={() =>
                open({
                  input: smokeRun(r) ? ready : { ...request, target: ready, readPaths: undefined },
                  collections,
                  inputKeys: r.plan.inputKeys,
                  describe: !request.agentPlan && !request.assertions?.length && !request.recording,
                })
              }
            >
              Test with these settings
            </button>
          </Notice>
        ) : (
          r.ended &&
          stats.blocked.length > 0 &&
          configure && (
            <Notice kind="warn">
              The browser blocked {count(stats.blocked.length, "request path")}. Check whether this affected
              the test.
              <button class="btn small" onClick={configure}>
                {env ? "Review permissions" : "Set up environment"}
              </button>
            </Notice>
          )
        )}
        {setup && (
          <EnvironmentEditor
            setup={setup}
            blocked={stats.blocked}
            saved={setReady}
            refresh={refresh}
            close={() => editSetup(undefined)}
          />
        )}
        {error && <Notice kind="error">{error}</Notice>}
      </div>
      <div ref={sections} class="tabs" role="group" aria-label="Report sections">
        {[
          "Checks",
          ...(r.activity?.length ||
          r.plan.agent ||
          stats.usage.calls ||
          stats.interruption?.usageMayBeIncomplete
            ? ["Agent work"]
            : []),
          "Timeline",
          "Plan",
          ...(r.ended ? ["Evaluate"] : []),
        ].map((t) => (
          <button
            key={t}
            class={tab === t ? "current" : ""}
            aria-pressed={tab === t}
            onClick={() => setTab(t)}
          >
            {t}
          </button>
        ))}
      </div>
      {tab === "Checks" && r.ended && <EvaluationNotice id={r.id} open={() => setTab("Evaluate")} />}
      {tab === "Checks" ? (
        <Results
          r={r}
          initial={initial}
          amend={(options) =>
            open({
              ...options,
              collections: data.collections.filter((g) => g.runs.includes(r.id)).map((g) => g.id),
            })
          }
        />
      ) : tab === "Agent work" ? (
        <AgentWork run={r} />
      ) : tab === "Evaluate" ? (
        <Evaluate run={r} pi={data.pi} open={(opts) => open({ ...opts, collections })} />
      ) : tab === "Plan" ? (
        <div class="tab-body">
          <PlanInfo p={r.plan} env={data.environments.find((e) => e.name === r.plan.target)} />
        </div>
      ) : (
        <ol class="timeline">
          {r.events.map((e, i) => (
            <li key={i} class={e.kind}>
              <time>+{((e.at - Date.parse(r.started)) / 1000).toFixed(1)}s</time>
              <div>{e.text}</div>
            </li>
          ))}
        </ol>
      )}
      {comparing && <VisualCompare run={r} runs={data.runs} close={() => setComparing(false)} />}
      {exporting && <ExportDialog run={r} close={() => setExporting(false)} />}
      {remove && (
        <Modal title="Delete this run?" onClose={() => setRemove(false)}>
          <div class="modal-body">
            <p>The local report and all its evidence will be removed. Saved tests are kept.</p>
            <div class="footer">
              <button class="btn" onClick={() => setRemove(false)}>
                Keep run
              </button>
              <button class="btn danger" onClick={() => act("remove")}>
                Delete permanently
              </button>
            </div>
          </div>
        </Modal>
      )}
    </section>
  )
}
const pinLimit = 2
const runStep = 40
function RunList({
  runs,
  collections,
  id,
  fresh,
  select,
}: {
  runs: Listing[]
  collections: Catalog["collections"]
  id?: string
  fresh: Set<string>
  select: (id: string) => void
}) {
  const [filter, setFilter] = useState("")
  const [query, setQuery] = useState("")
  const [scope, setScope] = useState("all")
  const list = selectRuns(
    runs.filter((r) => applies(collections, filter, { run: r.id })),
    { query, status: scope },
  )
  const [allPins, setAllPins] = useState(false)
  const [limit, setLimit] = useState(runStep)
  const items = useRef<HTMLDivElement>(null)
  useEffect(() => setLimit(runStep), [query, scope, filter])
  // Show which run is open. Move only this list, never the page.
  useLayoutEffect(() => {
    const box = items.current
    const open = box?.querySelector(".active")?.getBoundingClientRect()
    if (!box || !open) return
    const { top, bottom } = box.getBoundingClientRect()
    if (open.top < top || open.bottom > bottom) box.scrollTop += open.top - top - 8
  }, [id, query, scope, filter])
  // Old pins must not hide the latest runs. A search still shows every match.
  const pinned = list.filter((r) => r.mark?.pinned)
  const latest = list.filter((r) => !r.mark?.pinned)
  const every = allPins || !!query.trim()
  const pins = every ? pinned : pinned.filter((r, i) => i < pinLimit || r.id === id)
  const shown = latest.slice(0, Math.max(limit, latest.findIndex((r) => r.id === id) + 1))
  const item = (r: Listing) => (
    <button
      key={r.id}
      onClick={() => select(r.id)}
      class={"item" + (id === r.id ? " active" : "") + (r.mark?.pinned ? " pinned" : "") + (r.mark?.correction ? " withdrawn" : "")}
      aria-current={id === r.id}
    >
      <div class="row spread">
        <span class="row">
          <Mark value={r.verdict} />
          {r.mark?.pinned && (
            <span class="pin-mark" title="Pinned">
              <Icon name="pin" size={14} />
            </span>
          )}
          <span class="target-name">{targetLabel(r.target)}</span>
          {fresh.has(r.id) && <span class="report-new">New</span>}
        </span>
        <time>{displayDate(r.started)}</time>
      </div>
      <div class="goal">{r.mark?.title || requirementTitle(r.goal)}</div>
      <div class="item-info">
        <span title={`${r.coverage.reached} of ${r.coverage.required} required observations reached`}>
          {r.mark?.correction
            ? "Expectation withdrawn"
            : r.verdict === "fail" && r.counts?.fail
              ? count(r.counts.fail, "failure")
              : r.verdict === "review"
                ? "Needs review"
                : statuses[r.verdict]}
          {r.verdict === "running" && ` · ${r.coverage.reached}/${r.coverage.required}`}
        </span>
        <span>
          {r.mode ? modes[r.mode] : r.previous ? "Recheck" : ""}
          {r.durationMs !== undefined && (r.mode || r.previous ? " · " : "") + duration(r.durationMs)}
        </span>
      </div>
    </button>
  )
  return (
    <aside>
      <div class="row spread">
        <h2>Browser history</h2>
        <span class="count">{list.length}</span>
      </div>
      <label class="search">
        <Icon name="find" size={16} />
        <input
          aria-label="Search runs in browser history"
          placeholder="Search browser runs"
          value={query}
          onInput={(e) => setQuery(e.currentTarget.value)}
        />
      </label>
      <CollectionFilter all={collections} value={filter} change={setFilter} />
      <div class="history-filters row wrap">
        {[
          ["all", "All"],
          ["attention", "Needs attention"],
          ["pass", "Passed"],
        ].map(([value, label]) => (
          <button
            key={value}
            class={scope === value ? "selected" : ""}
            aria-pressed={scope === value}
            onClick={() => setScope(value!)}
          >
            {label}
          </button>
        ))}
      </div>
      <div class="run-items" ref={items}>
        {!!pinned.length && <h3>Pinned</h3>}
        {pins.map(item)}
        {pinned.length > pinLimit && !query.trim() && (
          <button class="link" aria-expanded={allPins} onClick={() => setAllPins(!allPins)}>
            {allPins ? "Show fewer pinned runs" : "Show all " + pinned.length + " pinned runs"}
          </button>
        )}
        {!!pinned.length && !!latest.length && <h3>Latest</h3>}
        {shown.map(item)}
        {latest.length > shown.length && (
          <button class="link" onClick={() => setLimit(shown.length + runStep)}>
            Show {Math.min(runStep, latest.length - shown.length)} more runs
          </button>
        )}
        {!list.length && <p class="placeholder">No runs match that search.</p>}
      </div>
    </aside>
  )
}
type RunsProps = {
  data: Catalog
  selected?: string
  select: (id?: string) => void
  open: Open
  refresh: Refresh
}
export function Runs(props: RunsProps) {
  return (
    <>
      {!props.selected && <RecentReports data={props.data} />}
      <BrowserRuns {...props} />
    </>
  )
}
function BrowserRuns({ data, selected, select, open, refresh }: RunsProps) {
  const latest = data.active || data.runs[0]?.id
  // Keep the report someone is reading when a newer run starts. The list
  // shows the new one straight away.
  const landing = useRef<string>()
  if (selected) landing.current = undefined
  else if (!data.runs.some((r) => r.id === landing.current)) landing.current = latest
  const id = selected || landing.current
  const read = data.runs.findIndex((r) => r.id === landing.current)
  const fresh = new Set(data.runs.slice(0, Math.max(0, read)).map((r) => r.id))
  const [run, setRun] = useState<Run>()
  const [error, setError] = useState("")
  const [list, setList] = useState(location.hash === "#runs")
  useEffect(() => setList(location.hash === "#runs"), [selected])
  useEffect(() => {
    if (!id) return
    let stale = false
    let stream: EventSource | undefined
    setError("")
    api<Run>("runs/" + id)
      .then((snapshot) => {
        if (stale) return
        setRun(snapshot)
        if (snapshot.verdict !== "running") return
        stream = new EventSource(`/api/runs/${id}/events`)
        stream.onmessage = (e) => {
          if (stale) return
          const next = JSON.parse(e.data) as Run
          setRun(next)
          if (next.ended) {
            stream?.close()
            void refresh()
          }
        }
        stream.onerror = () => {
          if (!stale) void refresh()
        }
      })
      .catch((e) => {
        if (!stale) setError(message(e))
      })
    return () => {
      stale = true
      stream?.close()
    }
  }, [id])
  if (!id)
    return (
      <div class="empty">
        <img height="50" width="50" src="/mark.svg" alt="" />
        <h1>What should we test?</h1>
        <p>Test a website in the browser or check a local Git project against a request.</p>
        <div class="row wrap">
          <button class="btn primary" onClick={() => open({})}>
            <Icon name="plus" />
            New test
          </button>
          <button class="btn" onClick={() => open({ localProject: true })}>
            <Icon name="folder" />
            Local project
          </button>
          <button class="btn" onClick={() => open({ input: data.exampleRequest })}>
            Try the offline example
          </button>
        </div>
      </div>
    )
  const next = selected || latest
  const resultLabel = data.active === next ? "View running test" : selected ? "Back to result" : "View latest result"
  return (
    <div class={"workspace " + (list ? "show-list" : "")}>
      <button class="link mobile-switch" onClick={() => (list && !selected ? select(latest) : setList(!list))}>
        <Icon name="back" size={15} />
        {list ? resultLabel : "Browser history"}
      </button>
      <RunList
        runs={data.runs}
        collections={data.collections}
        id={id}
        fresh={fresh}
        select={(id) => {
          select(id)
          setList(false)
        }}
      />
      {error ? (
        <div class="detail tab-body">
          <Notice kind="error">{error}</Notice>
          <button class="link" onClick={() => select()}>
            Latest run
          </button>
        </div>
      ) : run && run.id === id ? (
        <Detail key={id + location.hash} r={run} data={data} open={open} refresh={refresh} select={select} />
      ) : (
        <div class="detail placeholder">Loading report…</div>
      )}
    </div>
  )
}
