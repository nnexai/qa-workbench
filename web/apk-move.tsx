import { useEffect, useId, useLayoutEffect, useRef, useState } from "preact/hooks"
import type { AndroidApps, AppBuild } from "../src/android/apps.ts"
import type { MoveInput } from "../src/android/apk-input.ts"
import type { UpdatePlan, UpdateResult } from "../src/android/update.ts"
import { ApkFile, apkProblem, apkSize, ApkTrust, sendApk, Unanswered, untrusted } from "./apk-import.tsx"
import { networkLabel } from "./staging.tsx"
import { Icon, message, Notice } from "./ui.tsx"
import { count } from "./verify-shared.tsx"

type Errors = { file?: string; trusted?: string }
const short = (sha256: string) => sha256.slice(0, 10)

/** Move every journey on one build to an APK on this device, after a review. */
export function ApkMove({ build, running, refresh, hold, report }: {
  build: AppBuild
  running: boolean
  refresh: () => Promise<AndroidApps | undefined>
  hold: (on: boolean) => void
  /** Shows the outcome on the page, where it outlives this form. */
  report: (text: string) => void
}) {
  const id = useId()
  const [file, setFile] = useState<File>()
  const [trusted, setTrusted] = useState(false)
  const [plan, setPlan] = useState<UpdatePlan>()
  const [busy, setBusy] = useState<"review" | "apply">()
  const [errors, setErrors] = useState<Errors>({})
  const [error, setError] = useState("")
  const [status, setStatus] = useState("")
  const request = useRef<AbortController>()
  const area = useRef<HTMLDivElement>(null)
  const focus = useRef("")
  // Another tab can move these journeys first. This form then leaves with its
  // build, so the page explains where an open review or a refusal went.
  const open = useRef(false)
  open.current = busy !== "apply" && !!(plan || busy || error)

  useEffect(() => () => {
    request.current?.abort()
    if (open.current)
      report("The journeys on version " + build.version + " · APK " + short(build.sha256) +
        " left that build before this move was confirmed, so it was closed. Check the current builds below before running them.")
  }, [])
  useLayoutEffect(() => {
    if (!focus.current) return
    area.current?.querySelector<HTMLElement>(focus.current)?.focus()
    focus.current = ""
  })

  function edited(next: Errors) {
    setErrors(next)
    setError("")
    setStatus("")
  }
  // A cancelled or lost answer does not say whether the switch happened.
  // Read the registrations again before saying anything about them.
  async function unsettled() {
    hold(false)
    const now = await refresh()
    if (!now) return "The current builds could not be read. Refresh the page before trying again."
    if (now.apps.some((app) => app.builds.some((b) => b.sha256 === build.sha256)))
      return "The journeys were still on version " + build.version + " when this page refreshed."
    report("The journeys no longer use version " + build.version + " · APK " + short(build.sha256) +
      ". The move may have finished. Check their builds below before running them.")
    return ""
  }
  async function submit(step: "review" | "apply") {
    if (busy) return
    const found: Errors = { file: apkProblem(file), trusted: trusted ? undefined : untrusted }
    if (!file || found.file || found.trusted) {
      setErrors(found)
      setError("Check the highlighted " + (found.file && found.trusted ? "fields." : "field."))
      focus.current = '[aria-invalid="true"]'
      return
    }
    const expect = plan && "stamp" in plan ? plan.stamp : undefined
    if (step === "apply" && !expect) return
    const ctrl = (request.current = new AbortController())
    const input: MoveInput = { from: build.sha256, trusted: true }
    setBusy(step)
    edited({})
    report("")
    setStatus(step === "review" ? "Sending the APK and reading its details…" : "Sending the APK again and moving the journeys…")
    focus.current = ".apk-cancel"
    try {
      if (step === "review") {
        const next = await sendApk<UpdatePlan>("move/review", file, input, ctrl.signal)
        if (ctrl.signal.aborted) return
        setPlan(next)
        setStatus("")
        focus.current = ".apk-review h3"
        return
      }
      hold(true)
      const done = await sendApk<UpdateResult>("move/apply", file, { ...input, expect }, ctrl.signal)
      if (ctrl.signal.aborted) return
      hold(false)
      report(
        count(done.journeys.length, "journey") + " moved to version " + done.to.version + " · APK " + short(done.to.sha256) +
          ". Nothing was run. Earlier results stay with the APK they tested." +
          ("cleanup" in done ? " " + done.cleanup : ""),
      )
      // Usually this form's build is gone after the refresh.
      if (!(await refresh())) setStatus("Refresh the page to see the new build.")
      setPlan(undefined)
    } catch (e) {
      if (ctrl.signal.aborted) return
      const lost = e instanceof Unanswered
      const after = lost && step === "apply" ? " " + (await unsettled()) : ""
      if (ctrl.signal.aborted) return
      setStatus("")
      // An approval is never kept after a refusal.
      setPlan(undefined)
      setError(message(e) + after)
      focus.current = ".apk-submit"
      if (lost) {
        // A browser cannot read a rebuilt file until it is chosen again.
        area.current!.querySelector<HTMLInputElement>('input[type="file"]')!.value = ""
        setFile(undefined)
        setTrusted(false)
        focus.current = 'input[type="file"]'
      }
      hold(false)
      void refresh()
    } finally {
      if (!ctrl.signal.aborted) setBusy(undefined)
    }
  }
  async function cancel() {
    request.current?.abort()
    setBusy(undefined)
    focus.current = ".apk-submit"
    if (busy === "review") return setStatus("Cancelled. No journey was changed.")
    setPlan(undefined)
    setStatus("Cancelled. Checking the current builds…")
    setStatus("Cancelled. " + (await unsettled()))
  }

  // Other apps cannot be affected. Other builds of this app are easy to miss.
  const staying = plan?.excluded.filter((app) => app.package === plan.package) ?? []
  const moving = plan?.journeys.length ?? 0
  const blocked = plan && "blocked" in plan ? plan.blocked : undefined
  return (
    <div class="apk-import apk-move" ref={area}>
      <form hidden={!!plan} noValidate aria-label={"Move from version " + build.version + " to a new build"}
        onSubmit={(e) => { e.preventDefault(); void submit("review") }}>
        <fieldset disabled={!!busy}>
          <p>
            Choose the new signed APK of this app. You review the exact {build.journeys.length > 1 ? "journeys" : "journey"} and
            build before anything changes.
          </p>
          <ApkFile id={id} label="New APK file" error={errors.file} choose={(next) => {
            setFile(next)
            setTrusted(false)
            edited({})
          }} />
          <ApkTrust id={id} error={errors.trusted} trusted={trusted} change={(on) => { setTrusted(on); edited({ ...errors, trusted: undefined }) }}>
            The file goes to the computer running Workbench. This starts no phone.
          </ApkTrust>
        </fieldset>
        {!busy && <button class="btn apk-submit">Review move <Icon name="right" /></button>}
      </form>
      {plan && (
        <section class="apk-review" aria-labelledby={id + "review"}>
          <h3 id={id + "review"} tabIndex={-1}>Review this move</h3>
          <dl>
            <div><dt>Package</dt><dd>{plan.package}</dd></div>
            <div><dt>Current build</dt><dd>Version {plan.from.version} · {apkSize(plan.from.size)}<small>SHA-256<br />{plan.from.sha256}</small></dd></div>
            <div><dt>New build</dt><dd><strong>Version {plan.to.version}</strong> · {apkSize(plan.to.size)}<small>SHA-256<br />{plan.to.sha256}</small></dd></div>
          </dl>
          {"note" in plan && <Notice kind="warn">{plan.note}</Notice>}
          <h4>{count(moving, "journey")} {blocked ? "on this build" : "will move"}</h4>
          <ul aria-label={blocked ? "Journeys on this build" : "Journeys that will move"}>
            {plan.journeys.map((j) => (
              <li key={j.name}>{j.title}<small>{j.name} · {count(j.steps, "step")}{networkLabel(j) && " · " + networkLabel(j)}</small></li>
            ))}
          </ul>
          {!!staying.length && (
            <>
              <h4>Not included</h4>
              <ul aria-label="Journeys that stay on their build">
                {staying.map((app) => (
                  <li key={app.name}>{app.name}<small>{app.reason} · Version {app.version} · APK {short(app.sha256)}</small></li>
                ))}
              </ul>
            </>
          )}
          {!!plan.unavailable.length && (
            <Notice kind="warn">{plan.unavailable.join(", ")} cannot be read and will not move. Check the registration on the Workbench host.</Notice>
          )}
          {blocked ? (
            <Notice kind="error">
              No journey can move yet. {blocked.map((b) => b.name + ": " + b.reason).join(" ")} Fix this on the Workbench host, then review again.
            </Notice>
          ) : (
            <>
              {running && <Notice kind="warn">A check is running on the current build. Journeys in it that have not started will be blocked if you move now.</Notice>}
              <p class="muted small">
                Steps and names stay the same. Earlier results stay with the APK they tested. The signature is intact, but it
                does not prove who made the app. Moving sends the file again and stops if the APK or a journey differs from
                this review. Nothing runs.
                {plan.journeys.some((j) => j.staging) && " Staging access moves unchanged, and any staging changes need approval for each run."}
              </p>
            </>
          )}
          {!busy && (
            <div class="row wrap">
              {!blocked && <button class="btn primary apk-apply" onClick={() => submit("apply")}>Move {count(moving, "journey")}</button>}
              <button class="link" onClick={() => { setPlan(undefined); setStatus(""); focus.current = 'input[type="file"]' }}>
                {blocked ? "Back" : "Choose another APK"}
              </button>
            </div>
          )}
        </section>
      )}
      <p class="apk-status" role="status">{status}</p>
      {busy && <button class="btn apk-cancel" onClick={cancel}>Cancel</button>}
      {error && <Notice kind="error">{error}</Notice>}
    </div>
  )
}
