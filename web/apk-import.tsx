import type { ComponentChildren } from "preact"
import { useEffect, useId, useLayoutEffect, useRef, useState } from "preact/hooks"
import {
  apkHeader, apkLimit, journeyLimit, openingProblem, policyLimit, readJourney, readPolicy,
  type ApkInput, type ApkReview, type FilesInput,
} from "../src/android/apk-input.ts"
import { exactAction, reviewNotes } from "../src/android/journey-edit.ts"
import { isWebStep } from "../src/android/spec.ts"
import { setupKey } from "../src/data-selection.ts"
import { key as nameSchema } from "../src/keys.ts"
import type { Environment } from "../src/model.ts"
import { Field } from "./phone-editor.tsx"
import { StagingReview } from "./staging.tsx"
import { api, Icon, message, Notice } from "./ui.tsx"

type Step = "review" | "save"
type Errors = Partial<Record<"file" | "value" | "journey" | "policy" | "environment" | "name" | "trusted", string>>

/** No readable answer arrived. The host may or may not have finished. */
export class Unanswered extends Error {}

/** Set inBody for details that are too large or private for a header. They go in front of the file. */
export async function sendApk<T>(step: string, file: File, input: object, signal: AbortSignal, inBody = false) {
  const text = JSON.stringify(input)
  const details = new TextEncoder().encode(text)
  const res = await fetch("/api/android/import/" + step, {
    method: "POST",
    signal,
    body: inBody ? new Blob([details, file]) : file,
    headers: {
      "Content-Type": "application/octet-stream",
      "X-QA-Key": document.querySelector<HTMLMetaElement>('meta[name="qa-key"]')!.content,
      [apkHeader]: inBody ? String(details.length) : encodeURIComponent(text),
    },
  }).catch(() => {
    throw new Unanswered("The APK could not be sent. If the file changed or moved, choose it again.")
  })
  const data = await res.json().catch(() => {
    throw new Unanswered("The answer from Workbench was interrupted. Try again.")
  })
  if (!res.ok) throw new Error(data.error || "Request failed.")
  return data as T
}

export const apkSize = (size: number) => Math.max(0.1, size / 1024 ** 2).toFixed(1) + " MB"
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
  return (
    <div class="phone-field">
      <label class="checkbox">
        <input type="checkbox" checked={trusted} aria-invalid={!!error || undefined}
          aria-describedby={(error ? id + "trusted " : "") + id + "where"}
          onChange={(e) => change(e.currentTarget.checked)} />
        I trust this build and where it came from
      </label>
      {error && <p class="phone-error" id={id + "trusted"}>{error}</p>}
      <p class="muted small" id={id + "where"}>{children}</p>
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

/** Add one app from an APK on this device. It only appears if the server allows it. */
export function ApkImport({ refresh }: { refresh: () => void }) {
  const id = useId()
  const [file, setFile] = useState<File>()
  const [by, setBy] = useState<ApkInput["by"]>("label")
  const [value, setValue] = useState("")
  const [files, setFiles] = useState(false)
  const [journey, setJourney] = useState<File>()
  const [policy, setPolicy] = useState<File>()
  const [environment, setEnvironment] = useState("")
  // A new key is the only way to empty a file input.
  const [policyKey, setPolicyKey] = useState(0)
  const [ownName, setName] = useState<string>()
  const [trusted, setTrusted] = useState(false)
  const [review, setReview] = useState<ApkReview>()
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
    if (!journey) found.journey = "Choose a journey file."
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
    const problem = files ? undefined : openingProblem({ by, value })
    if (problem) found.value = problem
    if (files) setBusy(step)
    const contents = files ? await readFiles(found) : undefined
    if (ctrl.signal.aborted) return
    if (!nameSchema.safeParse(name).success)
      found.name = "Start with a lowercase letter. Use up to 48 lowercase letters, digits and hyphens."
    if (!trusted) found.trusted = untrusted
    if (!file || Object.keys(found).length) {
      setBusy(undefined)
      setReview(undefined)
      return invalid(found)
    }

    setBusy(step)
    setErrors({})
    setError("")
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
    <div class="apk-import" ref={area}>
      <form hidden={!!review} noValidate aria-label="Add an app from an APK" onSubmit={(e) => { e.preventDefault(); void submit("review") }}>
        <fieldset disabled={!!busy}>
          <p>Choose a signed APK and {files ? "its journey file" : "something its opening screen should show"}. This starts no phone.</p>
          <ApkFile id={id} error={errors.file} choose={(next) => {
            setFile(next)
            // Trust belongs to one build, not to the next file chosen.
            setTrusted(false)
            edited("file")
          }} />
          {!files && <div class="phone-fields">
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
          <label class="checkbox apk-files">
            <input type="checkbox" checked={files} onChange={(e) => {
              setFiles(e.currentTarget.checked)
              // The file inputs leave the page, so their files go too.
              setJourney(undefined)
              dropPolicy()
              setErrors({ ...errors, value: undefined, journey: undefined, policy: undefined, environment: undefined })
              setError("")
              setStatus("")
            }} />
            Use a journey file
          </label>
          {files && (
            <>
              <FileField id={id + "journey"} label="Journey file" accept=".json,application/json" error={errors.journey}
                choose={(next) => { setJourney(next); edited("journey") }}>
                The JSON steps for this app. Its package must match the APK.
              </FileField>
              <FileField key={policyKey} id={id + "policy"} label="Staging file (optional)" accept=".json,application/json" error={errors.policy}
                choose={(next) => { if (next) setPolicy(next); else dropPolicy(); edited("policy") }}>
                Lists the only requests the app may make. Without it the journey runs offline.
              </FileField>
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
          <Field label="Short name" value={name} error={errors.name} change={(v) => { setName(v); edited("name") }}
            help="Used in links and by the CLI. It cannot replace an existing journey." />
          <ApkTrust id={id} error={errors.trusted} trusted={trusted} change={(on) => { setTrusted(on); edited("trusted") }}>
            The file goes to the computer running Workbench. Screenshots from later runs stay with the reports there.
          </ApkTrust>
        </fieldset>
        {!busy && <button class="btn primary apk-submit">Review app <Icon name="right" /></button>}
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
  )
}
