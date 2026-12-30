import { useEffect, useRef, useState } from "preact/hooks"
import {
  maxProbes,
  recommended,
  strengthened,
  type Improvement,
  type Strength,
  type StrengthPlan,
  type Strengths,
} from "../src/api-strength-types.ts"
import type { Catalog } from "../src/model.ts"
import { FaultState } from "./calibration.tsx"
import { api, Icon, Mark, message, Notice, type Open } from "./ui.tsx"
import { count, Layout } from "./verify-shared.tsx"

type Row = { name: string; status: string; widths: number[]; endpoints?: string[] }
/** Offered beside a saved API test. Opening it does not contact the site. */
export function StrengthLink({ test }: { test: Row }) {
  if (test.status !== "ready" || test.widths.length || test.endpoints?.length !== 1) return null
  return (
    <a class="link small" href={"#runs/strength/" + test.name} aria-label={"Check reliability of " + test.name}>
      Check reliability
    </a>
  )
}

export function ApiStrength({ data, name, open }: { data: Catalog; name: string; open: Open }) {
  const [plan, setPlan] = useState<StrengthPlan>()
  const [result, setResult] = useState<Strength>()
  const [error, setError] = useState("")
  const [busy, setBusy] = useState(false)
  const reading = useRef<AbortController>()
  const results = useRef<HTMLHeadingElement>(null)
  const saved = data.cases.find((c) => c.name === name)
  const site = plan?.environment ?? saved?.request.target
  const review = () =>
    api<StrengthPlan>("api-strength/plan", { name }).then(setPlan, (e) => {
      setPlan(undefined)
      setError((old) => old || message(e))
    })
  useEffect(() => {
    void review()
    return () => reading.current?.abort()
  }, [])
  useEffect(() => {
    if (result) results.current?.focus()
  }, [result])

  async function measure() {
    if (!plan || reading.current) return
    const controller = (reading.current = new AbortController())
    setBusy(true)
    setError("")
    setResult(undefined)
    try {
      setResult(await api<Strength>("api-strength/measure", { name, expect: plan.stamp }, controller.signal))
    } catch (e) {
      if (controller.signal.aborted) return
      setError(message(e))
      // Show the current scope again. Another read needs another click.
      await review()
    } finally {
      reading.current = undefined
      if (!controller.signal.aborted) setBusy(false)
    }
  }
  return (
    <Layout>
      <div class="row wrap spread">
        <h1>API test reliability</h1>
        {site && <a class="link" href={"#runs/deployment/" + site}>Back to deployment</a>}
      </div>
      <p class="lede">
        <b>{name}</b> · Would this test notice if the response changed?
      </p>
      {error && <Notice kind="error">{error}</Notice>}
      {!plan && !error && <p role="status">Checking the saved test…</p>}
      {plan && (
        <div class="verify-columns strength">
          <section class="work-surface verify-pad">
            {result ? (
              <Findings result={result} heading={results} data={data} open={open} />
            ) : (
              <>
                <h2>What will be tried</h2>
                <p>
                  Workbench reads the response once. It then makes each change to a copy in memory and applies this
                  test’s checks. The site never receives a change.
                </p>
                <ul>{plan.changes.map((text) => <li key={text}>{text}</li>)}</ul>
                <h3>Checks in this test</h3>
                <ul>{plan.checks.map((c) => <li key={c.id}>{c.expected}</li>)}</ul>
              </>
            )}
          </section>
          <aside class="work-surface verify-pad strength-review">
            <h2>Response to read</h2>
            <p>
              <strong>GET · {plan.source.title}</strong>
              <br />
              Endpoint <b>{plan.source.name}</b>
              <br />
              {plan.host}
            </p>
            <p class="muted small">{plan.request} The saved test and its results stay as they are.</p>
            <button class={"btn" + (result ? "" : " primary")} disabled={busy} onClick={() => void measure()}>
              <Icon name={result ? "refresh" : "target"} />
              {busy ? "Reading once…" : result ? "Read again" : "Read once and try changes"}
            </button>
            <p class="muted small" role="status">{busy ? "Reading the endpoint, then trying the changes." : ""}</p>
          </aside>
        </div>
      )}
    </Layout>
  )
}

const headline = ({ finding, summary }: Strength) =>
  finding === "failing"
    ? "The test fails on the current response"
    : finding === "unconfirmed"
      ? "The test could not confirm the current response"
      : finding === "noticed"
        ? "No change would still pass"
        : "The test would still pass after " + count(summary.missed, "change")

type Heading = { current: HTMLHeadingElement | null }
function Findings({ result, heading, data, open }: { result: Strength; heading: Heading; data: Catalog; open: Open }) {
  const { summary, suggestions, otherFields } = result
  const group = (outcome: Strengths) => result.changes.filter((c) => c.outcome === outcome)
  const title = <h2 ref={heading} tabIndex={-1}>{headline(result)}</h2>
  const read = <>Read at {new Date(result.read.at).toLocaleTimeString()} · HTTP {result.read.status}</>
  if (!summary.changes)
    return (
      <>
        {title}
        <p class="muted small">{read}</p>
        <p>No changes were tried. They only mean something when the test passes on the real response.</p>
        <ul class="strength-list">
          {result.baseline.map((c) => (
            <li key={c.id}><Mark value={c.status} /><span>{c.expected}</span></li>
          ))}
        </ul>
        <p class="muted small">Run the test from the deployment page to record the full evidence.</p>
      </>
    )
  return (
    <>
      {title}
      <p class="muted small">{read}</p>
      <p>
        <b>{summary.missed} missed</b> · {summary.inconclusive} inconclusive · {summary.caught} caught
      </p>
      <p class="muted small">
        Caught means the test fails. Inconclusive means it cannot confirm a pass. Missed means it still passes.
      </p>
      {!!suggestions.length && <Suggested key={result.read.at} result={result} data={data} open={open} />}
      <h3>Changes tried</h3>
      {(["missed", "inconclusive", "caught"] as const).map((outcome) => {
        const list = group(outcome)
        return !!list.length && (
          <details key={outcome} open={outcome === "missed"}>
            <summary><FaultState state={outcome} /> {count(list.length, "change")}</summary>
            <ul>
              {list.map((c) => (
                <li key={c.id}>
                  {c.title}
                  {outcome === "caught" && !!c.checks.length && <small>Failed · {c.checks.slice(0, 3).join(", ")}</small>}
                  {result.unresolved.includes(c.id) && <small>No tested check stops this change.</small>}
                </li>
              ))}
            </ul>
          </details>
        )
      })}
      {!!otherFields.fields.length && (
        <details>
          <summary>Fields outside this test</summary>
          <p>The test still passes without these fields. That is fine unless you rely on them. They are not counted above.</p>
          <ul>
            {otherFields.fields.map((f) => <li key={f.id}><code>{f.id}</code></li>)}
            {otherFields.more > 0 && <li>{otherFields.more} more</li>}
          </ul>
        </details>
      )}
      <h3>What this cannot show</h3>
      <ul class="strength-notes">
        {[...result.notes, ...result.limits].map((text) => <li key={text}>{text}</li>)}
      </ul>
    </>
  )
}

function Suggested({ result, data, open }: { result: Strength; data: Catalog; open: Open }) {
  const { suggestions, room } = result
  const [chosen, setChosen] = useState(suggestions.filter(recommended))
  const saved = data.cases.find((c) => c.name === result.test)
  const current = saved?.updated === result.updated ? saved : undefined
  const added = chosen.reduce((n, s) => n + s.probes.length, 0)
  const toggle = (s: Improvement, on: boolean) =>
    setChosen(suggestions.filter((other) => (other === s ? on : chosen.includes(other))))
  return (
    <section aria-labelledby="strength-suggested">
      <h3 id="strength-suggested">Checks to add</h3>
      <p class="small">
        Each one passes on this response. The most useful come first. Keep the rules your API must follow.
      </p>
      {(["gap", "sharper"] as const).map((kind) => {
        const list = suggestions.filter((s) => s.kind === kind)
        return !!list.length && (
          <fieldset key={kind}>
            <legend>{kind === "gap" ? "Stop missed changes" : "Optional, to fail instead of ending inconclusive"}</legend>
            {list.map((s) => (
              <label class="checkbox" key={s.probes[0]!.id}>
                <input type="checkbox" checked={chosen.includes(s)} onChange={(e) => toggle(s, e.currentTarget.checked)} />
                <span>
                  {s.expected.join(" ")}
                  <small>
                    {kind === "gap" ? "Stops " : "Settles "}
                    {count(s.stops.length, "change")}. {s.note}
                  </small>
                </span>
              </label>
            ))}
          </fieldset>
        )
      })}
      {!current && <Notice kind="warn">The saved test changed after this reading. Read again to use these checks.</Notice>}
      {added > room && <Notice kind="warn">A test can hold {maxProbes} checks. Choose {room} or fewer.</Notice>}
      <button
        class="btn primary"
        disabled={!current || !added || added > room}
        onClick={() => current && open({ input: strengthened(current.request, chosen) })}
      >
        {added ? "Open a copy with " + count(added, "new check") : "Choose checks to add"}
      </button>
      <p class="muted small">You can preview the copy and save it under a new name. The original test does not change.</p>
    </section>
  )
}
