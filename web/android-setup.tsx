import type { ComponentChildren } from "preact"
import { useEffect, useRef, useState } from "preact/hooks"
import type { SampleResult, SetupResult } from "../src/android/doctor-http.ts"
import { InstallAndroid } from "./android-emulator.tsx"
import { api, Icon, Mark, message } from "./ui.tsx"

type Kind = "setup" | "sample"
type View =
  | { at: "busy"; kind: Kind; since: number }
  | { at: "setup"; result: SetupResult }
  | { at: "sample"; result: SampleResult }
  | { at: "stopped" }
  | { at: "error"; kind: Kind; text: string }

const headlines = {
  pass: "The sample passed. Workbench verified all six steps on this server.",
  fail: "A phone started, but the sample failed.",
  inconclusive: "The sample gave no clear result.",
  cancelled: "The sample was cancelled.",
}

function Elapsed({ since }: { since: number }) {
  const [now, setNow] = useState(since)
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(timer)
  }, [])
  const seconds = Math.max(0, Math.round((now - since) / 1000))
  return <> {Math.floor(seconds / 60)}:{String(seconds % 60).padStart(2, "0")} elapsed.</>
}

// Only these problems can be solved by a download. Linux permissions, the
// hypervisor and slow or broken tools cannot.
const missingTool = /^(The Android SDK needs |Set JAVA_HOME to |Update (the Android Emulator|Android SDK Platform-Tools) |Install Python 3\.9 or later for Apple Silicon\.)/
const unfinished = /( took too long to answer\. |^The Android setup check was cancelled\.$)/
const clearer: [RegExp, string][] = [
  [/^Enable private bubblewrap /, "Install bubblewrap and allow unprivileged user namespaces on this Linux computer."],
  [/^Enable KVM /, "Enable KVM and give this account read and write access to /dev/kvm. After a group change, sign in again and restart Workbench."],
  [/^Use (an x86_64|the native Apple Silicon) Android Emulator /, "The emulator cannot use hardware virtualization. Check that this computer supports it and that it is turned on."],
]
const incomplete = (issues: string[]) => issues.length > 0 && issues.every((issue) => unfinished.test(issue))

/** A short way forward. An unknown problem keeps its own words, so none is hidden. */
function Issues({ issues }: { issues: string[] }) {
  const others = issues.filter((issue) => !missingTool.test(issue))
  const steps = [...new Set(others.map((issue) => clearer.find(([pattern]) => pattern.test(issue))?.[1] ?? issue))]
  const install = others.length < issues.length
  return (
    <>
      {!!steps.length && <ul>{steps.map((step) => <li key={step}>{step}</li>)}</ul>}
      {install && (
        <div class="phone-commands">
          <p>
            Some Android tools are missing or out of date. {steps.length ? "After the steps above, stop" : "Stop"} this
            server and run this in the Workbench checkout on the same computer.
          </p>
          <InstallAndroid />
        </div>
      )}
      {(install || steps.some((step) => !issues.includes(step))) && (
        <details>
          <summary>What the check found</summary>
          <ul>{issues.map((issue) => <li key={issue}>{issue}</li>)}</ul>
          {install && <p>To use your own tools, set their environment variables and restart Workbench.</p>}
        </details>
      )}
    </>
  )
}

/** Nothing is checked until asked. Leaving the page stops whatever was started. */
export function SetupCheck() {
  const [view, setView] = useState<View>()
  // Kept apart from the view, so a new phase never moves the keyboard focus.
  const [phase, setPhase] = useState<string>()
  const request = useRef<AbortController>()
  const opener = useRef<HTMLButtonElement>(null)
  const panel = useRef<HTMLDivElement>(null)
  useEffect(() => () => request.current?.abort(), [])
  // The pressed button is gone or disabled in the next view. Keep the keyboard
  // here, but never take the focus from another part of the page.
  useEffect(() => {
    const focused = document.activeElement
    if (!request.current || (focused !== document.body && !focused?.matches(":disabled"))) return
    const target = view ? panel : opener
    target.current?.focus({ preventScroll: true })
  }, [view])

  async function run(kind: Kind) {
    request.current?.abort()
    const ctrl = (request.current = new AbortController())
    setView({ at: "busy", kind, since: Date.now() })
    setPhase(undefined)
    let next: View
    try {
      if (kind === "setup") {
        next = { at: "setup", result: await api<SetupResult>("android/doctor", {}, ctrl.signal) }
      } else {
        const result = await api<SampleResult>("android/doctor", { smoke: true }, ctrl.signal,
          (text) => { if (!ctrl.signal.aborted) setPhase(text) })
        const smoke = result?.smoke
        if (!smoke || result.ok !== (smoke.status === "pass") ||
          (result.ok && (smoke.steps?.length !== 6 || smoke.steps.some((step) => step.status !== "pass"))))
          throw new TypeError("Incomplete sample result.")
        next = { at: "sample", result }
      }
    } catch (e) {
      // The browser reports a lost server as a TypeError with its own wording.
      next = { at: "error", kind, text: e instanceof TypeError
        ? "Workbench stopped answering. Check that it is still running, then try again." : message(e) }
    }
    if (!ctrl.signal.aborted) setView(next)
  }
  function leave(next?: View) {
    request.current?.abort()
    setView(next)
  }

  let status = ""
  let body: ComponentChildren
  let action: { kind: Kind; label: string } | undefined
  if (view?.at === "busy") {
    status = view.kind === "setup" ? "Checking the emulator tools…" : (phase ?? "Building and running the sample") + "…"
    body = view.kind === "sample" && (
      <p>This can take several minutes. Leaving this page stops it.<Elapsed since={view.since} /></p>
    )
  } else if (view?.at === "setup") {
    const { ok, issues } = view.result
    status = ok ? "The emulator tools checked out. No phone was started."
      : incomplete(issues) ? "The setup check did not finish." : "Fix this setup before running a phone."
    body = ok
      ? <p>Workbench builds a small bundled app, tests it in six steps on a temporary phone, then removes both.</p>
      : <Issues issues={issues} />
    action = ok ? { kind: "sample", label: "Run sample" } : { kind: "setup", label: "Check again" }
  } else if (view?.at === "sample") {
    const { smoke, issues } = view.result
    if (smoke.status === "not-run") {
      status = "The sample did not run. " + (incomplete(issues) ? "The setup check did not finish." : "Fix this setup first.")
      body = <Issues issues={issues} />
      action = { kind: "setup", label: "Check again" }
    } else {
      status = headlines[smoke.status]
      body = (
        <>
          {smoke.reason && <p class="phone-setup-reason">{smoke.reason}</p>}
          {smoke.steps && (
            <ol>
              {smoke.steps.map(({ title, status }, i) => (
                <li key={i}>
                  {status === "pass" || status === "fail" || status === "inconclusive" ? <Mark value={status} /> : <span class="muted">Not run</span>}
                  <span>{title}</span>
                </li>
              ))}
            </ol>
          )}
        </>
      )
      action = { kind: "sample", label: "Run sample again" }
    }
  } else if (view?.at === "stopped") {
    status = "Sample cancelled. Workbench is stopping it and removing its files."
    action = { kind: "sample", label: "Run sample again" }
  } else if (view?.at === "error") {
    status = view.text
    action = { kind: view.kind, label: "Try again" }
  }

  return (
    <>
      {!view && <button ref={opener} class="link" onClick={() => run("setup")}>Check setup</button>}
      <div ref={panel} class={"phone-setup" + (view ? " open" : "")} role="group" aria-label="Emulator setup" tabIndex={-1}>
        <p role="status">{status}</p>
        {body}
        {view && (
          <div class="row wrap">
            {action && <button key={action.label} class="btn" onClick={() => run(action.kind)}>{action.kind === "setup" && <Icon name="refresh" size={15} />}{action.label}</button>}
            {view.at === "busy"
              ? <button key="cancel" class="btn" onClick={() => leave(view.kind === "sample" ? { at: "stopped" } : undefined)}>Cancel</button>
              : <button key="dismiss" class="btn ghost" onClick={() => leave()}>Dismiss</button>}
          </div>
        )}
      </div>
    </>
  )
}
