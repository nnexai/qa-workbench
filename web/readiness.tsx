import { useEffect, useLayoutEffect, useRef, useState } from "preact/hooks"
import type { Catalog, Environment } from "../src/model.ts"
import type { Applied, Diagnosis, Overview, Proof, Suggestion, WidthResult } from "../src/readiness.ts"
import { api, Icon, message, Notice, type Open, type Refresh } from "./ui.tsx"
import { count } from "./verify-shared.tsx"

type Props = { data: Catalog; name: string; open: Open; refresh: Refresh }
const states: Record<WidthResult["state"], string> = {
  ready: "Visible",
  missing: "Not found",
  hidden: "Found but hidden",
  invalid: "Not a valid selector",
  failed: "Page unavailable",
}
const px = (widths: number[]) => widths.join(" / ") + " px"

export function Readiness({ data, name, open, refresh }: Props) {
  const site = data.environments.find((e) => e.name === name && !e.builtin && !e.localOnly)
  return (
    <section class="page verification readiness">
      <a class="link verification-back" href={"#runs/deployment" + (site ? "/" + name : "")}>
        <Icon name="back" size={15} /> Back to deployment
      </a>
      <h1>Check page readiness</h1>
      {site ? (
        <Repair key={site.name} site={site} open={open} refresh={refresh} />
      ) : (
        <Notice kind="error">Choose a saved website environment to check its page.</Notice>
      )}
    </section>
  )
}

function Repair({ site, open, refresh }: { site: Environment; open: Open; refresh: Refresh }) {
  const [info, setInfo] = useState<Overview>()
  const [found, setFound] = useState<Diagnosis>()
  const [choice, setChoice] = useState("")
  const [custom, setCustom] = useState("")
  const [proof, setProof] = useState<Proof>()
  const [keep, setKeep] = useState<string[]>([])
  const [done, setDone] = useState<Applied>()
  const [busy, setBusy] = useState<"" | "diagnose" | "test" | "apply">("")
  const [error, setError] = useState<{ at: "page" | "diagnose" | "test" | "apply"; text: string }>()
  const request = useRef<AbortController>()
  const results = useRef<HTMLHeadingElement>(null)
  const review = useRef<HTMLElement>(null)
  const finished = useRef<HTMLHeadingElement>(null)
  const selector = choice === "custom" ? custom.trim() : choice

  // Reads local settings only. The site opens after an explicit choice.
  useEffect(() => {
    const load = new AbortController()
    api<Overview>("readiness/" + site.name, undefined, load.signal)
      .then(setInfo)
      .catch((e) => !load.signal.aborted && setError({ at: "page", text: message(e) }))
    return () => {
      load.abort()
      request.current?.abort()
    }
  }, [])
  useLayoutEffect(() => {
    if (found) results.current?.focus()
  }, [found])
  useLayoutEffect(() => {
    if (proof) review.current?.focus()
  }, [proof])
  useLayoutEffect(() => {
    if (done) finished.current?.focus()
  }, [done])

  async function submit<T>(action: "diagnose" | "test" | "apply", payload: object, use: (value: T) => void) {
    if (busy) return
    const controller = (request.current = new AbortController())
    setBusy(action)
    setError(undefined)
    try {
      const value = await api<T>("readiness/" + action, payload, controller.signal)
      if (!controller.signal.aborted) use(value)
    } catch (e) {
      if (controller.signal.aborted) return
      setError({ at: action, text: message(e) })
      if (action === "apply") setProof(undefined)
    } finally {
      if (request.current === controller) setBusy("")
    }
  }
  function diagnose() {
    setProof(undefined)
    setFound(undefined)
    void submit<Diagnosis>("diagnose", { name: site.name }, (d) => {
      setFound(d)
      setChoice(d.suggestions[0]?.selector ?? "custom")
    })
  }
  function pick(value: string) {
    setChoice(value)
    setProof(undefined)
    setError(undefined)
  }
  function test(e: Event) {
    e.preventDefault()
    if (!found || !selector) return
    setProof(undefined)
    void submit<Proof>("test", { id: found.id, selector }, (p) => {
      setProof(p)
      setKeep(p.tests.filter((t) => t.keep && t.covered).map((t) => t.name))
    })
  }
  function approve() {
    if (!proof) return
    void submit<Applied>("apply", { id: proof.id, tests: keep }, (result) => {
      setDone(result)
      void refresh()
    })
  }
  const problem = (at: "page" | "diagnose" | "test" | "apply") =>
    error?.at === at && <Notice kind="error">{error.text}</Notice>
  const progress = (text: string) => (
    <div class="readiness-busy row wrap">
      <span role="status">{text}</span>
      <button type="button" class="link" onClick={() => request.current?.abort()}>Cancel</button>
    </div>
  )
  const intro = (
    <p class="lede"><b>{site.name}</b> {site.host}</p>
  )
  if (!info)
    return <>{intro}{problem("page") || <p role="status">Reading the saved setup…</p>}</>
  if (done) return <>{intro}<Done result={done} site={site} open={open} heading={finished} /></>
  if (!info.selector)
    return (
      <>
        {intro}
        <Notice>
          This environment has no ready selector, so there is nothing to repair. Its tests wait for visible page
          content instead.
        </Notice>
      </>
    )
  return (
    <>
      {intro}
      <div class={proof ? "verify-columns" : "readiness-single"}>
        <div>
          <section class="work-surface verify-pad" aria-labelledby="readiness-current">
            <h2 id="readiness-current">Current ready selector</h2>
            <p><code>{info.selector}</code></p>
            <p>
              Browser tests start only after this element is visible. If it left the page, every browser test here
              is held before its first check.
            </p>
            {!info.browserTests && info.apiTests > 0 && (
              <Notice>
                Every saved test here is an API test. API tests do not wait for this selector, so a repair will not
                change their results.
              </Notice>
            )}
            <p class="muted small">
              The check opens this site as a guest at each saved width. It clicks nothing, submits nothing and saves
              no page content.
            </p>
            <div class="row wrap readiness-actions">
              <button class={"btn" + (found ? "" : " primary")} disabled={!!busy} onClick={diagnose}>
                <Icon name={found ? "refresh" : "find"} />
                {found ? "Diagnose again" : "Diagnose page"}
              </button>
            </div>
            {busy === "diagnose" &&
              progress("Opening the page at " + px(info.widths) + ". This usually takes about 10 seconds.")}
            {problem("diagnose")}
          </section>
          {found && (
            <section class="work-surface verify-pad" aria-labelledby="readiness-result">
              <h2 id="readiness-result" ref={results} tabIndex={-1}>
                {found.outcome === "healthy"
                  ? "The selector still works"
                  : found.outcome === "unavailable"
                    ? "The page could not be checked"
                    : "The selector is out of date"}
              </h2>
              <ul class="readiness-widths">
                {found.widths.map((w) => (
                  <li key={w.width}><b>{w.width} px</b> {states[w.state]}</li>
                ))}
              </ul>
              {found.issue && (
                <Notice kind="warn">{found.issue} The selector was left alone. Resolve this first, then diagnose again.</Notice>
              )}
              {found.outcome === "healthy" && (
                <p>No change is needed. If tests still stop, open the last run to see which check was held.</p>
              )}
              {found.notes.length > 0 && found.outcome !== "unavailable" && (
                <Notice kind="warn">
                  {found.notes.join(" ")}
                  {found.outcome === "repair" && " A broken release also loses its elements. Open the site and confirm that it looks right before you replace the selector."}
                </Notice>
              )}
              {found.outcome === "repair" && (
                <form onSubmit={test}>
                  <fieldset class="readiness-choices" disabled={!!busy}>
                    <legend>Choose a replacement</legend>
                    <p class="muted small">
                      {found.suggestions.length
                        ? "Each suggestion matches one visible element at every width."
                        : "No element with a stable name is visible at every width. Ask for a data-testid on the main content, or enter a selector you trust."}
                      {found.partial > 0 && " " + count(found.partial, "marker") + " left out because of a missing or hidden match at one width."}
                    </p>
                    {found.suggestions.map((s) => (
                      <Option key={s.selector} item={s} all={found.suggestions} checked={choice === s.selector}
                        choose={() => pick(s.selector)} />
                    ))}
                    <label class="readiness-option">
                      <input type="radio" name="replacement" checked={choice === "custom"} onChange={() => pick("custom")} />
                      <span><b>Use another selector</b></span>
                    </label>
                    {choice === "custom" && (
                      <label class="readiness-custom">
                        CSS selector
                        <input value={custom} maxLength={500} spellcheck={false} autoComplete="off" autoCapitalize="off"
                          placeholder='[data-testid="product-list"]'
                          onInput={(e) => {
                            setCustom(e.currentTarget.value)
                            setProof(undefined)
                          }} />
                      </label>
                    )}
                  </fieldset>
                  <button class={"btn" + (proof ? "" : " primary")} disabled={!!busy || !selector}>
                    <Icon name="play" />{proof ? "Test again" : "Test replacement"}
                  </button>
                  {busy === "test" && progress("Opening fresh guest pages with the new selector.")}
                  {problem("test")}
                  {problem("apply")}
                </form>
              )}
            </section>
          )}
        </div>
        {proof && (
          <aside class="work-surface verify-pad readiness-review" ref={review} tabIndex={-1} aria-labelledby="readiness-review">
            <Review proof={proof} keep={keep} setKeep={setKeep} busy={busy === "apply"} approve={approve} />
          </aside>
        )}
      </div>
    </>
  )
}

const label = (s: Suggestion) => s.what + " · " + s.selector
function Option({ item, all, checked, choose }: {
  item: Suggestion
  all: Suggestion[]
  checked: boolean
  choose: () => void
}) {
  return (
    <label class="readiness-option">
      <input type="radio" name="replacement" aria-label={label(item)} checked={checked} onChange={choose} />
      <span>
        <b>{item.what}</b>
        <code>{item.selector}</code>
        <small>{item.notes.join(" ")}</small>
      </span>
      <span class="readiness-maps" aria-hidden="true">
        {item.views.map((v, i) => (
          <Outline key={v.width} width={v.width} box={v.box} others={all.filter((o) => o !== item).map((o) => o.views[i]!.box)} />
        ))}
      </span>
    </label>
  )
}

// A map of the first screen. It shows where an element sits and never what it says.
type Box = Suggestion["views"][number]["box"]
function Outline({ width, box, others }: { width: number; box: Box; others: Box[] }) {
  const w = width < 600 ? 27 : 74
  const h = 54
  const rect = (b: Box, kind: string) => {
    const x = Math.max(0, Math.min(1, b.x)), y = Math.max(0, Math.min(1, b.y))
    const right = Math.max(x, Math.min(1, b.x + b.width)), bottom = Math.max(y, Math.min(1, b.y + b.height))
    return bottom > y && right > x && (
      <rect class={kind} x={x * w} y={y * h} width={Math.max(1.5, (right - x) * w)} height={Math.max(1.5, (bottom - y) * h)} rx="1" />
    )
  }
  return (
    <span>
      <svg width={w} height={h} viewBox={`0 0 ${w} ${h}`}>
        {others.map((b) => rect(b, "other"))}
        {rect(box, "chosen")}
      </svg>
      {width}
    </span>
  )
}

function Review({ proof, keep, setKeep, busy, approve }: {
  proof: Proof
  keep: string[]
  setKeep: (names: string[]) => void
  busy: boolean
  approve: () => void
}) {
  const eligible = proof.tests.filter((t) => t.keep)
  const held = proof.tests.filter((t) => !t.keep)
  return (
    <>
      <h2 id="readiness-review">Review the change</h2>
      <p class="readiness-pass"><Icon name="ok" size={15} /> One visible match at {px(proof.widths)}</p>
      <dl class="readiness-change">
        <dt>Current</dt>
        <dd><code>{proof.before}</code></dd>
        <dt>Replacement</dt>
        <dd><code>{proof.selector}</code></dd>
      </dl>
      {proof.warnings.length > 0 && <Notice kind="warn">{proof.warnings.join(" ")}</Notice>}
      {proof.tests.length > 0 && (
        <p>
          The selector is part of every saved plan here. Changing it marks {proof.tests.length === 1 ? "the saved test" : "all " + proof.tests.length + " saved tests"} out
          of date.
        </p>
      )}
      {eligible.length > 0 && (
        <fieldset class="readiness-tests" disabled={busy}>
          <legend>Keep these tests current</legend>
          <p class="muted small">Only the selector changes. Steps, expected results, accounts and widths stay the same.</p>
          {eligible.map((t) => (
            <label class="verify-option" key={t.name}>
              <input type="checkbox" aria-label={t.name} checked={keep.includes(t.name)}
                onChange={(e) => setKeep(eligible.map((x) => x.name).filter((n) => n === t.name ? e.currentTarget.checked : keep.includes(n)))} />
              <span><b>{t.name}</b><small>{t.note}</small></span>
            </label>
          ))}
          {eligible.some((t) => !t.covered && keep.includes(t.name)) && (
            <p class="verify-issue">If the element is missing there, the test stops before its first check. It cannot pass by mistake.</p>
          )}
        </fieldset>
      )}
      {held.length > 0 && (
        <div class="readiness-held">
          <h3>Need their own review</h3>
          <ul>{held.map((t) => <li key={t.name}><b>{t.name}</b> {t.note}</li>)}</ul>
        </div>
      )}
      <p class="muted small">
        Past reports keep their results. Updated tests show no last result until they run again.
      </p>
      <button class="btn primary" disabled={busy} onClick={approve}>
        {busy ? "Saving…" : keep.length ? "Replace selector and update " + count(keep.length, "test") : "Replace selector only"}
      </button>
    </>
  )
}

function Done({ result, site, open, heading }: {
  result: Applied
  site: Environment
  open: Open
  heading: { current: HTMLHeadingElement | null }
}) {
  const { review, ready, updated, selector } = result
  return (
    <section class="work-surface verify-pad readiness-single readiness-done">
      <h2 ref={heading} tabIndex={-1}>Selector replaced</h2>
      <p>Browser tests for {site.name} now wait for <code>{selector}</code>.</p>
      <p>
        {updated.length ? count(updated.length, "saved test") + " updated. " : ""}
        {ready ? "Next, preview the deployment check and run it. Nothing has been retested yet." : "No saved test is ready to run yet."}
      </p>
      <div class="row wrap readiness-actions">
        <a class={"btn" + (ready ? " primary" : "")} href={"#runs/deployment/" + site.name}>
          Continue to deployment check <Icon name="right" size={15} />
        </a>
      </div>
      {review.length > 0 && (
        <div class="readiness-held">
          <h3>Review before running</h3>
          <ul>
            {review.map((t) => (
              <li key={t.name}>
                <b>{t.name}</b> {t.reason}{" "}
                <button class="link small" aria-label={"Review test " + t.name} onClick={() => open({ saved: t.name })}>Review test</button>
              </li>
            ))}
          </ul>
        </div>
      )}
    </section>
  )
}
