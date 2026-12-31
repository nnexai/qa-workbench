import type { ComponentChildren } from "preact"
import { useCallback, useContext, useEffect, useRef, useState } from "preact/hooks"
import type { AndroidApp, AndroidApps as Apps, AppBuild, JourneyStatus } from "../src/android/apps.ts"
import { hostIssue } from "../src/android/emulator/profile.ts"
import type { AndroidPlan } from "../src/android/registry.ts"
import type { Verdict } from "../src/model.ts"
import type { Preview } from "../src/verify/plan.ts"
import type { Progress } from "../src/verify/run.ts"
import { api, Badge, displayDate, Icon, Mark, message, Notice, statuses } from "./ui.tsx"
import { historyLink } from "./deployment-history.tsx"
import { appResults } from "./project-runs.tsx"
import { count, Inspect, runReport } from "./verify-shared.tsx"
import { sidebar } from "./sidebar.ts"
import { PendingCleanups } from "./android-cleanup.tsx"
import { FindRoute } from "./android-discover.tsx"
import { emulatorName, guestUrl, Host, hostCommand, HostNote, legacyHost, phonesOff, StartAndroid, type AndroidHost } from "./android-emulator.tsx"
import { ApkImport } from "./apk-import.tsx"
import { ApkMove } from "./apk-move.tsx"
import { SetupCheck } from "./android-setup.tsx"
import { isOffline, networkLabel, StagingApproval, useStagingApproval } from "./staging.tsx"
import { maxPhones, phoneSuiteLink } from "./suite.tsx"

const home = "#runs/android"
const editor = "#runs/android-journey"
// An application ID always has a dot and a journey name never does, so both
// can use the same route.
const page = (id: string) => home + "/" + id
const shortSha = (sha256: string) => sha256.slice(0, 10)
const journeysOf = (app: AndroidApp) => app.builds.flatMap((b) => b.journeys)
const appPage = (app: AndroidApp) => {
  const all = journeysOf(app)
  return page(all.length === 1 ? all[0]!.name : app.package)
}
const running = (j: JourneyStatus) => j.attempt?.state === "running"

// Recorded results are cheap to read, so a returning tester sees new ones
// without asking. Polling lasts only while a check is running.
function useApps() {
  const [data, setData] = useState<Apps & { apkImport?: boolean; host?: AndroidHost }>()
  const [error, setError] = useState("")
  const request = useRef<AbortController>()
  const held = useRef(false)
  // A move or first discovery needs its form to stay mounted until the answer arrives.
  const hold = useCallback((on: boolean) => {
    held.current = on
    if (on) request.current?.abort()
  }, [])
  const refresh = useCallback(async () => {
    if (held.current) return
    request.current?.abort()
    const ctrl = (request.current = new AbortController())
    try {
      const next = await api<Apps>("android/apps", undefined, ctrl.signal)
      if (ctrl.signal.aborted) return
      setData(next)
      setError("")
      return next as Apps
    } catch (e) {
      if (!ctrl.signal.aborted) setError(message(e))
    }
  }, [])
  useEffect(() => {
    void refresh()
    addEventListener("focus", refresh)
    return () => {
      removeEventListener("focus", refresh)
      request.current?.abort()
    }
  }, [])
  const active = !!data?.apps.some((app) => journeysOf(app).some(running))
  useEffect(() => {
    if (!active) return
    const timer = setInterval(() => { if (!document.hidden) void refresh() }, 5000)
    return () => clearInterval(timer)
  }, [active])
  return { data, error, refresh, hold, host: data?.host ?? legacyHost }
}

function Page({ title, links, children }: { title: string; links?: ComponentChildren; children: ComponentChildren }) {
  return (
    <section class="page verification phone-page">
      <a class="link verification-back" href="#apps"><Icon name="back" size={15} /> All apps</a>
      <div class="row wrap spread">
        <h1>{title}</h1>
        {links && <span class="row wrap phone-links">{links}</span>}
      </div>
      {children}
    </section>
  )
}

// Counts journeys on one build. It never turns them into a verdict on the app.
function tally({ journeys }: AppBuild): { mark?: Verdict; text: string } {
  const n = journeys.length
  const verdicts = journeys.map((j) => j.result?.verdict)
  const having = (v: Verdict) => verdicts.filter((x) => x === v).length
  if (journeys.some(running)) return { mark: "running", text: "Check running" }
  if (having("fail")) return { mark: "fail", text: n === 1 ? statuses.fail : having("fail") + " of " + n + " failed" }
  if (journeys.every((j) => !j.result && !j.unreadable))
    return { text: journeys.some((j) => j.earlier?.build) ? "Not tested on this build" : journeys.some((j) => j.earlier) ? "No current result" : "No result yet" }
  const passed = having("pass")
  const text = n > 1 ? passed + " of " + n + " passed" : verdicts[0] ? statuses[verdicts[0]] : "Result unreadable"
  if (journeys.some((j) => j.attempt)) return { mark: "inconclusive", text: text + ", newer check incomplete" }
  return { mark: passed === n ? "pass" : "inconclusive", text }
}

function AppRow({ app }: { app: AndroidApp }) {
  const shown = app.builds.slice(0, 3)
  const versions = app.builds.map((b) => b.version)
  return (
    <li>
      <a href={appPage(app)}>
        <Icon name="phone" size={20} />
        <span class="phone-app">
          <strong>{app.package}</strong>
          {shown.map((build) => {
            const { mark, text } = tally(build)
            const repeated = versions.filter((v) => v === build.version).length > 1
            return (
              <span class="phone-app-build" key={build.sha256}>
                <span>
                  Version {build.version}{repeated && " · APK " + shortSha(build.sha256)} · {count(build.journeys.length, "journey")}{build.journeys.some((j) => j.staging) && " · Staging"}
                </span>{" "}
                <span class="phone-tally">{mark && <Mark value={mark} decorative />}{text}</span>
              </span>
            )
          })}
          {app.builds.length > shown.length && <span class="muted">{count(app.builds.length - shown.length, "more build")}</span>}
        </span>
        <Icon name="right" />
      </a>
    </li>
  )
}

function RegisterSteps() {
  const host = useContext(Host)
  return (
    <div class="phone-commands">
      <p>
        On the computer running Workbench, open a terminal in the folder with your APK. If it cannot find <b>qa</b>, use
        {" "}<b>node /path/to/checkout/src/cli.ts</b> in its place.
      </p>
      <ol class="phone-register">
        <li>Check the local emulator setup.<code>{hostCommand(host, "qa android doctor")}</code>
          Add <b>--smoke</b> to boot a fresh phone and test it with the bundled sample.</li>
        <li>
          Replace the APK filename and “Welcome” with an exact line you expect on the first screen.
          <code>{hostCommand(host, 'qa android add my-app --apk app.apk --visible "Welcome"')}</code>
        </li>
        <li>Return here and open the app to run that check or build a longer journey.</li>
      </ol>
      <p class="muted small">
        Already have a journey? Register the APK with its steps.
        <code>{hostCommand(host, "qa android add my-app --apk app.apk --journey journey.json")}</code>
        Apps stay offline by default. A debug app can read one registered JSON source as a guest with
        {" "}<b>--environment NAME --source SOURCE</b> at <b>{guestUrl}</b>. For exact requests to a staging site, add a policy with
        {" "}<b>--environment NAME --staging policy.json</b>.
      </p>
    </div>
  )
}

// The commands stay available when this server also accepts an APK here.
const AddApp = ({ upload, refresh, hold }: { upload?: boolean; refresh: () => void; hold: (on: boolean) => void }) => (
  <>
    {upload ? <ApkImport refresh={refresh} hold={hold} /> : (
      <div class="phone-commands">
        <p><b>This server does not accept APK files.</b> You can turn uploads on from a terminal.</p>
        <StartAndroid />
      </div>
    )}
    <details>
      <summary>Use the command line instead</summary>
      <RegisterSteps />
      {!upload && <button class="btn" onClick={refresh}><Icon name="refresh" size={15} /> Look for the app</button>}
    </details>
  </>
)

const Unreadable = ({ names }: { names: string[] }) => names.length ? (
  <Notice kind="warn">
    {names.join(", ")} cannot be read, so {names.length > 1 ? "their apps and builds are" : "its app and build are"} unknown.
    Check {names.length > 1 ? "these registrations" : "this registration"} on the Workbench host.
  </Notice>
) : null

/** The Android part of Apps. The page heading above it is the caller's. */
export function AndroidChoices({ standalone = false }: { standalone?: boolean }) {
  const { data, error, refresh, hold, host } = useApps()
  const apps = data?.apps ?? []
  const off = phonesOff(host)
  return (
    <section class="phone-choices" aria-label="Android apps">
      <div class="row wrap spread">
        {!standalone && <h2>Android apps</h2>}
        {!off && apps.some((app) => journeysOf(app).some(isOffline)) && (
          <a class="link small" href={editor}><Icon name="plus" size={14} /> New Android journey</a>
        )}
      </div>
      {error && <Notice kind="error">{error}</Notice>}
      <PendingCleanups refreshed={data} />
      {!data && !error && <p role="status">Reading Android apps…</p>}
      {data && (
        <Host.Provider value={host}>
          <HostNote apkImport={data.apkImport} open={standalone}><SetupCheck /></HostNote>
          {!!apps.length && <ul class="work-surface phone-apps">{apps.map((app) => <AppRow key={app.package} app={app} />)}</ul>}
          <Unreadable names={data.unavailable} />
          {off ? null : apps.length || data.unavailable.length ? (
            <details>
              <summary>Add an Android app</summary>
              <AddApp upload={data.apkImport} refresh={refresh} hold={hold} />
            </details>
          ) : (
            <div class="work-surface verify-pad">
              <h3>Add your first Android app</h3>
              {standalone ? <AddApp upload={data.apkImport} refresh={refresh} hold={hold} /> : (
                <>
                  <p>
                    {data.apkImport
                      ? "Check an opening screen, find a route or run your own steps on a private emulator."
                      : "Check your signed APK on a private emulator."}
                  </p>
                  <details>
                    <summary>{data.apkImport ? "Choose an APK" : "How to add an app"}</summary>
                    <AddApp upload={data.apkImport} refresh={refresh} hold={hold} />
                  </details>
                </>
              )}
            </div>
          )}
        </Host.Provider>
      )}
    </section>
  )
}

export function AndroidApps() {
  return <Page title="Android apps"><AndroidChoices standalone /></Page>
}

const attempts = {
  interrupted: "was interrupted",
  unusable: "gave no usable result",
}
function Result({ j, searched }: { j: JourneyStatus; searched?: number }) {
  const { result, earlier, unreadable, attempt } = j
  const report = (id: string, suite: unknown) => runReport(id, suite ? { kind: "android", id: j.name } : undefined)
  return (
    <div class="phone-result">
      {attempt?.state === "running" && (
        <p class="phone-outcome"><Badge value="running" /> <a href={runReport(attempt.report)}>Follow this check</a></p>
      )}
      {result ? (
        <p class="phone-outcome">
          <Badge value={result.verdict} />{" "}
          <a href={report(result.report, result.suite)}>
            {displayDate(result.started)} · {result.passed} of {count(result.steps, "step")} passed
          </a>
        </p>
      ) : unreadable ? (
        <p class="phone-outcome"><span class="badge cancelled">Unreadable</span> <a href={runReport(unreadable)}>The latest record changed or cannot be read</a></p>
      ) : (
        <p class="phone-untested">
          {earlier?.otherHost ? "Not tested on this emulator" : earlier
            ? "Not tested " + (earlier.build && earlier.journey ? "with this build and these steps" : earlier.build ? "on this build" : "with these steps")
            : searched ? "No result in the last " + searched + " Android reports" : "Not tested yet"}
        </p>
      )}
      {result?.verdict === "pass" && result.suite && result.suite.verdict !== "pass" && (
        <p class="muted">The suite it ran in did not pass.</p>
      )}
      {earlier && (
        <p class="muted">
          {statuses[earlier.verdict]} {earlier.otherHost ? "on " + emulatorName(earlier.otherHost) : earlier.build ? "on " + earlier.version + " · APK " + shortSha(earlier.sha256) : "with earlier steps"}{" "}
          <a href={report(earlier.report, earlier.suite)}>{displayDate(earlier.started)}</a>
        </p>
      )}
      {attempt && attempt.state !== "running" && (
        <p class="muted">
          <a href={runReport(attempt.report)}>{result || unreadable || earlier ? "A newer" : "The latest"} check</a> {attempts[attempt.state]}.
        </p>
      )}
    </div>
  )
}

function JourneyRow({ j, searched, children }: { j: JourneyStatus; searched?: number; children?: ComponentChildren }) {
  return (
    <li class={children ? "phone-pick" : ""}>
      {children}
      <div class="phone-journey">
        <a href={page(j.name)}>{j.title}</a>
        <small>{j.name} · {count(j.steps, "step")}{networkLabel(j) && " · " + networkLabel(j)}</small>
      </div>
      <Result j={j} searched={searched} />
    </li>
  )
}

// A larger group starts with the journeys that still lack a pass, so several
// runs cover all of them. The tester sees and can change the selection.
function suggested(journeys: JourneyStatus[]) {
  if (journeys.length <= maxPhones) return journeys.map((j) => j.name)
  return journeys.filter((j) => j.result?.verdict !== "pass").slice(0, maxPhones).map((j) => j.name)
}

type Move = Omit<Parameters<typeof ApkMove>[0], "build" | "running">
function Build({ build, only, same, searched, move }: {
  build: AppBuild; only: boolean; same: boolean; searched?: number; move?: Move
}) {
  const { journeys, sha256, version } = build
  const host = useContext(Host)
  const [picked, setPicked] = useState<string[]>()
  const names = journeys.map((j) => j.name)
  const chosen = names.filter((name) => (picked ?? suggested(journeys)).includes(name))
  const several = journeys.length > 1
  const full = chosen.length >= maxPhones
  const id = "build-" + shortSha(sha256)
  const commands = (
    <>
      <p>Preview the change on the Workbench host. {several ? "All " + journeys.length + " journeys" : "The journey"} on this APK will move and must be run again.</p>
      <code>{hostCommand(host, "qa android update " + names[0] + " --apk new.apk --plan")}</code>
    </>
  )
  const review = !several || chosen.length === 1 ? page(chosen[0] ?? names[0]!) : phoneSuiteLink(chosen)
  return (
    <section class="work-surface" aria-labelledby={id}>
      <div class="phone-build-head">
        <h2 id={id}>Version {version}{same && " · APK " + shortSha(sha256)}</h2>
        <p class="muted small">{!same && "APK " + shortSha(sha256) + " · "}{Math.max(0.1, build.size / 1024 ** 2).toFixed(1)} MB</p>
      </div>
      <ul class="phone-journeys">
        {journeys.map((j) => {
          const on = chosen.includes(j.name)
          return (
            <JourneyRow key={j.name} j={j} searched={searched}>
              {several && (
                <label class="phone-check">
                  <input type="checkbox" checked={on} disabled={!on && full} aria-label={"Include " + j.title + ", " + j.name}
                    onChange={(e) => setPicked(e.currentTarget.checked ? [...chosen, j.name] : chosen.filter((n) => n !== j.name))} />
                </label>
              )}
            </JourneyRow>
          )
        })}
      </ul>
      <div class="phone-run">
        {several && !chosen.length ? (
          <button class="btn" disabled>Review journeys</button>
        ) : (
          <a class={"btn" + (only ? " primary" : "")} href={review}>
            Review {several ? count(chosen.length, "journey") : "journey"}<Icon name="right" size={15} />
          </a>
        )}
        <p class="muted small">
          {several && !chosen.length && "Select a journey to begin. "}
          {journeys.length > maxPhones && "Up to " + maxPhones + " per run. Journeys without a pass start selected. "}
          Nothing runs until you confirm the review.
        </p>
      </div>
      <details>
        <summary>Move {several ? "these journeys" : "this journey"} to a new build</summary>
        {move ? (
          <>
            <ApkMove {...move} build={build} running={journeys.some(running)} />
            <details class="phone-commands">
              <summary>Use the command line instead</summary>
              {commands}
            </details>
          </>
        ) : commands}
      </details>
    </section>
  )
}

function AndroidAppPage({ id }: { id: string }) {
  const { data, error, refresh, hold, host } = useApps()
  // The moved journeys leave their old build, so the outcome is shown here.
  const [moved, setMoved] = useState("")
  const outcome = useRef<HTMLDivElement>(null)
  useEffect(() => { if (moved) outcome.current?.focus() }, [moved])
  const app = data?.apps.find((a) => a.package === id)
  const versions = app?.builds.map((b) => b.version) ?? []
  const split = versions.length > 1
  return (
    <Page title={id} links={
      <>
        <a class="link" href={appResults(id)}>Results</a>
        {app && !phonesOff(host) && journeysOf(app).some(isOffline) && (
          <a class="link" href={editor}><Icon name="plus" size={14} /> New journey</a>
        )}
      </>
    }>
      {error && <Notice kind="error">{error}</Notice>}
      {!data && !error && <p role="status">Reading this app…</p>}
      {data && !app && (
        <Notice kind="warn">No readable journey is registered for this app. Its earlier reports stay in Results. <a class="link" href={home}>See all Android apps</a></Notice>
      )}
      {data && <Unreadable names={data.unavailable} />}
      {app && (
        <Host.Provider value={host}>
          <p class="lede">
            Results are shown as recorded, for the exact APK and steps registered now.
            {split && " This app has " + versions.length + " registered builds. Each one is tested on its own."}
          </p>
          <HostNote apkImport={data!.apkImport} />
          <div class="phone-moved" ref={outcome} tabIndex={-1}>{moved && <Notice>{moved}</Notice>}</div>
          <div class="phone-builds-list">
            {app.builds.map((build) => (
              <Build key={build.sha256} build={build} only={!split} searched={data!.searched}
                same={versions.filter((v) => v === build.version).length > 1}
                move={data!.apkImport && !phonesOff(host) ? { refresh, hold, report: setMoved } : undefined} />
            ))}
          </div>
        </Host.Provider>
      )}
    </Page>
  )
}

export function Android({ name }: { name: string }) {
  return name.includes(".") ? <AndroidAppPage key={name} id={name} /> : <Journey name={name} />
}

function Journey({ name }: { name: string }) {
  const { data, error: unknown, refresh, host } = useApps()
  const off = phonesOff(host)
  const [plan, setPlan] = useState<Preview>()
  const [title, setTitle] = useState("")
  const [error, setError] = useState("")
  const [attempt, setAttempt] = useState(0)
  const [busy, setBusy] = useState(false)
  const payload = JSON.stringify({ format: "qa.verify/v1", android: name, title: title.trim() || undefined })
  // The request that the preview shown here belongs to.
  const [reviewed, setReviewed] = useState("")
  const approval = useStagingApproval(plan)
  // The exact build that a route search was opened for.
  const [finding, find] = useState<AndroidPlan>()
  const [stopped, setStopped] = useState(false)
  const outcome = useRef<HTMLDivElement>(null)
  useEffect(() => { find(undefined); setStopped(false) }, [name])
  useEffect(() => { if (stopped) outcome.current?.focus() }, [stopped])
  useEffect(() => {
    const ctrl = new AbortController()
    setError("")
    const timer = setTimeout(async () => {
      try {
        const preview = await api<Preview>("verify/plan", JSON.parse(payload), ctrl.signal)
        if (!ctrl.signal.aborted) {
          setPlan(preview)
          setReviewed(payload)
        }
      } catch (e) {
        if (!ctrl.signal.aborted) setError(message(e))
      }
    }, title ? 270 : 0)
    return () => { ctrl.abort(); clearTimeout(timer) }
  }, [attempt, payload])
  const scope = plan?.subjects[0]
  const phone = scope?.kind === "android" && "plan" in scope ? scope.plan : undefined
  const ready = !!phone && reviewed === payload
  const app = data?.apps.find((a) => journeysOf(a).some((j) => j.name === name))
  const build = app?.builds.find((b) => b.journeys.some((j) => j.name === name))
  const own = build?.journeys.find((j) => j.name === name)
  // The registration can change between the two reads. A result is only shown
  // beside the exact build and steps it belongs to.
  const status = own && (!phone || (own.sha256 === phone.sha256 && own.identity === phone.identity)) ? own : undefined
  const others = build?.journeys.filter((j) => j.name !== name) ?? []
  const installed = phone?.package ?? app?.package
  const elsewhere = app ? journeysOf(app).length - build!.journeys.length : 0
  async function run() {
    if (!plan || !ready || busy || off || !approval.ready) return
    setBusy(true)
    setError("")
    try {
      const job = await api<Progress>("verify/start", { input: JSON.parse(payload), expect: plan.stamp, ...approval.take() })
      location.hash = runReport(job.id)
    } catch (e) {
      setError(message(e))
      setReviewed("")
    } finally {
      setBusy(false)
    }
  }
  return (
    <Page title={installed ?? "Android app"} links={
      <>
        {installed && <a class="link" href={appResults(installed)}>Results</a>}
        {app && others.length + elsewhere > 0 && <a class="link" href={page(app.package)}>All {journeysOf(app).length} journeys</a>}
        <a class="link" href={historyLink("android", name)}>History</a>
      </>
    }>
      <div class="phone-moved" ref={outcome} tabIndex={-1}>
        {stopped && (
          <Notice kind="warn">
            The route search was stopped before its result arrived. Check <a class="link" href={home}>Apps</a> for a saved
            journey or an outstanding cleanup before trying again.
          </Notice>
        )}
      </div>
      <div class="verify-columns">
        <div class="work-surface verify-main">
          <div class="row wrap spread verify-pad">
            <h2>Journey · {name}</h2>
            {phone && !off && !phone.guest && (
              <span class="row wrap phone-links">
                <button class="link small" aria-haspopup="dialog" disabled={!ready || busy || off}
                  onClick={() => { approval.clear(); setStopped(false); find(phone) }}>
                  <Icon name="find" size={14} /> Find a route
                </button>
                {isOffline(phone) && (
                  <a class="link small" href={editor + "/" + name}><Icon name="plus" size={14} /> New journey for this app</a>
                )}
              </span>
            )}
          </div>
          {off ? (
            <div class="verify-inspect">
              {own && build && (
                <>
                  <b>{own.title}</b>
                  <p>Version {build.version} · {count(own.steps, "step")} · {networkLabel(own) || "Offline"}</p>
                </>
              )}
              {scope && "blocked" in scope && scope.blocked !== hostIssue(host) && <p class="verify-issue">{scope.blocked}</p>}
              <Host.Provider value={host}><HostNote apkImport={data?.apkImport} /></Host.Provider>
            </div>
          ) : scope ? <Inspect s={scope} /> : !error && <p class="verify-pad" role="status">Checking the phone setup…</p>}
        </div>
        <aside class="work-surface verify-pad deploy-summary" ref={sidebar}>
          <h2>Android check</h2>
          {status && (
            <div>
              <h3>Latest result</h3>
              <Result j={status} searched={data!.searched} />
            </div>
          )}
          {unknown && <Notice kind="error">The latest result could not be loaded. {unknown}</Notice>}
          {!off && <label>Report title <span class="muted">(optional)</span>
            <input maxLength={240} value={title} disabled={busy} onInput={(e) => { approval.clear(); setTitle(e.currentTarget.value) }}
              placeholder="Release or build name" />
          </label>}
          {error && <Notice kind="error">{error}</Notice>}
          {!off && <StagingApproval plan={phone && plan} approval={approval} disabled={!ready || busy} />}
          <button class="btn primary" onClick={run} disabled={!ready || busy || off || !approval.ready}>
            <Icon name="play" />{busy ? "Starting…" : "Run journey"}
          </button>
          {!off && <p class="muted small">Runs on a fresh emulator. The first failed step stops the journey.</p>}
          <button class="link small" disabled={busy} onClick={() => { approval.clear(); setReviewed(""); setAttempt(attempt + 1); void refresh() }}>
            <Icon name="refresh" size={14} /> Refresh build
          </button>
          {data?.apkImport && app && !off && <a class="link small" href={page(app.package)}><Icon name="phone" size={14} /> Move to a new build</a>}
        </aside>
      </div>
      {!!others.length && (
        <section class="work-surface phone-others" aria-labelledby="other-journeys">
          <div class="phone-build-head"><h2 id="other-journeys">Other journeys on this build</h2></div>
          <ul class="phone-journeys">{others.map((j) => <JourneyRow key={j.name} j={j} searched={data!.searched} />)}</ul>
          <div class="phone-run">
            {others.length < maxPhones
              ? <a class="btn" href={phoneSuiteLink(build!.journeys.map((j) => j.name))}>Review all {others.length + 1} journeys<Icon name="right" size={15} /></a>
              : <a class="btn" href={page(app!.package)}>Choose journeys to run<Icon name="right" size={15} /></a>}
          </div>
        </section>
      )}
      {finding && <FindRoute phone={finding} onClose={(early) => { find(undefined); setStopped(early); void refresh() }} />}
    </Page>
  )
}
