import { useEffect, useState } from "preact/hooks"
import type { androidList } from "../src/android/registry.ts"
import type { Preview } from "../src/verify/plan.ts"
import type { Progress } from "../src/verify/run.ts"
import { api, Icon, message, Notice } from "./ui.tsx"
import { historyLink } from "./deployment-history.tsx"
import { count, Inspect, Layout, runReport } from "./verify-shared.tsx"
import { sidebar } from "./sidebar.ts"

export function AndroidChoices() {
  const [data, setData] = useState<ReturnType<typeof androidList>>()
  const [error, setError] = useState("")
  useEffect(() => {
    const ctrl = new AbortController()
    api<ReturnType<typeof androidList>>("android", undefined, ctrl.signal)
      .then(setData)
      .catch((e) => { if (!ctrl.signal.aborted) setError(message(e)) })
    return () => ctrl.abort()
  }, [])
  return (
    <section class="phone-choices">
      <div class="row wrap spread">
        <h2>Android apps</h2>
        {data?.journeys.some((journey) => !journey.guest) && (
          <a class="link small" href="#runs/android-journey"><Icon name="plus" size={14} /> New Android journey</a>
        )}
      </div>
      <p class="lede">Test a registered APK on a fresh emulator. Apps stay offline unless you register a guest endpoint.</p>
      {error && <Notice kind="error">{error}</Notice>}
      {data && (
        <>
          {!!data.journeys.length && (
            <div class="deployment-sites">
              {data.journeys.map((app) => (
                <a class="work-surface" key={app.name} href={"#runs/android/" + app.name}>
                  <span class="row spread"><strong>{app.title}</strong><Icon name="right" /></span>
                  <span class="muted">{app.package} · {app.version} · {app.guest ? "Guest API" : "Offline"}</span>
                  <span class="small">{app.name} · {count(app.steps.length, "step")} · {app.sha256.slice(0, 10)}</span>
                </a>
              ))}
            </div>
          )}
          {!!data.unavailable.length && <Notice kind="warn">Check these registrations locally · {data.unavailable.join(", ")}</Notice>}
          <details class="work-surface verify-pad">
            <summary>Register an Android journey</summary>
            <p>Run these commands on the Workbench host. Use a standalone APK, synthetic input and the application's exact package name.</p>
            <code>qa android doctor</code>
            <code>qa android add my-app --apk app.apk --journey journey.json</code>
            <p>For a debug app that reads the Workbench JSON address, add <code>--environment staging --source message</code> to use a registered guest endpoint.</p>
            <p>Example journey.json</p>
            <pre>{JSON.stringify({
              title: "Check the welcome screen", package: "com.example.app",
              steps: [{ action: "visible", label: "Welcome" }],
            }, null, 2)}</pre>
            <p>Run <b>qa android --schema</b> for all actions. Refresh this page after importing the APK.</p>
          </details>
        </>
      )}
    </section>
  )
}

export function AndroidApps() {
  return (
    <Layout>
      <h1>Test an Android app</h1>
      <AndroidChoices />
    </Layout>
  )
}

export function Android({ name }: { name: string }) {
  const [plan, setPlan] = useState<Preview>()
  const [title, setTitle] = useState("")
  const [error, setError] = useState("")
  const [attempt, setAttempt] = useState(0)
  const [busy, setBusy] = useState(false)
  const payload = JSON.stringify({ format: "qa.verify/v1", android: name, title: title.trim() || undefined })
  const [approved, setApproved] = useState("")
  useEffect(() => {
    const ctrl = new AbortController()
    setError("")
    const timer = setTimeout(async () => {
      try {
        const preview = await api<Preview>("verify/plan", JSON.parse(payload), ctrl.signal)
        if (!ctrl.signal.aborted) {
          setPlan(preview)
          setApproved(payload)
        }
      } catch (e) {
        if (!ctrl.signal.aborted) setError(message(e))
      }
    }, title ? 270 : 0)
    return () => { ctrl.abort(); clearTimeout(timer) }
  }, [attempt, payload])
  const scope = plan?.subjects[0]
  const ready = scope?.kind === "android" && "plan" in scope && approved === payload
  async function run() {
    if (!plan || !ready || busy) return
    setBusy(true)
    setError("")
    try {
      const job = await api<Progress>("verify/start", { input: JSON.parse(payload), expect: plan.stamp })
      location.hash = runReport(job.id)
    } catch (e) {
      setError(message(e))
      setApproved("")
    } finally {
      setBusy(false)
    }
  }
  return (
    <Layout>
      <div class="row wrap spread">
        <h1>Test an Android app</h1>
        <span class="row wrap">
          <a class="link" href={historyLink("android", name)}>Deployment history</a>
          <a class="link" href="#runs/deployment">Change deployment</a>
        </span>
      </div>
      <p class="lede">A fresh private phone. Workbench keeps an image for each measured step.</p>
      <div class="verify-columns">
        <div class="work-surface verify-main">
          <div class="row wrap spread verify-pad">
            <h2>Journey · {name}</h2>
            {scope?.kind === "android" && "plan" in scope && !scope.plan.guest && (
              <a class="link small" href={"#runs/android-journey/" + name}><Icon name="plus" size={14} /> New journey for this app</a>
            )}
          </div>
          {scope ? <Inspect s={scope} /> : !error && <p class="verify-pad" role="status">Checking the phone setup…</p>}
        </div>
        <aside class="work-surface verify-pad deploy-summary" ref={sidebar}>
          <h2>Android check</h2>
          <label>Report title <span class="muted">(optional)</span>
            <input maxLength={240} value={title} disabled={busy} onInput={(e) => setTitle(e.currentTarget.value)}
              placeholder="Release or build name" />
          </label>
          {error && <Notice kind="error">{error}</Notice>}
          <button class="btn primary" onClick={run} disabled={!ready || busy}>
            <Icon name="play" />{busy ? "Starting…" : "Run journey"}
          </button>
          <p class="muted small">The first failed step stops the journey. Only the emulator receives input.</p>
          <button class="link small" disabled={busy} onClick={() => {setApproved(""); setAttempt(attempt + 1)}}>
            <Icon name="refresh" size={14} /> Refresh build
          </button>
        </aside>
      </div>
    </Layout>
  )
}
