import { useEffect, useId, useLayoutEffect, useRef, useState } from "preact/hooks"
import { openingProblem, type ApkInput, type FilesInput } from "../src/android/apk-input.ts"
import type { AndroidPlan } from "../src/android/registry.ts"
import { targetName, type Journey } from "../src/android/spec.ts"
import { stageProblem, type StageProof, type StagingBinding } from "../src/android/staging-spec.ts"
import { setupKey } from "../src/data-selection.ts"
import { key as nameSchema } from "../src/keys.ts"
import { useCleanupReview } from "./android-cleanup.tsx"
import { emulatorName, emulatorOf, MacTrust, onMac, type Emulator } from "./android-emulator.tsx"
import { apkSize, sendApk, Unanswered } from "./apk-upload.ts"
import { Field } from "./phone-editor.tsx"
import { StagingChanges, StagingReview } from "./staging.tsx"
import { api, Icon, Mark, message, Modal, Notice } from "./ui.tsx"
import { runReport } from "./verify-shared.tsx"

const apps = "#runs/android"
const most = { taps: 12, label: 64, hint: 160, actions: 12 }

/** A trusted APK that is not registered. Each request sends the file again. */
export type ApkSource = { file: File; staging?: FilesInput["staging"] }
export type RouteDraft = { by: ApkInput["by"]; goal: string; taps: string; hint: string; name?: string; limit: string; replay: boolean }
const blank: RouteDraft = { by: "label", goal: "", taps: "", hint: "", limit: "6", replay: true }

type Source =
  | { source: Pick<AndroidPlan, "name" | "sha256" | "identity"> }
  | { trusted: true; staging?: ApkSource["staging"] }
type Input = Source & {
  name: string
  label?: string
  id?: string
  hint?: string
  limit: number
  mayTap?: string[]
  replay?: true
  /** Asks for the model set in Workbench. The page never names one. */
  agent?: true
}
type Preview = {
  stamp: string
  source?: string
  size?: number
  package: string
  sha256: string
  version: string
  title: string
  goal: { action: "visible"; label?: string; id?: string }
  mayTap?: string[]
  limit: number
  saveAs: string
  staging?: StagingBinding
  emulator?: Emulator
  hint?: string
  replay?: true
  model?: string
  note: string
}
type Outcome = {
  status: "saved" | "inconclusive" | "cancelled"
  saved: boolean
  reason?: string
  staging?: StageProof
  name?: string
  view?: string
  journey?: Journey
  /** Only for a saved route whose review asked for it. An ID is a started run, never a pass. */
  replay?: { id?: string; error?: string }
}
// Start always sends the input that its preview was made from.
type Reviewed = { input: Input; preview: Preview }
type Errors = Partial<Record<"goal" | "taps" | "hint" | "name" | "limit", string>>

const unprintable = /[\p{Cc}\p{Cs}\u2028\u2029]/u
const tapLines = (text: string) => text.split("\n").map((line) => line.trim().replace(/\s+/g, " ")).filter(Boolean)
function tapProblem(labels: string[]) {
  if (!labels.length) return "List at least one label it may tap."
  if (labels.length > most.taps) return "List at most " + most.taps + " labels."
  if (labels.some((l) => l.length > most.label || unprintable.test(l)))
    return "Use plain text of up to " + most.label + " characters on each line."
  if (new Set(labels).size < labels.length) return "List each label once. It can be tapped only once."
}

function Review({ preview: p, approved, approve }: { preview: Preview; approved: boolean; approve: (on: boolean) => void }) {
  const cleanup = !!p.staging?.policy.cleanup
  return (
    <>
      <div class="apk-review">
        <h3 tabIndex={-1}>Review before anything starts</h3>
        <dl>
          <div><dt>Goal</dt><dd>Reach {targetName(p.goal)}</dd></div>
          <div><dt>Save as</dt><dd>{p.saveAs}<small class="muted">A new journey, unverified until {p.replay ? "its replay passes" : "you run it yourself"}.</small></dd></div>
          {p.replay && <div><dt>Then verify</dt><dd>Replay it once on a fresh offline phone<small class="muted">The report opens in Results, whether it passes or fails.</small></dd></div>}
          <div><dt>App</dt><dd>{p.package} · {p.version}<small class="muted">{p.source ? "From " + p.source : apkSize(p.size!)} · APK SHA-256 {p.sha256}</small></dd></div>
          <div><dt>Phone</dt><dd>{emulatorName(emulatorOf(p))}{onMac(p.emulator) && <small class="muted"><MacTrust /></small>}</dd></div>
          {p.hint && <div><dt>Hint</dt><dd>{p.hint}</dd></div>}
          <div><dt>Limit</dt><dd>Up to {p.limit} {p.limit === 1 ? "action" : "actions"}</dd></div>
          <div>
            <dt>May tap</dt>
            <dd>
              {p.mayTap ? <ul>{p.mayTap.map((label) => <li key={label}>{label}</li>)}</ul> : "Visible controls and Back, while offline"}
            </dd>
          </div>
          {p.model && <div><dt>Model</dt><dd>{p.model}<small class="muted">Chooses controls for this search only. The replay uses no model.</small></dd></div>}
        </dl>
        {p.mayTap && (
          <Notice kind="warn">
            It can tap each listed label once, in any order, even if that signs in, buys something or changes data.{" "}
            {cleanup ? "The existing cleanup below runs afterward." : "No cleanup is registered."}
          </Notice>
        )}
        {p.staging ? <StagingReview staging={p.staging} discovery /> : <p class="muted small">{p.note}</p>}
        {!p.source && (
          <p class="muted small">
            The signature is intact, but it does not prove who made the app. Starting sends the file again, stops if anything
            differs from this review, and runs the app on a private emulator.
          </p>
        )}
      </div>
      {p.staging?.requiresCommit && (
        <div class="stage-approval">
          <ul><StagingChanges name={p.staging.environment} staging={p.staging} /></ul>
          <label class="verify-option">
            <input type="checkbox" data-approval checked={approved} onChange={(e) => approve(e.currentTarget.checked)} />
            <span>
              <b>Allow these taps, staging changes{cleanup && " and the cleanup"} for one search</b>
              <small>Only for this review, {p.stamp.slice(0, 10)}. Every search asks again.</small>
            </span>
          </label>
        </div>
      )}
      {p.model && (
        <div class="stage-approval">
          <label class="verify-option">
            <input type="checkbox" data-approval checked={approved} onChange={(e) => approve(e.currentTarget.checked)} />
            <span>
              <b>Share this search with the model once</b>
              <small>
                Through Pi, it gets the goal, the hint, up to 18 control labels or IDs at a time and the earlier choices.
                Workbench leaves out screenshots and saved sign-ins. Labels can show app data, so use synthetic data only.
              </small>
              <small>Only for this review, {p.stamp.slice(0, 10)}. Every search asks again.</small>
            </span>
          </label>
        </div>
      )}
    </>
  )
}

const titles = { saved: "Route saved", inconclusive: "No route saved", cancelled: "Search cancelled" }
const leftover = (stage?: StageProof) => stage?.cleanup === "unconfirmed" || stage?.cleanup === "pending"

type Done = { name: string; outcome?: Outcome; replay?: true }

function Result({ outcome, name, replay, recovered }: Done & { recovered: boolean }) {
  if (!outcome) return (
    <div class="apk-review">
      <h3 tabIndex={-1}>Result unknown</h3>
      <p>Workbench did not answer, so the search may have finished. Check Apps for the journey <b>{name}</b> {replay
        ? <>and <a href="#runs">Results</a> for its replay</> : "or an outstanding cleanup"} before trying again.</p>
    </div>
  )
  if (outcome.replay) return (
    <div class="apk-review">
      <h3 tabIndex={-1}>{outcome.replay.id ? "Replay started" : "Route saved, not verified"}</h3>
      {outcome.replay.id
        ? <p><b>{name}</b> is saved and running on a fresh phone. Its report shows whether it passes.</p>
        : <>
            <p>No replay was confirmed. {outcome.replay.error}</p>
            <p>Your route is kept. Review the steps in <b>{name}</b>, then run it from there.</p>
          </>}
    </div>
  )
  const { status, saved, reason, staging } = outcome
  const problem = staging && stageProblem(staging)
  return (
    <div class="apk-review">
      <h3 tabIndex={-1} autoFocus>{titles[saved ? "saved" : status === "cancelled" ? status : "inconclusive"]}</h3>
      {reason && reason !== problem && <p>{reason}</p>}
      {saved && <p>Review the steps in <b>{name}</b>, then run the saved journey on a fresh phone to verify it.</p>}
      {!saved && status === "cancelled" && <p>Nothing was saved.</p>}
      {problem && <p>{problem}</p>}
      {staging && (problem || leftover(staging)) && <p class="muted small">Run ID · {staging.run}</p>}
      {staging?.cleanup === "verified" && <p class="muted">Cleanup was confirmed on the backend.</p>}
      {recovered ? <p role="status">Cleanup is now confirmed on the backend. The search was not repeated.</p> : leftover(staging) && (
        <Notice kind="warn">
          <b>Test data may remain on {staging!.environment}.</b> Review the cleanup for this search before another run.
          {saved && <p><a href={apps + "/" + name}>Review the saved journey</a></p>}
        </Notice>
      )}
    </div>
  )
}

/**
 * Finds a route to one screen and saves it as a new journey. The host can then
 * replay an offline one, and this opens that report. A search is never a pass.
 * onClose gets true if a search was stopped without an answer, and the entered
 * fields for a caller that can open it again.
 */
export function FindRoute({ phone, draft = blank, onClose }: {
  phone: AndroidPlan | ApkSource
  draft?: RouteDraft
  onClose: (stopped: boolean, draft: RouteDraft) => void
}) {
  const file = "file" in phone ? phone.file : undefined
  const id = useId()
  const [by, setBy] = useState(draft.by)
  const [goal, setGoal] = useState(draft.goal)
  const [taps, setTaps] = useState(draft.taps)
  const [hint, setHint] = useState(draft.hint)
  const [ownName, setName] = useState(draft.name)
  const [limit, setLimit] = useState(draft.limit)
  const [replay, setReplay] = useState(draft.replay)
  // Chosen again for every review, so it is never part of a draft.
  const [agent, setAgent] = useState(false)
  const [errors, setErrors] = useState<Errors>({})
  const [error, setError] = useState("")
  const [busy, setBusy] = useState<"plan" | "start">()
  const [reviewed, setReviewed] = useState<Reviewed>()
  // Holds the review itself, so an equal later review never inherits it.
  const [approved, setApproved] = useState<Reviewed>()
  const [done, setDone] = useState<Done>()
  const cleanup = useCleanupReview()
  const request = useRef<AbortController>()
  const body = useRef<HTMLDivElement>(null)
  const problem = useRef<HTMLDivElement>(null)
  const focus = useRef("")
  const name = ownName ?? (goal.trim() ? setupKey("Find " + goal, "find") : "")
  const allowed = !(reviewed?.preview.staging?.requiresCommit || reviewed?.preview.model) || approved === reviewed

  useEffect(() => () => request.current?.abort(), [])
  useLayoutEffect(() => {
    if (!focus.current) return
    // A new view starts at its top. The browser can leave it under the sticky title.
    const top = focus.current === "h3" || focus.current === "input"
    if (top) body.current!.closest("dialog")!.scrollTop = 0
    body.current!.querySelector<HTMLElement>(focus.current)?.focus({ preventScroll: top })
    focus.current = ""
  })
  useEffect(() => { if (error) problem.current?.scrollIntoView({ block: "nearest" }) }, [error])

  function edited(field: keyof Errors) {
    // The suggested name follows the goal.
    setErrors({ ...errors, [field]: undefined, ...(field === "goal" && ownName === undefined && { name: undefined }) })
    setError("")
  }
  function edit(reason = "") {
    setReviewed(undefined)
    setApproved(undefined)
    setAgent(false)
    setDone(undefined)
    setError(reason)
    focus.current = reason ? "form .primary" : "input"
  }
  /** One request at a time. Undefined if it was dismissed. */
  async function send<T>(step: "plan" | "start", payload: object) {
    const ctrl = (request.current = new AbortController())
    setBusy(step)
    setError("")
    try {
      // A rebuilt file fails before anything is sent, so the result is never in doubt.
      await file?.slice(0, 1).arrayBuffer().catch(() => {
        throw new Error("The APK file changed or moved. Close this window and choose it again.")
      })
      const value = await (file
        ? sendApk<T>("discovery/" + step, file, payload, ctrl.signal, true)
        : api<T>("android/discovery/" + step, payload, ctrl.signal))
      return ctrl.signal.aborted ? undefined : { value }
    } catch (failure) {
      return ctrl.signal.aborted ? undefined : { failure }
    } finally {
      if (!ctrl.signal.aborted) {
        request.current = undefined
        setBusy(undefined)
      }
    }
  }
  async function plan() {
    if (request.current) return
    const found: Errors = {}
    const mayTap = phone.staging && tapLines(taps)
    const steps = Number(limit)
    found.goal = openingProblem({ by, value: goal })
    if (mayTap) found.taps = tapProblem(mayTap)
    if (hint.trim().length > most.hint || unprintable.test(hint.trim())) found.hint = "Use one line of up to " + most.hint + " characters."
    if (!nameSchema.safeParse(name).success)
      found.name = "Start with a lowercase letter. Use up to 48 lowercase letters, digits and hyphens."
    else if ("name" in phone && name === phone.name) found.name = "Choose a new name. The current journey stays as it is."
    if (!/^\d+$/.test(limit.trim()) || steps < 1 || steps > most.actions) found.limit = "Use 1 to " + most.actions + "."
    setErrors(found)
    if (Object.values(found).some(Boolean)) {
      focus.current = '[aria-invalid="true"]'
      return
    }
    const input: Input = {
      ...("file" in phone
        ? { trusted: true, ...(phone.staging && { staging: phone.staging }) }
        : { source: { name: phone.name, sha256: phone.sha256, identity: phone.identity } }),
      name, [by]: goal.trim(), limit: steps,
      ...(hint.trim() && { hint: hint.trim() }), ...(mayTap && { mayTap }),
      ...(!phone.staging && replay && { replay }),
      ...(!phone.staging && agent && { agent }),
    }
    const answer = await send<Preview>("plan", input)
    if (!answer) return
    if (!answer.value) return edit(message(answer.failure))
    setReviewed({ input, preview: answer.value })
    focus.current = "h3"
  }
  async function start() {
    if (!reviewed || !allowed || request.current) return
    const { input, preview } = reviewed
    const allow = approved === reviewed && (preview.model ? { allowModel: true } : { allowCommit: true })
    // Used up by this start, whatever comes of it.
    setApproved(undefined)
    focus.current = "h3"
    const answer = await send<Outcome>("start", { input, expect: preview.stamp, ...allow })
    if (!answer) return
    const { value, failure } = answer
    // Only a readable refusal is known to have ended. See Apps for the rest.
    if (!value && !(failure instanceof Unanswered || failure instanceof TypeError || failure instanceof SyntaxError)) return edit(message(failure))
    setReviewed(undefined)
    setDone({ name: value?.name ?? preview.saveAs, outcome: value, replay: input.replay })
    focus.current = "h3"
    if (value?.replay?.id) location.hash = runReport(value.replay.id)
  }
  function close() {
    request.current?.abort()
    onClose(busy === "start", { by, goal, taps, hint, name: ownName, limit, replay })
  }

  // Replace the search dialog during review. Never stack two modal scrollers.
  if (cleanup.dialog) return cleanup.dialog
  const searching = busy === "start" && reviewed
  const stage = done?.outcome?.staging
  const recovered = !!stage && cleanup.done.includes(stage.run)
  const recovery = stage && leftover(stage) && !recovered ? stage.run : undefined
  return (
    <Modal title="Find a route" onClose={close}>
      <div ref={body}>
        {searching ? (
          <div class="modal-body phone-find">
            <div class="apk-review">
              <h3 tabIndex={-1} class="phone-tally"><Mark value="running" decorative /> Looking for {targetName(searching.preview.goal)}</h3>
              <p>This usually takes 1 to 3 minutes on a fresh emulator. Keep this window open. Closing it stops the search.{searching.preview.replay && " When a route is saved, its replay opens in Results."}</p>
            </div>
            <div class="footer"><button class="btn" onClick={close}><Icon name="stop" /> Stop search</button></div>
          </div>
        ) : done ? (
          <div class="modal-body phone-find">
            <Result {...done} recovered={recovered} />
            <div class="footer">
              {(!done.outcome || recovery) && <a class={recovery ? "btn" : "btn primary"} href={apps} onClick={file && close}>Open Apps</a>}
              {recovery ? <button class="btn primary" aria-haspopup="dialog" onClick={() => cleanup.open(recovery)}>Review cleanup</button>
                : done.outcome && (done.outcome.replay?.id
                  ? <a class="btn primary" href={runReport(done.outcome.replay.id)}>Open report <Icon name="right" /></a>
                  : done.outcome.saved
                  ? <a class="btn primary" href={apps + "/" + done.name}>Review saved journey <Icon name="right" /></a>
                  : <button class="btn primary" onClick={() => edit()}>Change search</button>)}
            </div>
          </div>
        ) : reviewed ? (
          <div class="modal-body phone-find">
            <Review preview={reviewed.preview} approved={approved === reviewed} approve={(on) => setApproved(on ? reviewed : undefined)} />
            <div class="footer">
              {!allowed && <span class="muted">Approve at the end of this review.</span>}
              <button class="btn ghost" onClick={() => edit()}>Change</button>
              <button class="btn primary" disabled={!allowed} onClick={start}><Icon name="find" /> {reviewed.preview.replay ? "Find and verify" : "Find and save"}</button>
            </div>
          </div>
        ) : (
          <form class="modal-body phone-find" noValidate aria-label="Route to find" onSubmit={(e) => { e.preventDefault(); void plan() }}>
            <fieldset disabled={!!busy}>
              <p class="muted">
                {phone.staging
                  ? "Choose a goal on a native Android screen. Workbench can tap the listed labels in both the app and its WebView. Use synthetic data only."
                  : "Taps through the offline app, then saves the steps as a new journey. " +
                    (agent ? "The app gets no web access." : "No web access or model is used.")}
              </p>
              <div class="phone-fields">
                <Field label={by === "label" ? "Text to reach" : "Resource ID to reach"} value={goal} error={errors.goal}
                  change={(v) => { setGoal(v); edited("goal") }}
                  help={by === "label" ? "One whole line, exactly as the app shows it." : "The name alone, such as order_list."} />
                <label>
                  Find by
                  <select value={by} onChange={(e) => { setBy(e.currentTarget.value as ApkInput["by"]); edited("goal") }}>
                    <option value="label">Visible text</option>
                    <option value="id">Resource ID</option>
                  </select>
                </label>
              </div>
              {phone.staging && (
                <div class="phone-field">
                  <label for={id + "taps"}>Labels it may tap</label>
                  <textarea id={id + "taps"} rows={Math.max(3, taps.split("\n", most.taps).length)} value={taps} autoComplete="off" autoCapitalize="none" spellcheck={false}
                    aria-invalid={!!errors.taps || undefined} aria-describedby={(errors.taps ? id + "taps-error " : "") + id + "taps-help"}
                    onInput={(e) => { setTaps(e.currentTarget.value); edited("taps") }} />
                  {errors.taps && <p class="phone-error" id={id + "taps-error"}>{errors.taps}</p>}
                  <p class="muted small" id={id + "taps-help"}>One exact visible label per line, up to {most.taps}.</p>
                </div>
              )}
              <Field label="Hint" optional value={hint} error={errors.hint} change={(v) => { setHint(v); edited("hint") }}
                help="Words from screens on the way, such as Account." />
              <div class="phone-fields phone-limits">
                <Field label="New journey name" value={name} error={errors.name} change={(v) => { setName(v); edited("name") }} />
                <Field label="Action limit" value={limit} inputMode="numeric" error={errors.limit}
                  change={(v) => { setLimit(v); edited("limit") }} />
              </div>
              {!phone.staging && (
                <>
                  <label class="verify-option">
                    <input type="checkbox" checked={replay} onChange={(e) => { setReplay(e.currentTarget.checked); setError("") }} />
                    <span>
                      <b>Verify the route on a fresh phone</b>
                      <small>Replays the saved steps once, offline. Clear this to save the route without running it.</small>
                    </span>
                  </label>
                  <label class="verify-option">
                    <input type="checkbox" checked={agent} onChange={(e) => { setAgent(e.currentTarget.checked); setError("") }} />
                    <span>
                      <b>Let a model choose the controls</b>
                      <small>Uses the Execution model or Runner default set in Models. Synthetic data only. Nothing is sent before you approve the review.</small>
                    </span>
                  </label>
                </>
              )}
            </fieldset>
            <div ref={problem}>{error && <Notice kind="error">{error}</Notice>}</div>
            <div class="footer">
              <button class="btn primary" disabled={!!busy}>{busy ? "Preparing review…" : "Review search"}</button>
            </div>
          </form>
        )}
      </div>
    </Modal>
  )
}
