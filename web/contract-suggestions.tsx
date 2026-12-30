import { useEffect, useRef, useState } from "preact/hooks"
import type { Observation, Suggestion } from "../src/contract.ts"
import type { SourceInfo } from "../src/evidence-spec.ts"
import { api, Icon, message, Notice, type Refresh } from "./ui.tsx"

type Check = Suggestion["checks"][number]
type Props = {
  target: string
  source?: SourceInfo
  /** Changes when the visible site or endpoint changes. */
  binding: string
  status: string
  room: number
  busy: boolean
  setBusy: (busy: boolean) => void
  included: (check: Check) => boolean
  add: (checks: Check[]) => void
  refresh?: Refresh
}
const plural = (n: number) => n + (n === 1 ? " check" : " checks")

// The trigger belongs beside the endpoint it reads, before the form's own path
// from checks to preview. The proposal belongs beside the checks it can extend.
export function useSuggestions(props: Props) {
  const { target, source, binding, status, room, busy, setBusy, included, add, refresh } = props
  const [proposal, setProposal] = useState<Observation & { binding: string }>()
  const [chosen, setChosen] = useState<string[]>([])
  const [error, setError] = useState("")
  const [notice, setNotice] = useState("")
  const known = useRef<Promise<string | Error>>()
  const reading = useRef<AbortController>()
  const region = useRef<HTMLElement>(null)
  const button = useRef<HTMLButtonElement>(null)
  const name = source?.name
  const json = !source?.format || source.format === "json"
  // This asks only the local server which saved address the form refers to.
  const identify = () =>
    api<{ revision: string }>("contract/binding", { target, source: name }).then(
      (r) => r.revision,
      (e) => new Error(message(e)),
    )
  useEffect(() => {
    if (name) known.current = identify()
  }, [binding])
  useEffect(() => {
    setProposal(undefined)
    setError("")
    setNotice("")
  }, [name])
  useEffect(() => () => reading.current?.abort(), [])
  useEffect(() => {
    if (proposal) region.current?.focus()
  }, [proposal])
  const focusButton = () => requestAnimationFrame(() => button.current?.focus())

  async function work(task: (signal: AbortSignal) => Promise<void>) {
    if (busy || reading.current) return
    const controller = (reading.current = new AbortController())
    setBusy(true)
    setError("")
    setNotice("")
    try {
      await task(controller.signal)
    } catch (e) {
      if (controller.signal.aborted) return
      setProposal(undefined)
      setError(message(e))
      known.current = identify()
      await refresh?.()
      focusButton()
    } finally {
      reading.current = undefined
      if (!controller.signal.aborted) setBusy(false)
    }
  }
  const suggest = () =>
    work(async (signal) => {
      setProposal(undefined)
      const revision = await known.current
      if (typeof revision !== "string") throw revision ?? new Error("Choose an available HTTP endpoint.")
      const result = await api<Observation>("contract/suggest", { target, source: name, revision }, signal)
      if (signal.aborted) return
      setChosen(result.suggestions.filter((s) => s.recommended).map((s) => s.id))
      setProposal({ ...result, binding })
    })
  const current = proposal?.binding === binding ? proposal : undefined
  const missing = (s: Suggestion) => s.checks.filter((c) => !included(c))
  const selected = (current?.suggestions ?? []).filter((s) => chosen.includes(s.id)).flatMap(missing)
  const accept = () =>
    work(async (signal) => {
      const revision = await identify()
      if (signal.aborted) return
      if (revision !== current?.revision)
        throw new Error("The endpoint changed after it was read. No checks were added. Suggest checks again.")
      setProposal(undefined)
      setNotice(plural(selected.length) + " added below your existing checks. Edit them or preview the test.")
      add(selected)
    })
  const lists = [...new Set(current?.suggestions.map((s) => s.list))]
  const trigger = (
    <button
      type="button"
      class="btn small"
      ref={button}
      disabled={!source || !json}
      aria-describedby="suggest-help"
      onClick={() => void suggest()}
    >
      <Icon name="find" size={15} /> {current ? "Read again" : "Suggest checks"}
    </button>
  )
  const help = (
    <p class="muted small" id="suggest-help">
      {json
        ? "To suggest checks, Workbench reads this endpoint once as a guest. You choose what to add."
        : "Suggested checks need a JSON endpoint."}
    </p>
  )
  const panel = (
    <div class="api-suggest">
      <p class="muted small" role="status">
        {busy && reading.current && !current ? "Reading the endpoint once…" : notice}
      </p>
      {error && <Notice kind="error">{error}</Notice>}
      {proposal && !current && <Notice kind="warn">The endpoint changed. Suggest checks again.</Notice>}
      {current && (
        <section class="api-proposal" ref={region} tabIndex={-1} aria-labelledby="suggest-title">
          <h3 id="suggest-title">Suggested checks</h3>
          <p class="small">
            Based on one HTTP {current.status} response at {new Date(current.readAt).toLocaleTimeString()}. It
            shows what the API returned, not what it must return. Keep the rules you want to enforce.
          </p>
          {status !== String(current.status) && (
            <Notice kind="warn">
              This test expects HTTP {status || "status"}. The endpoint returned {current.status}. Your expected
              status has not changed.
            </Notice>
          )}
          {!current.suggestions.length && <p>No reliable checks were found. Add checks manually.</p>}
          {lists.map((list) => (
            <fieldset key={list ?? "response"}>
              <legend>
                {list === undefined ? "Response" : "Every item in " + (list || "the response list")}
              </legend>
              {current.suggestions
                .filter((s) => s.list === list)
                .map((s) => {
                  const fresh = missing(s)
                  const media = s.checks[0]?.op === "content-type"
                  return (
                    <label class="checkbox" key={s.id}>
                      <input
                        type="checkbox"
                        checked={!!fresh.length && chosen.includes(s.id)}
                        disabled={!fresh.length}
                        onChange={(e) =>
                          setChosen(
                            e.currentTarget.checked ? [...chosen, s.id] : chosen.filter((id) => id !== s.id),
                          )
                        }
                      />
                      <span>
                        <b>
                          {media
                            ? "Content type"
                            : s.field || (list === undefined ? "Whole response" : "Whole item")}
                        </b>
                        {" · "}
                        {s.expects}
                        <small>
                          {s.evidence}
                          {!fresh.length
                            ? " Already in your checks."
                            : fresh.length > 1
                              ? " Adds 2 checks, for presence and type."
                              : ""}
                        </small>
                      </span>
                    </label>
                  )
                })}
            </fieldset>
          ))}
          {lists.some((list) => list !== undefined) && (
            <p class="muted small">If a list is empty in a later run, its item checks stay unverified.</p>
          )}
          {!!current.notes.length && (
            <>
              <h4>Not covered</h4>
              <ul class="small">
                {current.notes.map((note) => (
                  <li key={note}>{note}</li>
                ))}
              </ul>
            </>
          )}
          {selected.length > room && (
            <Notice kind="warn">
              This test has room for {plural(room)}. Clear some suggestions to continue.
            </Notice>
          )}
          <div class="row wrap">
            {!!current.suggestions.length && (
              <button
                type="button"
                class="btn primary"
                disabled={!selected.length || selected.length > room}
                onClick={() => void accept()}
              >
                {selected.length ? "Add " + plural(selected.length) : "Choose checks to add"}
              </button>
            )}
            <button
              type="button"
              class="btn"
              onClick={() => {
                setProposal(undefined)
                focusButton()
              }}
            >
              Discard suggestions
            </button>
          </div>
        </section>
      )}
    </div>
  )
  return { trigger, help, panel }
}
