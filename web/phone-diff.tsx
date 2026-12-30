import { useEffect, useRef, useState } from "preact/hooks"
import type { PhoneDiff, PhoneRun, PhoneStep, ScreenChange } from "../src/verify/phone-diff.ts"
import {
  headline, keySteps, movementText, reportVerdict, outcomeChanged, screenText, stepNumber, tail, type Movement,
} from "../src/verify/phone-diff-notes.ts"
import { api, Badge, displayDate, Icon, jumpTo, Mark, message, Notice } from "./ui.tsx"
import { errorBox, Layout, runReport, screenPath } from "./verify-shared.tsx"

const page = (id: string, journey: string) => "#runs/phone-diff/" + id + "/android-" + journey
type Compared = Exclude<PhoneDiff, { state: "unavailable" }>
type Later = { id: string; started: string }[]

export function PhoneCompareLinks({ id, journey, previous, later, name }: {
  id: string; journey: string; previous: boolean; later?: Later; name?: string
}) {
  if (!previous && !later?.length) return null
  const what = "Compare" + (name ? " " + name : "")
  return (
    <div class="row wrap phone-diff-links">
      {previous && <a class="btn" href={page(id, journey)}><Icon name="phone" /> {what} with previous run</a>}
      {later?.[0] && <a class="btn" href={page(later[0].id, journey)}><Icon name="phone" /> {what} with latest repeat</a>}
    </div>
  )
}

const tones: Record<Movement, "pass" | "fail" | "inconclusive" | "cancelled"> = {
  steady: "cancelled", recovered: "pass", reached: "pass", regressed: "fail", persisted: "fail", exposed: "fail",
  unconfirmed: "inconclusive", unreached: "inconclusive", unverified: "inconclusive", unmeasured: "cancelled",
}
function Change({ value }: { value: Movement }) {
  const tone = tones[value]
  return (
    <span class={"badge " + tone}>
      <Mark value={value === "steady" ? "pass" : tone === "cancelled" ? "inconclusive" : tone} decorative />
      {movementText[value][0]}
    </span>
  )
}

function Run({ name, run }: { name: string; run: PhoneRun }) {
  return (
    <div class="phone-diff-run">
      <div class="row wrap spread">
        <h2>{name}</h2>
        <span class="row wrap">{run.suite && <small>Android</small>}<Badge value={run.verdict} /></span>
      </div>
      {run.build && (
        <>
          <b>Version {run.build.version}</b>
          <small>APK SHA-256 · {run.build.sha256}</small>
        </>
      )}
      {run.recorded !== run.verdict && <small>Originally recorded as {run.recorded}</small>}
      {run.suite && (
        <div class="phone-diff-suite">
          <span>{run.title} · {run.suite.targets} targets</span>
          <Badge value={reportVerdict(run)} />
          {!run.suite.verdict && <small>As recorded</small>}
        </div>
      )}
      <a class="link small" href={runReport(run.id)}>
        Open {run.suite ? "suite report" : "report"} · {displayDate(run.started)} <Icon name="right" size={14} />
      </a>
    </div>
  )
}

const modes = [["both", "Side by side"], ["before", "Before"], ["after", "After"], ["difference", "Difference"]] as const
type Mode = (typeof modes)[number][0]
function Screens({ diff, step, change, mode, setMode, recheck }: {
  diff: Compared; step: PhoneStep; change?: ScreenChange; mode: Mode; setMode: (m: Mode) => void; recheck: () => void
}) {
  const [full, setFull] = useState(false)
  const [failed, setFailed] = useState("")
  const key = step.id + "/" + mode
  const pair = !!step.before.screen && !!step.after.screen
  function shot(side: "before" | "after", overlay = false) {
    const run = diff[side]
    const file = step[side].screen
    const name = overlay ? "Difference" : side === "before" ? "Before" : "After"
    return (
      <figure>
        <figcaption>{overlay ? "Pink marks changed pixels on the later screen" : name}</figcaption>
        {file ? (
          <div class="phone-diff-screen">
            <img class={overlay ? "faded" : ""} width="540" height="1140" onError={() => setFailed(key)}
              src={screenPath(run.id, run.name, "images/" + file)}
              alt={(overlay ? "After" : name) + " · step " + stepNumber(step.id) + ", " + step.title} />
            {overlay && (
              <img width="540" height="1140" onError={() => setFailed(key)} alt="Changed pixels"
                src={screenPath(run.id, run.name, "phone-diff/" + file)} />
            )}
            {overlay && change?.area && (
              <span class="phone-diff-area" aria-hidden="true" style={{
                left: change.area.left / 5.4 + "%", top: change.area.top / 11.4 + "%",
                right: 100 - change.area.right / 5.4 + "%", bottom: 100 - change.area.bottom / 11.4 + "%",
              }} />
            )}
          </div>
        ) : (
          <div class="phone-diff-screen phone-diff-missing">
            {run.verified ? "No screenshot for this step" : "Screenshot not verified"}
          </div>
        )}
      </figure>
    )
  }
  return (
    <>
      <div class="row wrap spread phone-diff-tools">
        <div class="segmented" role="group" aria-label="Screens to show">
          {modes.map(([value, label]) => (
            <button key={value} aria-pressed={mode === value} class={mode === value ? "selected" : ""}
              onClick={() => setMode(value)}>{label}</button>
          ))}
        </div>
        <button class="link" aria-pressed={full} onClick={() => setFull(!full)}>
          <Icon name="expand" size={15} /> Full size
        </button>
      </div>
      {change && (
        <p class="phone-diff-stat">
          <b>{screenText(change)}</b>
          {!!change.app && !!change.status && " · The status bar differs too"}
          {!change.app && !!change.status && " · It shows the clock and system icons"}
          {change.area && " · Between " + Math.floor(change.area.top / 11.4) + "% and " +
            Math.ceil(change.area.bottom / 11.4) + "% of the screen height"}
        </p>
      )}
      {failed === key ? (
        <Notice kind="error">
          A screenshot could not be loaded. Its evidence may have changed.{" "}
          <button class="link" onClick={recheck}>Recheck evidence</button>
        </Notice>
      ) : mode === "difference" && !pair ? (
        <p class="phone-diff-none">Both runs need a verified screenshot of this step to show a difference.</p>
      ) : (
        <div class={"phone-diff-stage " + mode + (full ? " full" : "")} tabIndex={0} role="region"
          aria-label="Screenshots" key={mode}>
          {(mode === "both" || mode === "before") && shot("before")}
          {(mode === "both" || mode === "after") && shot("after")}
          {mode === "difference" && shot("after", true)}
        </div>
      )}
    </>
  )
}

function Outcome({ name, side, verified }: { name: string; side: PhoneStep["before"]; verified: boolean }) {
  return (
    <div>
      <div class="row wrap phone-diff-side"><b>{name}</b> <Badge value={side.status} /> {!verified && <small>As recorded</small>}</div>
      {side.reason && <p>{side.reason}</p>}
    </div>
  )
}

function Review({ diff, screens, recheck }: { diff: Compared; screens?: ScreenChange[]; recheck: () => void }) {
  const { steps, first } = diff
  const [selected, setSelected] = useState(() => location.hash.split("/").slice(3).find((part) => part.startsWith("step-")) ?? "")
  const [mode, setMode] = useState<Mode>("both")
  const key = keySteps(steps, first)
  const step = steps.find((s) => s.id === selected) ?? key[0] ?? steps.find((s) => s.movement !== "steady") ?? steps[0]!
  const index = steps.indexOf(step)
  const change = (s: PhoneStep) => screens?.find((c) => c.id === s.id)
  const differs = steps.map((s) => outcomeChanged(s) || !!change(s)?.app)
  const total = differs.filter(Boolean).length
  const before = differs.lastIndexOf(true, index - 1)
  const nearest = { previous: index ? before : -1, next: differs.indexOf(true, index + 1) }

  // Keep the step in the address so a reload or a return visit lands on it.
  function select(id: string) {
    setSelected(id)
    history.replaceState(null, "", page(diff.after.id, diff.after.name) + "/" + id)
  }
  // On a phone the list sits below the screens it controls.
  function open(id: string) {
    select(id)
    if (document.getElementById("phone-step")!.getBoundingClientRect().top < 0) jumpTo("phone-step")
  }
  function move(e: KeyboardEvent) {
    const to = { ArrowDown: index + 1, ArrowUp: index - 1, Home: 0, End: steps.length - 1 }[e.key]
    if (to === undefined || e.altKey || e.ctrlKey || e.metaKey) return
    e.preventDefault()
    const next = steps[to]
    if (!next) return
    select(next.id)
    document.getElementById("phone-tab-" + next.id)?.focus()
  }
  function go(label: string, to: number, icon?: "back" | "right") {
    const off = to < 0 || to >= steps.length
    return (
      <button class="btn" aria-disabled={off} onClick={() => { if (!off) select(steps[to]!.id) }}>
        {icon === "back" && <Icon name="back" size={15} />}{label}{icon === "right" && <Icon name="right" size={15} />}
      </button>
    )
  }
  const rest = tail(steps, first)
  const unseen = diff.state === "compared" && steps.every((s) => !s.before.screen && !s.after.screen)
  return (
    <>
      <section class="work-surface phone-diff-summary" aria-labelledby="phone-headline">
        <h2 id="phone-headline">{headline(diff)}</h2>
        {key.map((s) => (
          <button class="phone-diff-key" key={s.id} onClick={() => open(s.id)}>
            <Change value={s.movement} />
            <span>
              <b>{stepNumber(s.id)}. {s.title}</b>
              <small>{movementText[s.movement][1]}</small>
            </span>
          </button>
        ))}
        {rest && <p class="muted">{rest}</p>}
      </section>
      {diff.notes.map((note, i) => <Notice kind={diff.state === "unverified" && !i ? "warn" : "info"} key={note}>{note}</Notice>)}
      <div class="verify-columns phone-diff-columns">
        <section class="work-surface verify-pad" id="phone-step" role="tabpanel" tabIndex={-1}
          aria-labelledby={"phone-tab-" + step.id}>
          <div class="row wrap spread">
            <p class="muted" role="status">
              Step {index + 1} of {steps.length} · {movementText[step.movement][0]}
            </p>
            {total > 0 && (
              <div class="row wrap phone-diff-nav">
                {go("Previous change", nearest.previous, "back")}
                {go("Next change", nearest.next, "right")}
              </div>
            )}
          </div>
          <h2>{stepNumber(step.id)}. {step.title}</h2>
          <p class="phone-diff-meaning">
            {step.id === first && <b>First changed step. </b>}
            {movementText[step.movement][1]}
            {step.movement === "persisted" && step.before.reason !== step.after.reason && " The reason changed."}
          </p>
          <div class="phone-diff-outcomes">
            <Outcome name="Before" side={step.before} verified={diff.before.verified} />
            <Outcome name="After" side={step.after} verified={diff.after.verified} />
          </div>
          {unseen ? <p class="phone-diff-none">Neither run kept screenshots, so only the step outcomes are compared.</p> : <Screens key={step.id} diff={diff} step={step} change={change(step)} mode={mode} setMode={setMode} recheck={recheck} />}
          {steps.length > 1 && (
            <div class="row wrap spread phone-diff-nav">
              {go("Previous step", index - 1)}
              {go("Next step", index + 1)}
            </div>
          )}
        </section>
        <aside class="work-surface phone-diff-list">
          <h2 id="phone-steps-title">Journey steps</h2>
          <p class="muted">
            {diff.state === "unverified" ? "Recorded outcomes only."
              : unseen ? total + " of " + steps.length + " with a changed outcome."
              : screens ? total + " of " + steps.length + " with a changed outcome or app screen."
                : "Comparing screens…"}
          </p>
          <div role="tablist" aria-orientation="vertical" aria-labelledby="phone-steps-title" onKeyDown={move}>
            {steps.map((s) => {
              const pixels = change(s)
              return (
                <button role="tab" id={"phone-tab-" + s.id} key={s.id} aria-selected={s === step}
                  aria-controls="phone-step" tabIndex={s === step ? 0 : -1} onClick={() => open(s.id)}>
                  <b>{stepNumber(s.id)}. {s.title}</b>
                  {s.movement === "steady" ? <small>{movementText.steady[0]}</small> : <Change value={s.movement} />}
                  {pixels && <small class={pixels.app ? "differs" : ""}>{screenText(pixels)}</small>}
                </button>
              )
            })}
          </div>
        </aside>
      </div>
    </>
  )
}

// The address names the journey. Older links hold only a step and still open
// a report with one journey.
export function PhoneComparison({ id, target }: { id: string; target?: string }) {
  const journey = target?.startsWith("android-") ? "/journeys/" + target.slice(8) : ""
  const source = "verify/" + id + journey + "/phone-diff"
  const [diff, setDiff] = useState<PhoneDiff>()
  const [screens, setScreens] = useState<ScreenChange[]>()
  const [error, setError] = useState("")
  const [pixelError, setPixelError] = useState("")
  const [notice, setNotice] = useState("")
  const [checked, setChecked] = useState(0)
  const current = useRef<AbortController | null>(null)
  async function load(manual = false) {
    current.current?.abort()
    const { signal } = (current.current = new AbortController())
    setNotice("")
    try {
      const latest = await api<PhoneDiff>(source, undefined, signal)
      if (signal.aborted) return
      setDiff(latest)
      setScreens(undefined)
      setError("")
      setPixelError("")
      // Remount the screens so each image passes its hash check again.
      setChecked((n) => n + 1)
      if (manual) setNotice("Evidence checked again · " + new Date().toLocaleTimeString())
      if (latest.state !== "compared") return
    } catch (e) {
      if (!signal.aborted) {
        // Do not leave an earlier comparison up when it can't be confirmed.
        setDiff(undefined)
        setError(message(e))
      }
      return
    }
    try {
      const found = await api<ScreenChange[]>(source + "/screens", undefined, signal)
      if (!signal.aborted) setScreens(found)
    } catch (e) {
      if (!signal.aborted) {
        setScreens([])
        setPixelError(message(e))
      }
    }
  }
  useEffect(() => {
    void load()
    return () => current.current?.abort()
  }, [])
  const recheck = () => void load(true)
  if (!diff)
    return (
      <Layout detail>
        <h1>Compare phone runs</h1>
        {error ? (
          <>
            {errorBox(error)}
            <div class="row wrap">
              <button class="btn" onClick={recheck}><Icon name="refresh" /> Try again</button>
              <a class="link" href={runReport(id)}>Open this report</a>
            </div>
          </>
        ) : <p role="status">Checking both reports…</p>}
      </Layout>
    )
  const { after, later, journeys } = diff
  const what = journeys ? after.name + " " : after.suite ? "Android " : ""
  const compared = diff.state === "unavailable" ? undefined : diff
  return (
    <Layout detail>
      <div class="phone-diff">
        <div class="row wrap spread">
          <h1>Compare phone runs</h1>
          <button class="btn" onClick={recheck}><Icon name="refresh" /> Recheck evidence</button>
        </div>
        <p class="lede">{after.suite ? after.journey : after.title}{after.build && " · " + after.build.package}</p>
        {journeys && (
          <nav class="row wrap phone-diff-history" aria-label="Android journeys in this suite">
            {journeys.map((name) => (
              <a class="link" key={name} href={page(after.id, name)} aria-current={name === after.name ? "page" : undefined}>{name}</a>
            ))}
          </nav>
        )}
        {notice && <p role="status" class="verify-update">{notice}</p>}
        {diff.scope && (
          <Notice kind={reportVerdict(after) === "pass" ? "info" : "warn"}>
            {diff.scope} <a class="link" href={runReport(after.id)}>Open the suite report</a>
          </Notice>
        )}
        {compared ? (
          <Review key={checked} diff={compared} screens={screens} recheck={recheck} />
        ) : diff.state === "unavailable" && (
          <section class="work-surface verify-pad">
            <h2>No comparison available</h2>
            <p>{diff.reason}</p>
            {diff.previous && (
              <p class="row wrap">
                Previous {diff.previous.suite && (journeys ? what : "Android ")}result <Badge value={diff.previous.verdict} />
                {diff.previous.suite && <>Suite <Badge value={diff.previous.suite} /></>} As recorded at the time
                {diff.previous.available && <a class="link" href={runReport(diff.previous.id)}>Open previous report</a>}
              </p>
            )}
            <p class="muted">
              Open a report and choose Run again to create a pair. Only a report and its direct repeat
              can be compared.
            </p>
          </section>
        )}
        {pixelError && <Notice kind="warn">{pixelError} The step outcomes are unaffected.</Notice>}
        <section class="work-surface phone-diff-runs" aria-label="Compared runs">
          {compared && <Run name="Before" run={compared.before} />}
          <Run name={compared ? "After" : "This run"} run={after} />
        </section>
        {(compared?.earlier || later.length > 0) && (
          <div class="row wrap phone-diff-history">
            {compared?.earlier && <a class="link" href={page(compared.earlier, after.name)}>Earlier comparison</a>}
            {later.map((r) => <a class="link" key={r.id} href={page(r.id, after.name)}>Compare {what}with the repeat from {displayDate(r.started)}</a>)}
          </div>
        )}
        <details>
          <summary>What this comparison can tell you</summary>
          <ul>
            <li>Outcomes come from the two reports. Pixel differences never change an outcome.</li>
            <li>Clocks, timers, dates, cursors and animations can differ between runs of the same APK.</li>
            <li>A new version can change its screens by design. Decide whether each difference is intended.</li>
            <li>One pair of runs cannot rule out an intermittent problem. Repeat the journey to check again.</li>
            <li>Screenshots show what the app displayed. This page stays on this computer.</li>
          </ul>
          <p>From a terminal <code>qa android compare {after.id}{journeys && " " + after.name}</code></p>
        </details>
      </div>
    </Layout>
  )
}
