import { useEffect, useRef, useState } from "preact/hooks"
import type { Listing, Run } from "../src/model.ts"
import type { EvidencePacket } from "../src/lab-evidence.ts"
import type { evaluationHint, labSummary } from "../src/lab-summary.ts"
import {
  applicable,
  conclusions,
  latestOpinions,
  openFeedback,
  resultRatings,
  reviewRatings,
  type LabReview,
  type LabView,
  type Feedback,
} from "../src/lab-types.ts"
import { observationRef, scopeLabel } from "../src/scopes.ts"
import { requirementTitle } from "../src/overview.ts"
import {
  api,
  Badge,
  displayDate,
  duration,
  findingLink,
  Icon,
  message,
  Notice,
  targetLabel,
  type Open,
} from "./ui.tsx"
import { count, usageLabel } from "./agent-work.tsx"

type Mutate = (action: "rate" | "review" | "cancel" | "resolve", args: object) => Promise<void>

// A replan opens an editor. Copy the question and screen sizes, never
// private feedback, account access, recorded actions or one-use approvals.
function replan({ plan }: Run, reviewHint: string) {
  return {
    input: {
      // A model needs its own permission on a website. Open the measured page
      // by its address instead of falling back to the website's start page.
      target: plan.request.path === undefined ? plan.target : plan.destination,
      responseOnly: plan.request.responseOnly,
      goal: plan.goal,
      usePi: true,
      screenshots: plan.screenshots,
      scripts: false,
      environmentData: false,
      maxSteps: plan.request.maxSteps,
      widths: plan.widths.length ? plan.widths : undefined,
    },
    describe: true,
    inputKeys: plan.inputKeys,
    reviewHint,
  }
}
function Assessment({ verdict, rating }: { verdict: Run["verdict"]; rating: keyof typeof resultRatings }) {
  return (
    <p class="row wrap">
      <strong>{resultRatings[rating]}</strong>
      <span class="row">
        Measured <Badge value={verdict} />
      </span>
    </p>
  )
}
export function EvaluationNotice({ id, open }: { id: string; open: () => void }) {
  const [hint, set] = useState<ReturnType<typeof evaluationHint>>()
  useEffect(() => {
    const c = new AbortController()
    let timer: number | undefined
    async function read() {
      try {
        const update = await api<ReturnType<typeof evaluationHint>>(
          "runs/" + id + "/evaluation-status",
          undefined,
          c.signal,
        )
        if (c.signal.aborted) return
        set(update)
        if (update?.running) timer = window.setTimeout(read, 1500)
      } catch {
        /* An optional review never prevents the original report from opening. */
      }
    }
    void read()
    return () => {
      c.abort()
      clearTimeout(timer)
    }
  }, [id])
  return hint ? (
    <div class="evaluation-alert">
      <Notice kind={hint.running && !hint.detail ? "info" : "warn"}>
        <strong>{hint.text}</strong> {hint.detail && <>{hint.detail} </>}
        <button class="link" onClick={open}>
          See evaluation
        </button>
      </Notice>
    </div>
  ) : null
}
function Rate({
  review,
  feedback,
  disabled,
  save,
}: {
  review?: string
  feedback?: Feedback<string>
  disabled: boolean
  save: Mutate
}) {
  const [note, change] = useState(feedback?.note ?? "")
  const [rating, set] = useState(feedback?.rating)
  const changed = rating !== feedback?.rating || note.trim() !== (feedback?.note ?? "")
  const send = (remove = false) =>
    save("rate", {
      ...(review ? { subject: "review", review } : { subject: "run" }),
      rating: remove ? null : rating,
      note: remove ? undefined : note.trim() || undefined,
    })
  return (
    <fieldset class="lab-rate" disabled={disabled}>
      <legend>{review ? "How was this review?" : "Did this test answer your question?"}</legend>
      <div class="lab-choices">
        {Object.entries(review ? reviewRatings : resultRatings).map(([v, label]) => (
          <button type="button" class="btn small" key={v} aria-pressed={v === rating} onClick={() => set(v)}>
            {label}
          </button>
        ))}
      </div>
      {rating && (
        <div class="lab-detail">
          <details open={!!feedback?.note}>
            <summary>{feedback?.note ? "Private note" : "Add a private note"}</summary>
            <textarea
              rows={2}
              maxLength={800}
              aria-label="Private note"
              value={note}
              onInput={(e) => change(e.currentTarget.value)}
              placeholder="What should change next time?"
            />
          </details>
          <span class="row wrap">
            {feedback && !changed && (
              <span class="minor" role="status">
                Saved locally
              </span>
            )}
            {changed && (
              <button type="button" class="btn small primary" onClick={() => void send()}>
                Save rating
              </button>
            )}
            {feedback && (
              <button type="button" class="link" onClick={() => void send(true)}>
                Clear rating
              </button>
            )}
          </span>
        </div>
      )}
    </fieldset>
  )
}

function EvidencePreview({ id, hash }: { id: string; hash: string }) {
  const [data, set] = useState<EvidencePacket>()
  const [error, fail] = useState("")
  const path = "runs/" + id + "/lab-evidence"
  return (
    <details
      class="lab-input"
      onToggle={async (e) => {
        if (!e.currentTarget.open || data) return
        fail("")
        try {
          const answer = await api<{ hash: string; packet: EvidencePacket }>(path)
          if (answer.hash !== hash)
            throw new Error("The evidence changed. Refresh this page before requesting a review.")
          set(answer.packet)
        } catch (e) {
          fail(message(e))
        }
      }}
    >
      <summary>What will the model see?</summary>
      {error ? (
        <Notice kind="error">{error}</Notice>
      ) : data ? (
        <div>
          <p>
            The model receives the requirement, planned comparisons, observations and gaps. It cannot open the
            site, inspect images or see prior reviews, ratings or private notes.
          </p>
          <p class="minor">
            Evidence ID · <code>{hash.slice(0, 12)}</code>
          </p>
          <pre tabIndex={0} aria-label="Review input">
            {JSON.stringify(data, null, 2)}
          </pre>
          <a class="link" href={"/api/" + path} download="review-evidence.json">
            Download review input
          </a>
        </div>
      ) : (
        <p>Loading evidence…</p>
      )}
    </details>
  )
}

function Reference({ run, value }: { run: Run; value: string }) {
  const row = run.rows.find((r) => observationRef(r) === value)
  return row ? (
    <a href={findingLink(run.id, value)} class="link lab-reference">
      {row.title} · {scopeLabel(row)} <Icon name="right" size={13} />
    </a>
  ) : null
}
const modelName = (s: string) => (s.includes("/") ? s.slice(s.indexOf("/") + 1) : s)

function Opinion({
  item,
  run,
  save,
  disabled,
  current,
}: {
  item: LabReview
  run: Run
  save: Mutate
  disabled: boolean
  current: LabView
}) {
  const answer = item.answer
  const running = item.status === "running"
  const currentPacket = current.evidence?.hash === item.evidenceHash && current.promptHash === item.promptHash
  return (
    <article class="lab-opinion">
      <div class="row wrap spread">
        <h3 title={item.model}>
          {modelName(item.model)} · {item.thinking}
        </h3>
        <span class="minor">{displayDate(item.started)}</span>
      </div>
      {running ? (
        <div class="row wrap spread">
          <p role="status">{item.stopping ? "Stopping review…" : "Reading the stored evidence…"}</p>
          <button
            class="btn small"
            disabled={!!item.stopping || disabled}
            onClick={() => void save("cancel", { review: item.id })}
          >
            Stop review
          </button>
        </div>
      ) : (
        <>
          {answer ? (
            <div class="lab-answer">
              <b>{conclusions[answer.conclusion]}</b>
              <p>{answer.reason}</p>
              {!!answer.concerns.length && (
                <div class="lab-concerns">
                  <strong>Review concerns</strong>
                  {answer.concerns.map((c, i) => (
                    <div key={i}>
                      <p>{c.description}</p>
                      {c.requirement && <p class="minor">“{c.requirement}”</p>}
                      {c.ref && !answer.evidence.includes(c.ref) && <Reference run={run} value={c.ref} />}
                    </div>
                  ))}
                </div>
              )}
              {!!answer.evidence.length && (
                <div class="lab-links">
                  {answer.evidence.map((ref) => (
                    <Reference run={run} value={ref} key={ref} />
                  ))}
                </div>
              )}
            </div>
          ) : (
            <Notice kind={item.status === "cancelled" ? "info" : "warn"}>
              {item.error || "The review did not finish."}
            </Notice>
          )}
          <p class="minor">
            {item.durationMs !== undefined && duration(item.durationMs) + " · "}
            {usageLabel(item.usage)} · Evidence {item.evidenceHash.slice(0, 10)}
            {current.evidence && !currentPacket ? " · Earlier instructions or evidence" : ""}
          </p>
          {answer && (
            <Rate
              key={item.feedback?.at ?? "-"}
              review={item.id}
              feedback={item.feedback}
              disabled={disabled}
              save={save}
            />
          )}
        </>
      )}
    </article>
  )
}

export function Evaluate({ run, pi, open }: { run: Run; pi: boolean; open: Open }) {
  const [data, set] = useState<LabView>()
  const [via, pick] = useState("")
  const [busy, wait] = useState(false)
  const [error, fail] = useState("")
  const [tick, refresh] = useState(0)
  const [notice, announce] = useState("")
  const mutating = useRef(false)
  const container = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (!data || location.hash !== "#runs/" + run.id + "/evaluate") return
    const handle = requestAnimationFrame(() =>
      container.current?.previousElementSibling?.scrollIntoView({ block: "start" }),
    )
    return () => cancelAnimationFrame(handle)
  }, [run.id, !!data])
  useEffect(() => {
    const c = new AbortController()
    let timer: number | undefined
    const load = async () => {
      try {
        const view = await api<LabView>("runs/" + run.id + "/lab", undefined, c.signal)
        if (c.signal.aborted) return
        set(view)
        if (view.reviews.some((r) => r.status === "running")) timer = window.setTimeout(load, 1100)
      } catch (e) {
        if (!c.signal.aborted) fail(message(e))
      }
    }
    void load()
    return () => {
      c.abort()
      clearTimeout(timer)
    }
  }, [run.id, tick])
  const base = "runs/" + run.id + "/lab"
  const act: Mutate = async (action, args) => {
    if (!data || mutating.current) return
    mutating.current = true
    wait(true)
    fail("")
    announce("")
    try {
      await api("lab/" + action, {
        ...args,
        id: run.id,
        revision: action === "cancel" ? undefined : data.revision,
      })
      const latest = await api<LabView>(base)
      set(latest)
      if (action === "rate") announce("Rating updated. The test result is unchanged.")
      if (action === "resolve")
        announce(latest.feedback?.resolvedAt ? "Evidence accepted. Rating retained." : "Feedback reopened.")
    } catch (e) {
      fail(message(e))
    } finally {
      refresh((t) => t + 1)
      mutating.current = false
      wait(false)
    }
  }
  if (!data)
    return (
      <div class="tab-body" ref={container}>
        {error ? (
          <Notice kind="error">
            {error}{" "}
            <button
              class="link"
              onClick={() => {
                fail("")
                refresh((t) => t + 1)
              }}
            >
              Try again
            </button>
          </Notice>
        ) : (
          <p role="status">Reading evaluations…</p>
        )}
      </div>
    )
  const choices = data.choices.filter(
    (c, i, list) => i === list.findIndex((a) => a.model === c.model && a.thinking === c.thinking),
  )
  const candidate = choices.find((c) => c.via === via) ?? choices[0]
  const active = data.reviews.some((r) => r.status === "running")
  const pending = openFeedback(data.feedback)
  const last = latestOpinions(data.reviews, data.evidence?.hash, data.promptHash)
  const same = new Set(last.map((r) => r.answer!.conclusion)).size === 1
  const advice = last.find((r) => applicable(r) && r.answer!.concerns.length)?.answer?.concerns[0]
    ?.description
  const consensus =
    last.length > 1
      ? same
        ? count(last.length, "review") + " agree · " + conclusions[last[0]!.answer!.conclusion]
        : "Reviewers disagree on the same evidence"
      : undefined
  return (
    <div class="tab-body evaluation" ref={container}>
      {error && <Notice kind="error">{error}</Notice>}
      {data.feedback && (pending || data.feedback.resolvedAt) && (
        <div class="lab-next">
          <div>
            <b>{pending ? "Evidence needs review" : "Evidence accepted after review"}</b>
            <Assessment verdict={run.verdict} rating={data.feedback.rating} />
            <p>
              {pending
                ? "Resolve only if you accept this evidence. The rating and note stay on this run."
                : "The original measurement and rating are unchanged."}
            </p>
          </div>
          {pending && !advice && (
            <button type="button" class="btn small" onClick={() => open(replan(run, resultRatings[pending]))}>
              Replan from request
            </button>
          )}
          <button
            type="button"
            class="btn small"
            disabled={busy}
            onClick={() => void act("resolve", { resolved: !!pending })}
          >
            {pending ? "Resolve feedback" : "Reopen feedback"}
          </button>
        </div>
      )}
      {data.reviews.length > 0 && (
        <section>
          <div class="row wrap spread">
            <h3>Independent reviews</h3>
            <span class="row minor">
              Original result <Badge value={run.verdict} />
            </span>
          </div>
          {consensus && !advice && <p class="lab-match">{consensus}</p>}
          {advice && (
            <div class="lab-next">
              <div>
                <b>{consensus || "Review concern"}</b>
                <p>{advice}</p>
              </div>
              <button class="btn small" type="button" onClick={() => open(replan(run, advice))}>
                Replan from request
              </button>
            </div>
          )}
          {[...data.reviews].reverse().map((item) => (
            <Opinion item={item} key={item.id} run={run} save={act} disabled={busy} current={data} />
          ))}
        </section>
      )}
      <section>
        <h3>Test feedback</h3>
        <p>Rate the quality of the test separately from the result. Ratings and notes stay local.</p>
        <Rate key={data.feedback?.at ?? "-"} feedback={data.feedback} disabled={busy} save={act} />
        {notice && (
          <p role="status" class="minor">
            {notice}
          </p>
        )}
      </section>
      <section>
        <div class="row wrap spread">
          <h3>{data.reviews.length ? "Ask for another review" : "Second opinion"}</h3>
          {data.evidence && (
            <span class="minor">
              {count(data.evidence.count, "measurement")}
              {data.evidence.frozen ? " · Fixed evidence" : ""}
            </span>
          )}
        </div>
        <p>
          Ask a model to check whether the evidence supports the requirement. It can’t repeat any actions or
          change this result.
        </p>
        {data.unavailable || !pi ? (
          <Notice>{data.unavailable || "Install Pi to use independent reviews."}</Notice>
        ) : (
          data.evidence &&
          candidate && (
            <>
              {data.evidence.omitted > 0 && (
                <Notice kind="warn">
                  This review omits {count(data.evidence.omitted, "observation")}. It cannot certify full
                  coverage.
                </Notice>
              )}
              <div class="field-action lab-picker">
                <label>
                  Reviewer model
                  <select
                    value={candidate.via}
                    title={candidate.model + " · " + candidate.via + " settings"}
                    onChange={(e) => pick(e.currentTarget.value)}
                    disabled={busy || active}
                  >
                    {choices.map((c) => (
                      <option key={c.via} value={c.via}>
                        {choices.some((o) => o.model !== c.model && modelName(o.model) === modelName(c.model))
                          ? c.model
                          : modelName(c.model)}{" "}
                        · {c.thinking}
                      </option>
                    ))}
                  </select>
                </label>
                <button
                  type="button"
                  class="btn primary"
                  disabled={busy || active}
                  onClick={() =>
                    void act("review", {
                      ...candidate,
                      evidenceHash: data.evidence!.hash,
                      promptHash: data.promptHash,
                    })
                  }
                >
                  {active ? "Reviewing…" : "Review evidence"}
                </button>
              </div>
              <span class="minor">Uses your configured provider. Charges may apply.</span>
              <EvidencePreview id={run.id} key={data.evidence.hash} hash={data.evidence.hash} />
            </>
          )
        )}
      </section>
      <a class="link" download="evaluation.json" href={"/api/" + base}>
        <Icon name="export" size={15} />
        Download evaluation JSON
      </a>
    </div>
  )
}

type Stats = ReturnType<typeof labSummary>
type ReviewScope = { collection?: string; runs: Listing[]; open: Open }

function FeedbackList({ collection, runs, open, items }: ReviewScope & { items: Stats["followUp"] }) {
  const [limit, more] = useState(5)
  const [loading, wait] = useState(false)
  const [error, fail] = useState("")
  const byId = new Map(runs.map((r) => [r.id, r]))
  async function revise(item: Stats["followUp"][number]) {
    wait(true)
    fail("")
    try {
      const run = await api<Run>("runs/" + item.id)
      open({
        ...replan(run, resultRatings[item.rating]),
        collections: collection ? [collection] : undefined,
      })
    } catch (e) {
      fail(message(e))
    } finally {
      wait(false)
    }
  }
  return (
    <>
      <h3>Open feedback · {items.length}</h3>
      {error && <Notice kind="error">{error}</Notice>}
      {items.slice(0, limit).map((item) => {
        const run = byId.get(item.id)
        const href = "#runs/" + item.id
        return (
          <div class="lab-next" key={item.id}>
            <div>
              <b>{run ? requirementTitle(run.goal) : item.id}</b>
              {run && (
                <p>
                  {run.saved && run.saved + " · "}
                  {targetLabel(run.target)} · {displayDate(run.started)}
                </p>
              )}
              <Assessment verdict={item.verdict} rating={item.rating} />
            </div>
            <a class="link" href={href}>
              Inspect evidence
            </a>
            <a class="link" href={href + "/evaluate"}>
              Review feedback
            </a>
            <button type="button" class="btn small" disabled={loading} onClick={() => void revise(item)}>
              Replan
            </button>
          </div>
        )
      })}
      {items.length > limit && (
        <button type="button" class="link" onClick={() => more(limit + 10)}>
          Show more feedback
        </button>
      )}
    </>
  )
}

export function ReviewStats({ collection, runs, open }: ReviewScope) {
  const [stats, set] = useState<Stats>()
  const [error, fail] = useState("")
  const path = "lab" + (collection ? "?collection=" + encodeURIComponent(collection) : "")
  useEffect(() => {
    // Feedback can change in a second tab or at the CLI while the run
    // history stays identical. Refresh on return without polling.
    let active: AbortController | undefined
    async function read() {
      active?.abort()
      const request = new AbortController()
      active = request
      try {
        const latest = await api<Stats>(path, undefined, request.signal)
        if (!request.signal.aborted) set(latest)
      } catch (e) {
        if (!request.signal.aborted) {
          set(undefined)
          fail(message(e))
        }
      }
    }
    void read()
    window.addEventListener("focus", read)
    return () => {
      active?.abort()
      window.removeEventListener("focus", read)
    }
  }, [path])
  if (!stats) return error ? <Notice kind="error">{error}</Notice> : null
  if (collection && !stats.runs.length && !stats.unreadable.length) return null
  return (
    <section class="review-stats">
      <h3>Test and review feedback</h3>
      {!stats.runs.length ? (
        <p>Open Evaluate on a finished run to rate the test or compare model opinions.</p>
      ) : (
        <>
          <p>
            {stats.rated} of {stats.completed} tests rated · {stats.ratings.useful} answered the question ·{" "}
            {stats.ratings.incomplete} missing evidence · {stats.ratings.misleading} misleading ·{" "}
            {stats.ratings.blocked} blocked.
          </p>
          {stats.followUp.length > 0 && (
            <FeedbackList collection={collection} runs={runs} open={open} items={stats.followUp} />
          )}
          {stats.compared > 0 && (
            <p>
              {count(stats.compared, "comparison")} on identical evidence · {stats.disagreed} with differing
              conclusions.
            </p>
          )}
          {stats.models.map((m) => (
            <div key={m.model + m.thinking + m.promptHash} class="lab-model">
              <div>
                <strong>
                  {modelName(m.model)} · {m.thinking}
                </strong>
                <small>
                  {m.completed} of {m.attempts} reviews completed
                  {m.medianMs !== undefined ? " · " + duration(m.medianMs) + " median" : ""} ·{" "}
                  {m.metered ? count(m.tokens, "token") : "No token data"}
                  {m.usd !== undefined ? " · " + (m.estimated ? "Est. " : "") + "$" + m.usd.toFixed(3) : ""}
                  {m.priced < m.calls ? " · Incomplete pricing" : ""}
                </small>
              </div>
              <small>
                {m.rated
                  ? Object.entries(reviewRatings)
                      .flatMap(([k, label]) => {
                        const n = m.ratings[k as keyof typeof reviewRatings]
                        return n ? [n + " " + label.toLowerCase()] : []
                      })
                      .join(" · ")
                  : "No ratings yet"}
              </small>
            </div>
          ))}
          <a class="link" download="evaluation-summary.json" href={"/api/" + path}>
            Download feedback summary
          </a>
        </>
      )}
      {stats.unreadable.length > 0 && (
        <Notice kind="warn">Could not read {count(stats.unreadable.length, "evaluation")}.</Notice>
      )}
    </section>
  )
}
