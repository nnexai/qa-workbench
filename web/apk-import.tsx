import type { ComponentChildren } from "preact"
import { useEffect, useId, useLayoutEffect, useRef, useState } from "preact/hooks"
import { apkHeader, apkLimit, openingProblem, type ApkInput, type ApkReview } from "../src/android/apk-input.ts"
import { exactAction } from "../src/android/journey-edit.ts"
import { setupKey } from "../src/data-selection.ts"
import { key as nameSchema } from "../src/keys.ts"
import { Field } from "./phone-editor.tsx"
import { Icon, message, Notice } from "./ui.tsx"

type Step = "review" | "save"
type Errors = Partial<Record<"file" | "value" | "name" | "trusted", string>>

/** No readable answer arrived. The host may or may not have finished. */
export class Unanswered extends Error {}

export async function sendApk<T>(step: string, file: File, input: object, signal: AbortSignal) {
  const res = await fetch("/api/android/import/" + step, {
    method: "POST",
    signal,
    body: file,
    headers: {
      "Content-Type": "application/octet-stream",
      "X-QA-Key": document.querySelector<HTMLMetaElement>('meta[name="qa-key"]')!.content,
      [apkHeader]: encodeURIComponent(JSON.stringify(input)),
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

export function ApkFile({ id, label = "APK file", error, choose }: {
  id: string; label?: string; error?: string; choose: (file?: File) => void
}) {
  const last = useRef<File>()
  function picked(input: HTMLInputElement) {
    const next = input.files?.[0]
    if (next !== last.current) choose((last.current = next))
  }
  return (
    <div class="phone-field">
      <label for={id + "input"}>{label}</label>
      <input
        id={id + "input"} type="file" accept=".apk,application/vnd.android.package-archive"
        aria-invalid={!!error || undefined}
        aria-describedby={(error ? id + "file " : "") + id + "help"}
        onChange={(e) => picked(e.currentTarget)}
        // Chrome reports a rebuilt file at the same path as cancelled.
        onCancel={(e) => picked(e.currentTarget)}
      />
      {error && <p class="phone-error" id={id + "file"}>{error}</p>}
      <p class="muted small" id={id + "help"}>One standalone build of up to 160 MiB. Split APKs and app bundles do not work.</p>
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

/** Add one app from an APK on this device. It only appears if the server allows it. */
export function ApkImport({ refresh }: { refresh: () => void }) {
  const id = useId()
  const [file, setFile] = useState<File>()
  const [by, setBy] = useState<ApkInput["by"]>("label")
  const [value, setValue] = useState("")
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
  async function submit(step: Step) {
    if (busy) return
    const found: Errors = {}
    const unusable = apkProblem(file)
    if (unusable) found.file = unusable
    const problem = openingProblem({ by, value })
    if (problem) found.value = problem
    if (!nameSchema.safeParse(name).success)
      found.name = "Start with a lowercase letter. Use up to 48 lowercase letters, digits and hyphens."
    if (!trusted) found.trusted = untrusted
    if (!file || Object.keys(found).length) return invalid(found)

    const ctrl = (request.current = new AbortController())
    setBusy(step)
    setErrors({})
    setError("")
    setStatus(step === "review" ? "Sending the APK and reading its details…" : "Sending the APK again and saving…")
    focus.current = ".apk-cancel"
    try {
      const input: ApkInput = { name, by, value: value.trim(), trusted: true }
      const result = await sendApk<ApkReview>(step, file, step === "save" ? { ...input, expect: review!.expect } : input, ctrl.signal)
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
          <p>Choose a signed APK and something its opening screen should show. This starts no phone.</p>
          <ApkFile id={id} error={errors.file} choose={(next) => {
            setFile(next)
            // Trust belongs to one build, not to the next file chosen.
            setTrusted(false)
            edited("file")
          }} />
          <div class="phone-fields">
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
          </div>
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
            <div><dt>Opening check</dt><dd>{exactAction(review.journey.steps[0]!)}</dd></div>
            <div><dt>Short name</dt><dd>{review.name}</dd></div>
            <div><dt>APK SHA-256</dt><dd>{review.sha256}</dd></div>
          </dl>
          <p class="muted small">
            The signature is intact, but it does not prove who made the app. Saving sends the file again and stops if
            anything differs from this review. Workbench keeps a private copy and starts no phone.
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
