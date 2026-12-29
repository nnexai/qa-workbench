import { useEffect, useRef, useState } from "preact/hooks"
import type { Isolation } from "../src/work/isolate.ts"
import type { Work, CheckResult } from "../src/work/types.ts"
import { api, Icon, message } from "./ui.tsx"

export function FindChange({ work: w, check: r }: { work: Work; check: CheckResult }) {
  if (
    !w.ended ||
    w.stopped ||
    w.error ||
    w.integrity ||
    w.plan.source.patch ||
    !w.plan.reference ||
    !r.attempts[0]?.tests?.namesHash ||
    r.outcome !== "fail" ||
    r.confirmation !== "reproduced" ||
    r.comparison !== "regression"
  )
    return null
  return <Investigation id={w.id} check={r.id} />
}

function Investigation({ id, check }: { id: string; check: string }) {
  const [data, setData] = useState<Isolation>()
  const [busy, setBusy] = useState("")
  const [issue, setIssue] = useState("")
  const controller = useRef<AbortController>()
  useEffect(() => {
    const c = new AbortController()
    controller.current = c
    void api<Isolation | null>("work/" + id + "/isolate/" + check, undefined, c.signal)
      .then((result) => {
        if (result && !c.signal.aborted && controller.current === c) setData(result)
      })
      .catch(() => {
        if (!c.signal.aborted) setIssue("Could not check earlier diagnostic runs.")
      })
    return () => {
      c.abort()
      controller.current?.abort()
    }
  }, [id, check])
  async function find(expect?: string) {
    controller.current?.abort()
    const c = new AbortController()
    controller.current = c
    setBusy(expect ? "measure" : "preview")
    setIssue("")
    try {
      const answer = await api<Isolation>("work/isolate", { id, check, plan: !expect, expect }, c.signal)
      if (!c.signal.aborted) setData(answer)
    } catch (e) {
      setData(undefined)
      setIssue(
        c.signal.aborted ? "Stop requested. Work that finished is still in the local history." : message(e),
      )
    } finally {
      if (controller.current === c) controller.current = undefined
      setBusy("")
    }
  }
  return (
    <section class="investigation">
      {!data && (
        <div class="row wrap">
          <button class="btn small" disabled={!!busy} onClick={() => find()}>
            <Icon name="find" size={14} />
            {busy ? "Reading Git history…" : "Find the change"}
          </button>
          <small>Preview the commits between the passing and failing tests.</small>
        </div>
      )}
      {issue && <p role="alert">{issue}</p>}
      {data && (
        <>
          <div class="row spread wrap">
            <strong>
              {data.status === "planned"
                ? "Regression range"
                : data.status === "isolated"
                  ? "Passing parent and failing child"
                  : "Regression investigation"}
            </strong>
            <span class="minor">
              {data.tests} {data.tests === 1 ? "test" : "tests"} · {data.remaining}{" "}
              {data.remaining === 1 ? "step" : "steps"} apart
            </span>
          </div>
          <div class="row wrap">
            <span>
              Passed <code title={data.passing.commit}>{data.passing.commit.slice(0, 10)}</code>
            </span>
            <Icon name="right" size={14} />
            <span>
              Failed <code title={data.failing.commit}>{data.failing.commit.slice(0, 10)}</code>
            </span>
          </div>
          {data.status === "planned" && data.distance > 1 ? (
            <p>
              Run the same check twice on up to {Math.min(data.needed, data.limit)} intermediate{" "}
              {Math.min(data.needed, data.limit) === 1 ? "commit" : "commits"}. Each uses a private copy.
              Leaving this report stops the search.
            </p>
          ) : (
            <p>
              {data.status === "planned"
                ? "The reference is already the first parent of the failing commit."
                : data.reason}
            </p>
          )}
          {busy === "measure" ? (
            <div class="row wrap">
              <span role="status">Testing intermediate commits…</span>
              <button class="btn small" onClick={() => controller.current?.abort()}>
                Stop search
              </button>
            </div>
          ) : data.status === "planned" && data.distance > 1 ? (
            <button class="btn small primary" onClick={() => find(data.stamp)}>
              <Icon name="play" size={14} />
              Narrow the range
            </button>
          ) : null}
          {data.probes.map((p) => (
            <a key={p.id} class="row wrap link" href={p.view}>
              <code>{p.commit.slice(0, 10)}</code>
              {p.reason}
              <Icon name="right" size={14} />
            </a>
          ))}
          {data.status === "isolated" && (
            <small>
              These commits are adjacent on the first-parent path. The same issue could have appeared earlier
              and been reverted.
            </small>
          )}
          {data.status !== "planned" && (
            <button class="link" disabled={!!busy} onClick={() => find()}>
              Preview another search
            </button>
          )}
        </>
      )}
    </section>
  )
}
