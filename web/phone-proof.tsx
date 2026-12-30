import type { ComponentChildren } from "preact"
import { useEffect, useLayoutEffect, useRef, useState } from "preact/hooks"
import type { Target } from "../src/verify/run.ts"
import { Icon, Mark, Modal } from "./ui.tsx"
import { count, screenPath, status } from "./verify-shared.tsx"

type Step = Target["rows"][number]
const number = (r: Step) => Number(r.id.slice(5))
export const stepName = (r: Step) => number(r) + ". " + r.title
/** The steps with a verified screenshot, in the order they ran. */
export const screened = (s: Target) => s.rows.filter((r) => s.proof && r.screen)
const path = (report: string, s: Target, r: Step) => screenPath(report, s.id, "images/" + r.screen!.file)

/** Opens the viewer. Any other way to follow the link still gets the image. */
export function ScreenLink({ report, item, row, open, class: name, children }: {
  report: string; item: Target; row: Step; open: (step: string) => void; class: string; children: ComponentChildren
}) {
  return (
    <a class={name} href={path(report, item, row)} aria-haspopup="dialog" onClick={(e) => {
      if (e.button || e.ctrlKey || e.metaKey || e.shiftKey || e.altKey) return
      e.preventDefault()
      // Safari does not focus a clicked link, and closing returns to the focus.
      e.currentTarget.focus({ preventScroll: true })
      open(row.id)
    }}>
      {children}
    </a>
  )
}

// A file can disappear after the report was read. Each new reading tries again.
function useLost(item: Target, step?: string) {
  const [lost, setLost] = useState(false)
  useLayoutEffect(() => setLost(false), [item, step])
  return [lost, () => setLost(true)] as const
}
const missing = "This screenshot could not be loaded. Recheck the evidence."

export function ProofStep({ report, item, row: r, open, children }: {
  report: string; item: Target; row: Step; open: (step: string) => void; children: ComponentChildren
}) {
  const [lost, lose] = useLost(item)
  return (
    <li class={r.status}>
      {!lost && (
        <ScreenLink class="phone-screen" report={report} item={item} row={r} open={open}>
          <img loading="lazy" src={path(report, item, r)} alt={"Open screenshot of step " + stepName(r)}
            width="540" height="1140" onError={lose} />
        </ScreenLink>
      )}
      <div>
        {r.status === "pass" ? <Mark value="pass" /> : status(r.status)}
        <b>{stepName(r)}</b>
        {children}
        {lost && <small>{missing}</small>}
      </div>
    </li>
  )
}

export function PhoneViewer({ report, item: s, step, name, show, close }: {
  report: string
  item: Target
  step: string
  // Names the journey where a report holds several.
  name?: string
  show: (step: string) => void
  close: () => void
}) {
  const view = useRef<HTMLDivElement>(null)
  const [large, setLarge] = useState(false)
  const [lost, lose] = useLost(s, step)
  const steps = screened(s)
  const index = steps.findIndex((r) => r.id === step)
  const r = steps[index]
  const shift = (by: number) => {
    const next = steps[index + by]
    if (next) show(next.id)
  }
  // Rechecking can withdraw the evidence while it is open.
  useEffect(() => {
    if (!r) close()
  }, [!r])
  useLayoutEffect(() => {
    const dialog = view.current?.closest("dialog")
    if (dialog) dialog.scrollTop = 0
  }, [step])
  useLayoutEffect(() => {
    const key = (e: KeyboardEvent) => {
      if (e.altKey || e.ctrlKey || e.metaKey || e.shiftKey || (e.key !== "ArrowLeft" && e.key !== "ArrowRight")) return
      e.preventDefault()
      shift(e.key === "ArrowRight" ? 1 : -1)
    }
    document.addEventListener("keydown", key)
    return () => document.removeEventListener("keydown", key)
  }, [step, s])
  if (!r) return null
  const url = path(report, s, r)
  const after = s.rows.length - s.rows.indexOf(r) - 1
  // The ends stay focusable, so the keyboard does not lose its place there.
  const move = (by: number, label: string) => (
    <button class="btn" aria-label={label + " screenshot"} aria-keyshortcuts={by < 0 ? "ArrowLeft" : "ArrowRight"}
      aria-disabled={!steps[index + by]} onClick={() => shift(by)}>
      {by < 0 && <Icon name="back" />}{label}{by > 0 && <Icon name="arrow" />}
    </button>
  )
  return (
    <Modal wide title={"Step " + number(r) + " of " + s.rows.length} onClose={close}>
      <div class="phone-view" ref={view}>
        <div class="phone-view-side">
          <div class="phone-view-step" aria-live="polite" aria-atomic="true">
            {name && <small>{name}</small>}
            {status(r.status)}
            <h3>{stepName(r)}</h3>
            {r.reason && <p>{r.reason}</p>}
            {index === steps.length - 1 && after > 0 && (
              <small>{count(after, "later step")} without a screenshot. See the report.</small>
            )}
          </div>
          <div class="phone-view-nav">
            {move(-1, "Previous")}
            {move(1, "Next")}
            {!lost && <a class="link small" href={url} target="_blank" rel="noopener">Full size in new tab</a>}
          </div>
        </div>
        {lost ? <p class="verify-issue">{missing}</p> : (
          <button class={"phone-view-image" + (large ? " large" : "")} aria-pressed={large}
            aria-label={large ? "Fit screenshot" : "Enlarge screenshot"} onClick={() => setLarge(!large)}>
            {/* A new element never shows the last screen under the next title. */}
            <img key={url} src={url} alt={r.title} width="540" height="1140" onError={lose} />
          </button>
        )}
      </div>
    </Modal>
  )
}
