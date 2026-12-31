import { type ComponentChildren } from "preact"
import { useEffect, useRef } from "preact/hooks"
import { statuses } from "../src/history-view.ts"
import type { Verdict, Plan, CollectionItem } from "../src/model.ts"

const paths = {
  user: "M16 8a4 4 0 1 1-8 0 4 4 0 0 1 8 0ZM4 21v-2a5 5 0 0 1 5-5h6a5 5 0 0 1 5 5v2",
  car: "M4 10l2-5h12l2 5M3 16v-4l1-2h16l1 2v4l-1 1H4z M5 17v2h2v-2m10 0v2h2v-2M6 13h2m8 0h2",
  card: "M3 5h18v14H3zM3 9h18M6 15h4",
  package: "M12 2 3 7v10l9 5 9-5V7zM3 7l9 5 9-5M12 12v10M7.5 4.5l9 5",
  pin: "M6 4h12l-2 2v5l3 3v1H5v-1l3-3V6z M12 15v6",
  folder: "M3 7V5a1 1 0 0 1 1-1h5l2 3h9a1 1 0 0 1 1 1v10a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V7zm0 2h18",
  runs: "M5 5h14v14H5z M9 9h6M9 13h4",
  plus: "M12 5v14M5 12h14",
  back: "M20 12H4m7-7-7 7 7 7",
  right: "m9 6 6 6-6 6",
  down: "m6 9 6 6 6-6",
  target: "M5 12a7 7 0 1 1 14 0 7 7 0 1 1-14 0 M12 2v5m0 10v5 M2 12h5m10 0h5 M11 12h2",
  find: "M15 15l6 6 M17 10a7 7 0 1 1-14 0 7 7 0 1 1 14 0",
  save: "M6 4a1 1 0 0 1 1-1h10a1 1 0 0 1 1 1v17l-6-4-6 4z",
  server: "M4 3h16v7H4z M4 14h16v7H4z M8 6.5h.2M8 17.5h.2",
  controls: "M4 6h4m4 0h8M4 12h10m4 0h2M4 18h3m4 0h9M8 4h4v4H8zM14 10h4v4h-4zM7 16h4v4H7z",
  time: "M21 12a9 9 0 1 1-18 0 9 9 0 1 1 18 0M12 7v5l3 2",
  globe: "M21 12a9 9 0 1 1-18 0 9 9 0 1 1 18 0M3 12h18 M12 3q8 9 0 18-8-9 0-18",
  play: "M7 4.5v15l12-7.5z",
  stop: "M6 6h12v12H6z",
  refresh: "M20 7v5h-5M4 17v-5h5M5 8a8 8 0 0 1 15 3M4 13a8 8 0 0 0 15 3",
  cross: "m6 6 12 12M18 6 6 18",
  ok: "m5 12 4 4 10-10",
  pass: "m6 12 4 4 8-8",
  fail: "M7.5 7.5l9 9m0-9-9 9",
  review: "M12 6.5v6M12 17v.2",
  inconclusive: "M7 12h10",
  cancelled: "M7 7l10 10",
  running: "M12 3a9 9 0 1 1-9 9",
  export: "M12 3v12m-5-5 5 5 5-5M4 15v5h16v-5",
  edit: "M5 14 15 4l5 5L10 19l-6 1z M13 6l5 5",
  trash: "M4 6h16M9 6V3h6v3m-9 0 1 15h10l1-15M10 10v7m4-7v7",
  screen: "M3 4h18v13H3z M9 21h6m-3-4v4",
  phone: "M7 3h10v18H7zM11 18h2",
  file: "M6 3h8l5 5v13H6zM14 3v6h5M9 13h7m-7 4h5",
  lock: "M5 10h14v10H5zM8 10V7a4 4 0 0 1 8 0v3M12 14v2",
  image: "M4 4h16v16H4zM4 17l5-5 4 4 3-3 4 5M14 8h1",
  expand: "M4 10V4h6M14 4h6v6M4 14v6h6m10-6v6h-6",
  info: "M21 12a9 9 0 1 1-18 0 9 9 0 1 1 18 0M12 11v5m0-9v.3",
  more: "M5 12h.2M12 12h.2M19 12h.2",
  copy: "M8 8h12v12H8zM16 8V4H4v12h4",
  line: "m3 13 5 0 3-8 4 14 2-6h4",
  list: "M9 6h11M9 12h11M9 18h11M4 6h.5M4 12h.5M4 18h.5",
  bars: "M5 4v16M11 8v12M17 11v9",
  arrow: "M4 12h16m-6-6 6 6-6 6",
}
export type IconName = keyof typeof paths
export function Icon({ name, size = 17 }: { name: IconName; size?: number }) {
  return (
    <svg
      aria-hidden="true"
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      stroke-width={name === "more" ? 3.5 : 1.85}
      stroke-linecap="round"
      stroke-linejoin="round"
    >
      <path d={paths[name]} />
    </svg>
  )
}
export { statuses }
export function Mark({ value, decorative = false }: { value: Verdict; decorative?: boolean }) {
  return (
    <span
      role={decorative ? undefined : "img"}
      aria-hidden={decorative || undefined}
      aria-label={decorative ? undefined : statuses[value]}
      class={`mark ${value}`}
    >
      <Icon name={value} size={15} />
    </span>
  )
}
export function Badge({ value }: { value: Verdict }) {
  return (
    <span class={`badge ${value}`}>
      <Mark value={value} decorative />
      {statuses[value]}
    </span>
  )
}
export function Modal({
  title,
  children,
  onClose,
  wide = false,
}: {
  title: string
  children: ComponentChildren
  onClose: () => void
  wide?: boolean
}) {
  const ref = useRef<HTMLDialogElement>(null)
  useEffect(() => {
    const dialog = ref.current!
    dialog.showModal()
    // A review opens at its start. Its approval is never the first thing in reach.
    const focus = dialog.querySelector("textarea,input:not([type=hidden], [data-approval])") as HTMLElement | null
    focus?.focus()
    return () => dialog.close()
  }, [])
  return (
    <dialog
      ref={ref}
      class={wide ? "wide" : ""}
      aria-label={title}
      onCancel={(e) => {
        e.preventDefault()
        onClose()
      }}
      onClick={(e) => {
        if (e.target === ref.current) {
          const r = ref.current!.getBoundingClientRect()
          if (e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom)
            onClose()
        }
      }}
    >
      <div class="modal-head">
        <h2>{title}</h2>
        <button class="icon" aria-label="Close" onClick={onClose}>
          <Icon name="cross" size={20} />
        </button>
      </div>
      {children}
    </dialog>
  )
}
export function Notice({ children, kind = "info" }: { children: ComponentChildren; kind?: string }) {
  return (
    <div class={`notice ${kind}`} role={kind === "error" ? "alert" : "note"}>
      <Icon name="info" />
      <span>{children}</span>
    </div>
  )
}
const ownKey = () => ({
  "X-QA-Key": document.querySelector<HTMLMetaElement>('meta[name="qa-key"]')!.content,
})
/** Reports each phase of a live response. Its last event carries the result. */
async function lastEvent(body: ReadableStream<BufferSource>, progress: (message: string) => void) {
  const reader = body.pipeThrough(new TextDecoderStream()).getReader()
  const interrupted = new TypeError("The response ended without a result.")
  let text = ""
  try {
    for (;;) {
      const { value, done } = await reader.read()
      // The server sends small, single-line events with a final result.
      if (done || text.length + value.length > 65536) throw interrupted
      const events = (text += value).split("\n\n")
      text = events.pop()!
      for (const event of events) {
        if (!event.startsWith("data: ")) throw interrupted
        const data = JSON.parse(event.slice("data: ".length))
        if ("result" in data) return data.result
        if (typeof data.progress !== "string") throw interrupted
        progress(data.progress)
      }
    }
  } catch {
    // Drop a malformed response without displaying the raw parser error.
    void reader.cancel().catch(() => {})
    throw interrupted
  } finally {
    reader.releaseLock()
  }
}
export const api = async <T = any,>(
  path: string, payload?: unknown, signal?: AbortSignal, progress?: (message: string) => void,
): Promise<T> => {
  const headers: Record<string, string> = ownKey()
  if (progress) headers.Accept = "text/event-stream"
  if (payload !== undefined) headers["Content-Type"] = "application/json"
  const res = await fetch("/api/" + path, {
    headers,
    signal,
    method: payload === undefined ? "GET" : "POST",
    body: payload === undefined ? undefined : JSON.stringify(payload),
  })
  if (res.ok && progress && res.headers.get("Content-Type")?.startsWith("text/event-stream"))
    return lastEvent(res.body!, progress)
  const data = await res.json()
  if (!res.ok) throw new Error(data.error || "Request failed.")
  return data
}
export type Copy = { text: string; tag?: string }
/**
 * Reads the current response, but transfers it only if it differs from `held`.
 * The tag is computed from the text this window received, so a match always
 * means the server would send exactly that text again. Browsers offer no digest
 * over plain HTTP to another host. Such a window always gets the full response.
 */
export async function readCopy(path: string, held?: Copy, signal?: AbortSignal): Promise<Copy> {
  const res = await fetch("/api/" + path, {
    headers: { ...ownKey(), ...(held?.tag && { "If-None-Match": held.tag }) },
    signal,
  })
  if (held?.tag && res.status === 304) return held
  const text = await res.text()
  if (!res.ok) throw new Error(JSON.parse(text).error || "Request failed.")
  if (!crypto.subtle) return { text }
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text))
  return { text, tag: `"${btoa(String.fromCharCode(...new Uint8Array(digest)))}"` }
}
export function message(e: unknown) {
  return e instanceof Error ? e.message : "Please try again."
}
export const displayDate = (s: string) =>
  new Date(s).toLocaleString("en-GB", { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" })
export function duration(ms: number) {
  const tenths = Math.max(0, Math.round(ms / 100))
  if (tenths < 600) return (tenths / 10).toFixed(1) + "s"
  const seconds = Math.round(ms / 1000)
  return Math.floor(seconds / 60) + "m " + (seconds % 60) + "s"
}
export const findingLink = (id: string, ref: string) => "#runs/" + id + "/" + encodeURIComponent(ref)
export const targetLabel = (s: string) => {
  try {
    const url = new URL(s)
    return url.host + (url.pathname === "/" ? "" : url.pathname)
  } catch {
    return s
  }
}
export function reuseRequirement({ target, goal }: { target: string; goal: string }, source: CollectionItem) {
  return { reuse: { target, goal, source } }
}
export function jumpTo(id: string) {
  const section = document.getElementById(id)
  section?.focus({ preventScroll: true })
  section?.scrollIntoView({ block: "start" })
}

export type OpenTest = {
  localProject?: boolean
  reviewHint?: string
  configureSetup?: boolean
  reuse?: { target: string; goal: string; source: CollectionItem }
  addedCriterion?: boolean
  describe?: boolean
  preview?: { plan: Plan; token: string; verifyAs?: string }
  /** The chosen name if this run should be saved and replayed. */
  verifyAs?: string
  collections?: string[]
  input?: string | object
  inputKeys?: string[]
  previous?: string
  saved?: string
  name?: string
}
export type Open = (options: OpenTest) => void
export type Refresh = () => Promise<void>
