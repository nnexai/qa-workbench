import { useEffect, useLayoutEffect, useRef, useState } from "preact/hooks"
import type { CleanupList, CleanupReview } from "../src/android/cleanup-http.ts"
import { api, message, Modal, Notice } from "./ui.tsx"

const command = "qa android cleanup "
type Plan = Extract<CleanupReview, { state: "ready" }>["plan"]

function Terminal({ run, stamp = "STAMP" }: { run: string; stamp?: string }) {
  return (
    <details>
      <summary>Use a terminal instead</summary>
      <p class="muted">On the computer running Workbench:</p>
      <code>{command}{run} --plan</code>
      <code>{command}{run} --expect {stamp} --allow-commit</code>
    </details>
  )
}

function Steps({ plan: { run, environment, origin, cleanup } }: { plan: Plan }) {
  const { pointer, equals } = cleanup.verify
  return (
    <>
      <div class="stage" role="group" aria-label={"Cleanup on " + environment}>
        <b>Staging · {environment}</b>
        <dl>
          <div><dt>Sends</dt><dd><code>POST {origin}{cleanup.path}</code></dd></div>
          <div><dt>Then reads</dt><dd><code>GET {origin}{cleanup.verify.path}</code></dd></div>
          <div><dt>Expects</dt><dd><code>{pointer}</code> to be <code>{String(equals)}</code></dd></div>
          <div><dt>For run</dt><dd><code>{run}</code></dd></div>
        </dl>
      </div>
      <div>
        <h3>What will happen</h3>
        <ol>
          <li>Workbench sends the POST once, with this run’s ID and no body. The journey is not repeated.</li>
          <li>It reads the backend state. Only the expected value confirms the cleanup and removes the recovery record.</li>
          <li>Otherwise the record stays, so you can review and try again.</li>
        </ol>
      </div>
    </>
  )
}

function Unavailable({ review }: { review: Exclude<CleanupReview, { state: "ready" }> }) {
  if (review.state === "active") return (
    <Notice>
      <b>This job or its cleanup is still active.</b> Nothing can be sent from here while it runs. Check again
      after it ends.
    </Notice>
  )
  if (review.state === "missing") return (
    <Notice kind="warn">
      <b>There is no recovery record for this run on this computer.</b> That does not prove the test data was
      removed. Confirm the state on the backend before running the journey again.
    </Notice>
  )
  if (review.state === "unreadable") return (
    <Notice kind="warn">
      <b>The recovery record cannot be read.</b> Test data may remain. Confirm the state on the backend. The record
      was left as it is.
    </Notice>
  )
  return (
    <Notice kind="warn">
      <b>This cleanup cannot be sent with the current settings.</b> {review.reason}
      <p>The record keeps its original destination and policy. Restore those environment settings to use it, or clean up on the backend.</p>
    </Notice>
  )
}

function Review({ run, onDone, onClose }: { run: string; onDone: () => void; onClose: () => void }) {
  const [review, setReview] = useState<CleanupReview>()
  // An approval belongs to one loaded review and is used up by one submission.
  const [approved, setApproved] = useState<CleanupReview>()
  const [failure, setFailure] = useState("")
  const [readError, setReadError] = useState("")
  const [busy, setBusy] = useState<"reading" | "sending">()
  const sending = useRef(false)
  const live = useRef(true)
  const status = useRef<HTMLDivElement>(null)
  const problem = useRef<HTMLDivElement>(null)
  // The failure stays beside the retry, also when a phone has to scroll.
  useEffect(() => { if (failure && !busy) problem.current?.scrollIntoView({ block: "nearest" }) }, [failure, busy])
  const plan = review?.state === "ready" ? review.plan : undefined
  const ready = !!plan && approved === review && !busy

  async function load() {
    setBusy("reading")
    setApproved(undefined)
    try {
      const next = await api<CleanupReview>("android/cleanup/" + run)
      if (!live.current) return
      setReview(next)
      setReadError("")
    } catch (e) {
      if (!live.current) return
      setReview(undefined)
      setReadError("Could not read this cleanup. " + message(e))
    }
    setBusy(undefined)
  }
  useEffect(() => {
    void load()
    return () => { live.current = false }
  }, [])

  async function submit() {
    if (!plan || !ready || sending.current) return
    sending.current = true
    setBusy("sending")
    setApproved(undefined)
    setFailure("")
    status.current?.focus()
    try {
      await api("android/cleanup", { run, expect: plan.stamp, allowCommit: true })
      if (live.current) onDone()
    } catch (e) {
      if (!live.current) return
      // Without an answer, the request may still have reached the backend.
      setFailure(e instanceof TypeError || e instanceof SyntaxError
        ? "Workbench did not answer. The cleanup may have been sent, but its result is unknown."
        : message(e))
      await load()
    } finally {
      sending.current = false
    }
  }
  // Its answer matters, so keep the review open until it arrives.
  const close = () => { if (!sending.current) onClose() }
  return (
    <Modal title="Review cleanup" onClose={close}>
      <div class="modal-body cleanup-review">
        {readError && <Notice kind="error">{readError}</Notice>}
        {plan && <Steps plan={plan} />}
        {review && review.state !== "ready" && <Unavailable review={review} />}
        {plan && (
          <div class="stage-approval">
            <label class="verify-option">
              <input type="checkbox" data-approval checked={approved === review} disabled={!!busy}
                onChange={(e) => setApproved(e.currentTarget.checked ? review : undefined)} />
              <span>
                <b>Send this cleanup to {plan.origin}</b>
                <small>One submission. Only this run’s cleanup and its check will be sent.</small>
              </span>
            </label>
          </div>
        )}
        {review && review.state !== "missing" && <Terminal run={run} stamp={plan?.stamp} />}
        <div ref={problem}>{failure && <Notice kind="error"><b>Not confirmed.</b> {failure}</Notice>}</div>
        <div class="muted" role="status" tabIndex={-1} ref={status}>
          {busy === "sending" ? "Sending the cleanup and checking the backend. This can take up to 30 seconds."
            : busy ? "Reading the recovery record…" : ""}
        </div>
        <div class="footer">
          <button class="btn" disabled={busy === "sending"} onClick={close}>{plan ? "Cancel" : "Close"}</button>
          {plan || busy === "sending"
            ? <button class="btn primary" disabled={!ready} onClick={submit}>{failure ? "Retry cleanup" : "Send cleanup"}</button>
            : <button class="btn" disabled={!!busy} onClick={load}>Check again</button>}
        </div>
      </div>
    </Modal>
  )
}

/**
 * One review at a time. Render the dialog outside a notice, which has its own
 * text styles. Opening a review sends nothing.
 */
export function useCleanupReview(onDone?: (run: string) => void) {
  const [run, open] = useState<string>()
  const [done, setDone] = useState<string[]>([])
  return {
    open, done,
    dialog: run && (
      <Review key={run} run={run} onClose={() => open(undefined)}
        onDone={() => { open(undefined); setDone((all) => [...all, run]); onDone?.(run) }} />
    ),
  }
}

export function CleanupAction({ run, review }: { run: string; review: ReturnType<typeof useCleanupReview> }) {
  const done = review.done.includes(run)
  const result = useRef<HTMLDivElement>(null)
  // The button that opened the review is gone, so move on to its outcome.
  useLayoutEffect(() => { if (done) result.current?.focus() }, [done])
  return (
    <>
      {!done && (
        <button class="btn cleanup-open" aria-haspopup="dialog" aria-label={"Review cleanup for run " + run.slice(0, 8)}
          onClick={() => review.open(run)}>Review cleanup</button>
      )}
      <div class="cleanup-done" role="status" tabIndex={-1} ref={result}>
        {done && "Cleanup is now confirmed on the backend. The original report stays unchanged."}
      </div>
    </>
  )
}

type Pending = { run: string; environment?: string; busy?: boolean }
/** Quiet unless a run has ended without a confirmed cleanup. */
export function PendingCleanups({ refreshed }: { refreshed: unknown }) {
  const [list, setList] = useState<Pending[]>([])
  // Keep a row that was just recovered, so its outcome stays readable.
  const [kept, setKept] = useState<Pending[]>([])
  const [error, setError] = useState("")
  const review = useCleanupReview((run) => setKept((all) => [...all, ...list.filter((item) => item.run === run)]))
  useEffect(() => {
    const ctrl = new AbortController()
    api<CleanupList>("android/cleanup", undefined, ctrl.signal).then(({ outstanding }) => {
      if (ctrl.signal.aborted) return
      setList(outstanding)
      setError("")
    }, (e) => { if (!ctrl.signal.aborted) setError(message(e)) })
    return () => ctrl.abort()
  }, [refreshed])
  const others = list.filter((item) => !kept.some(({ run }) => run === item.run))
  const waiting = others.filter((item) => !item.busy)
  const active = others.length - waiting.length
  const rows = [...waiting, ...kept].sort((a, b) => a.run.localeCompare(b.run))
  return (
    <>
      {error && <Notice kind="error">Could not check for unfinished Android cleanup. {error}</Notice>}
      {!!rows.length && (
        <section class="notice warn cleanup-notice" aria-label="Android cleanup">
          <div class="grow">
            {waiting.length
              ? <><b>Test data may remain after {waiting.length === 1 ? "an Android run" : waiting.length + " Android runs"}.</b> Cleanup was not confirmed.</>
              : <b>Android cleanup</b>}
            <ul>
              {rows.map(({ run, environment }) => (
                <li key={run}>
                  <div>{environment ? "Staging · " + environment : "Unreadable record"} · run <code>{run.slice(0, 8)}</code></div>
                  <CleanupAction run={run} review={review} />
                </li>
              ))}
            </ul>
            {!!active && <small>{active === 1 ? "1 other job or cleanup is" : active + " other jobs or cleanups are"} still active and not listed here.</small>}
          </div>
        </section>
      )}
      {review.dialog}
    </>
  )
}
