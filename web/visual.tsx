import { useEffect, useState } from "preact/hooks"
import type { Listing, Run } from "../src/model.ts"
import type { Visual } from "../src/visual.ts"
import { requirementTitle } from "../src/overview.ts"
import { api, displayDate, Icon, message, Modal, Notice, targetLabel } from "./ui.tsx"

const percent = (value: number) => (value > 0 && value < 0.01 ? "<0.01%" : Number(value.toFixed(2)) + "%")
function Shots({ pair, before, after }: { pair: Visual["pairs"][number]; before: string; after: string }) {
  const [mode, setMode] = useState(pair.changedPixels ? "Changes" : "Both")
  const [zoom, setZoom] = useState(false)
  const [missing, setMissing] = useState(false)
  const ref = "/api/runs/" + before + "/" + pair.before.file
  const next = "/api/runs/" + after + "/" + pair.after.file
  const mask =
    "/api/runs/" + after + "/differences.png?" + new URLSearchParams({ before, check: pair.checks[0]!.key })
  function shot(src: string, caption: string, overlay = false) {
    return (
      <figure>
        <figcaption>{caption}</figcaption>
        <div class="visual-image">
          <img
            src={src}
            class={overlay ? "muted-image" : ""}
            alt={overlay ? "Current screenshot" : caption + " screenshot"}
            width={pair.width}
            height={pair.height}
            onError={() => setMissing(true)}
          />
          {overlay && (
            <img
              src={mask}
              alt="Changed pixels"
              width={pair.width}
              height={pair.height}
              onError={() => setMissing(true)}
            />
          )}
        </div>
      </figure>
    )
  }
  return (
    <section class="visual-view">
      <div class="row wrap spread">
        <div class="segmented">
          {["Before", "After", "Changes", "Both"].map((label) => (
            <button
              key={label}
              aria-pressed={mode === label}
              class={mode === label ? "selected" : ""}
              onClick={() => setMode(label)}
            >
              {label}
            </button>
          ))}
        </div>
        <button class="link" aria-pressed={zoom} onClick={() => setZoom(!zoom)}>
          <Icon name="expand" size={15} />
          {zoom ? "Fit to view" : "Full size"}
        </button>
      </div>
      <div class="row wrap spread visual-stats">
        <strong>
          {pair.changedPixels.toLocaleString("en-US")} of {(pair.width * pair.height).toLocaleString("en-US")}{" "}
          pixels changed · {percent(pair.percent)}
        </strong>
        <span>
          {pair.width} × {pair.height} px
        </span>
      </div>
      {missing ? (
        <Notice kind="error">
          A screenshot could not be loaded. Reopen this comparison to check the available evidence.
        </Notice>
      ) : (
        <div
          class={"visual-scroll" + (zoom ? " original" : "") + (mode === "Both" ? " both" : "")}
          key={mode}
          tabIndex={0}
          role="region"
          aria-label="Screenshot comparison"
        >
          {(mode === "Both" || mode === "Before") && shot(ref, "Before")}
          {(mode === "Both" || mode === "After") && shot(next, "After")}
          {mode === "Changes" &&
            shot(
              next,
              pair.changedPixels ? "Pink marks the changed pixels" : "No changed pixels at this sensitivity",
              true,
            )}
        </div>
      )}
      {pair.checks.length > 1 && (
        <details>
          <summary>Shared by {pair.checks.length} checks</summary>
          <p>{pair.checks.map((c) => c.title).join(" · ")}</p>
        </details>
      )}
    </section>
  )
}

export function VisualCompare({ run, runs, close }: { run: Run; runs: Listing[]; close: () => void }) {
  const candidates = runs.filter(
    (t) => t.id !== run.id && t.ended && t.widths.some((w) => run.plan.widths.includes(w)),
  )
  const reference = run.baseline ?? run.previous
  const [id, choose] = useState(candidates.find((t) => t.id === reference)?.id ?? "")
  const [visual, show] = useState<Visual>()
  const [index, select] = useState(0)
  const [error, setError] = useState("")
  useEffect(() => {
    if (!id) return
    const controller = new AbortController()
    api<Visual>("runs/" + run.id + "/visual?before=" + encodeURIComponent(id), undefined, controller.signal)
      .then((result) => {
        if (!controller.signal.aborted) show(result)
      })
      .catch((e) => {
        if (!controller.signal.aborted) setError(message(e))
      })
    return () => controller.abort()
  }, [run.id, id])
  const pair = visual?.pairs[index]
  return (
    <Modal title="Compare screenshots" wide onClose={close}>
      <div class="modal-body visual-modal">
        <div class="visual-picker">
          <label>
            Before
            <select
              aria-label="Before"
              value={id}
              onChange={(e) => {
                show(undefined)
                setError("")
                select(0)
                choose(e.currentTarget.value)
              }}
            >
              <option value="">
                {candidates.length ? "Choose a reference run" : "No other completed run shares a width"}
              </option>
              {candidates.map((t) => (
                <option key={t.id} value={t.id}>
                  {t.id === reference ? "Previous · " : ""}
                  {targetLabel(t.target)} · {displayDate(t.started)} · {requirementTitle(t.goal)} ·{" "}
                  {t.id.slice(0, 6)}
                </option>
              ))}
            </select>
          </label>
          <div>
            <b>After · current run</b>
            <p>
              {targetLabel(run.plan.target)} · {displayDate(run.started)} · {requirementTitle(run.plan.goal)}
            </p>
          </div>
        </div>
        {error && <Notice kind="error">{error}</Notice>}
        {id && !visual && !error && <p role="status">Matching checkpoints and comparing screenshots…</p>}
        {visual && (
          <>
            {!!visual.warnings.length && <Notice>{visual.warnings.join(" ")}</Notice>}
            {pair ? (
              <>
                <label>
                  Checkpoint
                  <select
                    aria-label="Checkpoint"
                    value={String(index)}
                    onChange={(e) => select(Number(e.currentTarget.value))}
                  >
                    {visual.pairs.map((p, i) => (
                      <option key={i} value={String(i)}>
                        {p.width} px · {p.checks[0]!.title} · {percent(p.percent)} changed
                      </option>
                    ))}
                  </select>
                </label>
                <Shots key={id + "/" + index} pair={pair} before={id} after={run.id} />
              </>
            ) : (
              <p>No comparable screenshots. Both runs need images for the same checkpoint and width.</p>
            )}
            {!!visual.skipped.length && (
              <details>
                <summary>Skipped checkpoints · {visual.skipped.length}</summary>
                {visual.skipped.map((s) => (
                  <p key={s.key}>
                    {s.key} · {s.reason}
                  </p>
                ))}
              </details>
            )}
          </>
        )}
        <p class="minor">
          Pixel changes can come from content, scrolling, masks or browser rendering. This local comparison
          never changes a verdict.
        </p>
      </div>
    </Modal>
  )
}
