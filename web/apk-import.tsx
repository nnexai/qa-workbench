import type { ComponentChildren } from "preact"
import { useContext, useEffect, useId, useLayoutEffect, useRef, useState } from "preact/hooks"
import {
  apkLimit, journeyLimit, openingProblem, policyLimit, readJourney, readPolicy,
  type ApkInput, type ApkReview, type FilesInput,
} from "../src/android/apk-input.ts"
import { exactAction, reviewNotes } from "../src/android/journey-edit.ts"
import { isWebStep } from "../src/android/spec.ts"
import { deviceOrigin } from "../src/android/staging-spec.ts"
import { setupKey } from "../src/data-selection.ts"
import { key as nameSchema } from "../src/keys.ts"
import type { Environment } from "../src/model.ts"
import { FindRoute, type ApkSource, type RouteDraft } from "./android-discover.tsx"
import { emulatorName, Host, onMac } from "./android-emulator.tsx"
import { apkSize, sendApk } from "./apk-upload.ts"
import { Field } from "./phone-editor.tsx"
import { StagingReview } from "./staging.tsx"
import { api, Icon, message, Notice } from "./ui.tsx"

export { apkSize, sendApk, Unanswered } from "./apk-upload.ts"

type Step = "review" | "save"
type First = "opening" | "route" | "files"
type Errors = Partial<Record<"file" | "value" | "journey" | "policy" | "environment" | "name" | "trusted", string>>

export const apkProblem = (file?: File) =>
  !file ? "Choose an APK file." : !file.size || file.size > apkLimit ? "Choose one APK file of at most 160 MiB." : undefined
export const untrusted = "Confirm that you trust this build before it is sent."

type FileProps = { id: string; label: string; error?: string; choose: (file?: File) => void }
export const ApkFile = ({ label = "APK file", ...props }: Omit<FileProps, "label"> & { label?: string }) => (
  <FileField {...props} label={label} accept=".apk,application/vnd.android.package-archive">
    One standalone build of up to 160 MiB. Split APKs and app bundles do not work.
  </FileField>
)

function FileField({ id, label, accept, error, choose, children }: FileProps & { accept: string; children: ComponentChildren }) {
  const last = useRef<File>()
  function picked(input: HTMLInputElement) {
    const next = input.files?.[0]
    if (next !== last.current) choose((last.current = next))
  }
  return (
    <div class="phone-field">
      <label for={id + "input"}>{label}</label>
      <input
        id={id + "input"} type="file" accept={accept}
        aria-invalid={!!error || undefined}
        aria-describedby={(error ? id + "file " : "") + id + "help"}
        onChange={(e) => picked(e.currentTarget)}
        // Chrome reports a rebuilt file at the same path as cancelled.
        onCancel={(e) => picked(e.currentTarget)}
      />
      {error && <p class="phone-error" id={id + "file"}>{error}</p>}
      <p class="muted small" id={id + "help"}>{children}</p>
    </div>
  )
}

/** Read again for each review and save, so an edit since then is never missed. */
async function fileText(file: File, limit: number) {
  if (file.size > limit) throw new Error("Choose a file of at most " + limit / 1024 + " KiB.")
  const bytes = await file.arrayBuffer().catch(() => {
    throw new Error("The file could not be read. If it changed or moved, choose it again.")
  })
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes)
  } catch {
    throw new Error("This is not a UTF-8 text file.")
  }
}

const examplePolicy = JSON.stringify({
  format: "qa.android.staging/v1", routes: [{ method: "GET", path: "/catalog" }],
}, null, 2) + "\n"

function StagingHelp() {
  return (
    <details class="apk-stage-help">
      <summary>How do I connect a staging build?</summary>
      <p>Point the test build at <code>{deviceOrigin(0)}</code>. Workbench forwards approved requests to the environment you choose.
        For WebView controls, use a debuggable APK with WebView debugging enabled.</p>
      <p><a download="staging.json" href={"data:application/json," + encodeURIComponent(examplePolicy)}>Download an example staging file</a>.
        It allows one <code>GET /catalog</code>. Edit the JSON to list each request your app needs.</p>
      <p>Use test data only. Changes require a cleanup endpoint, a check that it worked and your approval for each run.</p>
    </details>
  )
}

/** Only the names of websites that are already set up. The host checks the choice. */
function EnvironmentField({ value, error, change }: { value: string; error?: string; change: (name: string) => void }) {
  const id = useId()
  const [sites, setSites] = useState<string[]>()
  const [failed, setFailed] = useState("")
  useEffect(() => {
    const ctrl = new AbortController()
    api<{ environments: Environment[] }>("catalog", undefined, ctrl.signal)
      .then(({ environments }) => setSites(environments.filter((e) => !e.builtin && !e.localOnly).map((e) => e.name)))
      .catch((e) => { if (!ctrl.signal.aborted) setFailed(message(e)) })
    return () => ctrl.abort()
  }, [])
  return (
    <div class="phone-field">
      <label for={id}>Environment</label>
      <select id={id} value={value} aria-invalid={!!error || undefined}
        aria-describedby={(error ? id + "error " : "") + id + "help"} onChange={(e) => change(e.currentTarget.value)}>
        <option value="">{sites || failed ? "Choose an environment" : "Loading environments…"}</option>
        {sites?.map((name) => <option key={name} value={name}>{name}</option>)}
      </select>
      {error && <p class="phone-error" id={id + "error"}>{error}</p>}
      <p class="muted small" id={id + "help"}>
        {failed || (sites && !sites.length
          ? <>No website is set up yet. <a href="#environments">Add an environment</a> first.</>
          : "Its existing permissions must cover every request in the staging file. Nothing in its setup changes.")}
      </p>
    </div>
  )
}

export function ApkTrust({ id, error, trusted, change, children }: {
  id: string; error?: string; trusted: boolean; change: (trusted: boolean) => void; children: ComponentChildren
}) {
  const host = useContext(Host)
  return (
    <div class="phone-field">
      <label class="checkbox">
        <input type="checkbox" checked={trusted} aria-invalid={!!error || undefined}
          aria-describedby={(error ? id + "trusted " : "") + id + "where"}
          onChange={(e) => change(e.currentTarget.checked)} />
        I trust this build and where it came from
      </label>
      {error && <p class="phone-error" id={id + "trusted"}>{error}</p>}
      <p class="muted small" id={id + "where"}>
        {children}
        {onMac(host.id) && " Its SDK tools read the APK during review. Native libraries must include arm64-v8a."}
      </p>
    </div>
  )
}

const JourneyReview = ({ review: { journey, staging } }: { review: ApkReview }) => {
  const notes = reviewNotes(journey)
  return (
    <>
      <h4>Steps</h4>
      <ol>
        {journey.steps.map((step, i) => (
          <li key={i}>
            {exactAction(step)}
            {step.title && <small>Shown as {step.title}</small>}
            {"timeoutMs" in step && step.timeoutMs !== undefined && <small>Waits up to {step.timeoutMs / 1000} seconds</small>}
          </li>
        ))}
      </ol>
      {!!notes.length && <Notice kind="warn"><b>Worth checking</b>{notes.map((note) => <p key={note}>{note}</p>)}</Notice>}
      {staging && <StagingReview staging={staging} />}
    </>
  )
}

/**
 * Add one app from an APK on this device. It only appears if the server allows it.
 * hold pauses refreshes of the page, which could replace this form during a search.
 */
export function ApkImport({ refresh, hold }: { refresh: () => void; hold: (on: boolean) => void }) {
  const host = useContext(Host)
  const id = useId()
  const [file, setFile] = useState<File>()
  const [by, setBy] = useState<ApkInput["by"]>("label")
  const [value, setValue] = useState("")
  const [first, setFirst] = useState<First>("opening")
  const files = first === "files"
  const [journey, setJourney] = useState<File>()
  const [policy, setPolicy] = useState<File>()
  const [environment, setEnvironment] = useState("")
  // A new key is the only way to empty a file input.
  const [policyKey, setPolicyKey] = useState(0)
  const [ownName, setName] = useState<string>()
  const [trusted, setTrusted] = useState(false)
  const [review, setReview] = useState<ApkReview>()
  const [source, setSource] = useState<ApkSource>()
  const [draft, setDraft] = useState<RouteDraft>()
  const [busy, setBusy] = useState<Step>()
  const [errors, setErrors] = useState<Errors>({})
  const [error, setError] = useState("")
  const [status, setStatus] = useState("")
  const request = useRef<AbortController>()
  const area = useRef<HTMLDivElement>(null)
  const focus = useRef("")
  // Only a suggestion in this form. The file name is never sent.
  const name = ownName ?? (file ? setupKey(file.name.replace(/\.apk$/i, ""), "app") : "")

  useEffect(() => () => request.current?.abort(), [])
  useLayoutEffect(() => {
    if (!focus.current) return
    area.current!.querySelector<HTMLElement>(focus.current)?.focus()
    focus.current = ""
  })

  function edited(field: keyof Errors) {
    setErrors({ ...errors, [field]: undefined })
    setError("")
    setStatus("")
  }
  function invalid(found: Errors) {
    setErrors(found)
    setError("Check the highlighted " + (Object.keys(found).length === 1 ? "field." : "fields."))
    focus.current = '[aria-invalid="true"]'
  }
  function dropPolicy() {
    setPolicy(undefined)
    setEnvironment("")
    setPolicyKey(policyKey + 1)
  }
  // The host repeats all of these checks on the same text.
  async function readFiles(found: Errors): Promise<Pick<FilesInput, "journey" | "staging">> {
    const read = async (field: "journey" | "policy", file: File, limit: number) =>
      fileText(file, limit).catch((e) => { found[field] = message(e) })
    if (files && !journey) found.journey = "Choose a journey file."
    const text = journey && await read("journey", journey, journeyLimit)
    const parsed = typeof text === "string" ? readJourney(text) : undefined
    if (parsed?.problem) found.journey = parsed.problem
    if (!policy) {
      if (parsed?.value?.steps.some(isWebStep))
        found.policy = "This journey has WebView steps. Choose the staging file that lists their pages."
      return { journey: text ?? "" }
    }
    const access = await read("policy", policy, policyLimit)
    const problem = typeof access === "string" ? readPolicy(access).problem : undefined
    if (problem) found.policy = problem
    if (!environment) found.environment = "Choose the environment this staging file is for."
    return { journey: text ?? "", staging: { environment, policy: access ?? "" } }
  }
  async function submit(step: Step) {
    if (busy) return
    const ctrl = (request.current = new AbortController())
    const found: Errors = {}
    const unusable = apkProblem(file)
    if (unusable) found.file = unusable
    const problem = first === "opening" ? openingProblem({ by, value }) : undefined
    if (problem) found.value = problem
    if (first !== "opening") setBusy(step)
    const contents = first === "opening" ? undefined : await readFiles(found)
    if (ctrl.signal.aborted) return
    // A route gets its name beside its goal.
    if (first !== "route" && !nameSchema.safeParse(name).success)
      found.name = "Start with a lowercase letter. Use up to 48 lowercase letters, digits and hyphens."
    if (!trusted) found.trusted = untrusted
    if (!file || Object.keys(found).length) {
      setBusy(undefined)
      setReview(undefined)
      return invalid(found)
    }

    setErrors({})
    setError("")
    if (first === "route") {
      setBusy(undefined)
      setStatus("")
      hold(true)
      return setSource({ file, staging: contents?.staging })
    }
    setBusy(step)
    setStatus(step === "review" ? "Sending the APK and reading its details…" : "Sending the APK again and saving…")
    focus.current = ".apk-cancel"
    try {
      const input: ApkInput | FilesInput = contents
        ? { name, trusted: true, ...contents }
        : { name, by, value: value.trim(), trusted: true }
      const result = await sendApk<ApkReview>(
        contents ? step + "-files" : step, file, step === "save" ? { ...input, expect: review!.expect } : input, ctrl.signal, !!contents)
      if (ctrl.signal.aborted) return
      setStatus("")
      if (step === "save") {
        location.hash = "#runs/android/" + result.name
        return
      }
      setReview(result)
      focus.current = ".apk-review h3"
    } catch (e) {
      if (ctrl.signal.aborted) return
      setStatus("")
      setReview(undefined)
      focus.current = ".apk-submit"
      if (/name is taken/.test(message(e))) invalid({ name: message(e) })
      else setError(message(e))
    } finally {
      if (!ctrl.signal.aborted) setBusy(undefined)
    }
  }
  function cancel() {
    request.current?.abort()
    setBusy(undefined)
    setStatus(busy === "review" ? "Cancelled. Nothing was saved." : "Cancelled. If saving had already finished, the app is listed on this page.")
    focus.current = busy === "review" ? ".apk-submit" : ".apk-save"
    refresh()
  }

  return (
    <>
      <div class="apk-import" ref={area}>
        <form hidden={!!review} noValidate aria-label="Add an app from an APK" onSubmit={(e) => { e.preventDefault(); void submit("review") }}>
          <fieldset disabled={!!busy}>
            <p>
              {first === "route"
                ? "Choose a signed APK, then the screen to reach. A phone starts only after you approve the search."
                : <>Choose a signed APK and {files ? "its journey file" : "something its opening screen should show"}. This starts no phone.</>}
            </p>
            <ApkFile id={id} error={errors.file} choose={(next) => {
              setFile(next)
              // Trust belongs to one build, not to the next file chosen.
              setTrusted(false)
              setDraft(undefined)
              edited("file")
            }} />
            <div class="phone-field">
              <label for={id + "first"}>First test</label>
              <select id={id + "first"} value={first} onChange={(e) => {
                const next = e.currentTarget.value as First
                setFirst(next)
                // A file input that leaves the page takes its file with it.
                setJourney(undefined)
                if (next === "opening") dropPolicy()
                setErrors({ file: errors.file, trusted: errors.trusted })
                setError("")
                setStatus("")
              }}>
                <option value="opening">Check the opening screen</option>
                <option value="route">Find a route</option>
                <option value="files">Use a journey file</option>
              </select>
            </div>
            {first === "opening" && <div class="phone-fields">
              <label>
                Find by
                <select value={by} onChange={(e) => { setBy(e.currentTarget.value as ApkInput["by"]); edited("value") }}>
                  <option value="label">Visible label</option>
                  <option value="id">Resource ID</option>
                </select>
              </label>
              <Field label={by === "label" ? "Exact label" : "Resource ID"} value={value} error={errors.value}
                change={(v) => { setValue(v); edited("value") }}
                help={by === "label" ? "One whole line from the opening screen. Capital letters matter." : "Use the name alone, such as start_button."} />
            </div>}
            {files && (
              <FileField id={id + "journey"} label="Journey file" accept=".json,application/json" error={errors.journey}
                choose={(next) => { setJourney(next); edited("journey") }}>
                The JSON steps for this app. Its package must match the APK.
              </FileField>
            )}
            {first !== "opening" && (
              <>
                <FileField key={policyKey} id={id + "policy"} label="Staging file (optional)" accept=".json,application/json" error={errors.policy}
                  choose={(next) => { if (next) setPolicy(next); else dropPolicy(); edited("policy") }}>
                  Lists the only requests the app may make. Without it the journey runs offline.
                </FileField>
                <StagingHelp />
                {policy && (
                  <>
                    <button type="button" class="link small apk-drop" onClick={() => {
                      dropPolicy()
                      setErrors({ ...errors, policy: undefined, environment: undefined })
                      focus.current = 'input[id$="policyinput"]'
                    }}>Remove staging file</button>
                    <EnvironmentField value={environment} error={errors.environment}
                      change={(name) => { setEnvironment(name); edited("environment") }} />
                  </>
                )}
              </>
            )}
            {first !== "route" && <Field label="Short name" value={name} error={errors.name} change={(v) => { setName(v); edited("name") }}
              help="Used in links and by the CLI. It cannot replace an existing journey." />}
            <ApkTrust id={id} error={errors.trusted} trusted={trusted} change={(on) => { setTrusted(on); edited("trusted") }}>
              {first === "route"
                ? "The file goes to the computer running Workbench. After your approval, the app runs there on a private emulator."
                : "The file goes to the computer running Workbench. Screenshots from later runs stay with the reports there."}
            </ApkTrust>
          </fieldset>
          {!busy && <button class="btn primary apk-submit">{first === "route" ? "Choose a goal" : "Review app"} <Icon name="right" /></button>}
        </form>
        {review && (
          <section class="apk-review" aria-labelledby={id + "review"}>
            <h3 id={id + "review"} tabIndex={-1}>Review this app</h3>
            <dl>
              <div><dt>Package</dt><dd>{review.journey.package}</dd></div>
              <div><dt>Version</dt><dd>{review.version}</dd></div>
              <div><dt>Size</dt><dd>{apkSize(review.size)}</dd></div>
              {files
                ? <div><dt>Journey</dt><dd>{review.journey.title}</dd></div>
                : <div><dt>Opening check</dt><dd>{exactAction(review.journey.steps[0]!)}</dd></div>}
              {host.id !== "unsupported" && <div><dt>Phone</dt><dd>{emulatorName(host.id)}</dd></div>}
              <div><dt>Short name</dt><dd>{review.name}</dd></div>
              <div><dt>APK SHA-256</dt><dd>{review.sha256}</dd></div>
              {files && !review.staging && <div><dt>Network</dt><dd>Offline</dd></div>}
            </dl>
            {files && <JourneyReview review={review} />}
            <p class="muted small">
              The signature is intact, but it does not prove who made the app. Saving sends the file again and stops if
              anything differs from this review. Workbench keeps a private copy and starts no phone.
              {review.staging?.requiresCommit && " Saving does not approve any staging change. Every run asks for that."}
            </p>
            {!busy && (
              <div class="row wrap">
                <button class="btn primary apk-save" onClick={() => submit("save")}><Icon name="save" /> Save app</button>
                <button class="link" onClick={() => { setReview(undefined); setStatus(""); focus.current = "input" }}>Change details</button>
              </div>
            )}
          </section>
        )}
        <p class="apk-status" role="status">{status}</p>
        {busy && <button class="btn apk-cancel" onClick={cancel}>Cancel</button>}
        {error && <Notice kind="error">{error}</Notice>}
      </div>
      {source && <FindRoute phone={source} draft={draft} onClose={(stopped, kept) => {
        setSource(undefined)
        setDraft(kept)
        if (stopped) setStatus("The route search was stopped before its result arrived. Check this page for a saved journey or an outstanding cleanup before trying again.")
        focus.current = ".apk-submit"
        hold(false)
        refresh()
      }} />}
    </>
  )
}
