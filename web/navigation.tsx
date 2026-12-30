import { useId, useLayoutEffect, useRef, useState } from "preact/hooks"
import type { Catalog } from "../src/model.ts"
import { tabs, workspace, type Place, type Tab, type Tool } from "./routes.ts"
import { Icon, Mark } from "./ui.tsx"

const tabLinks: Record<Tab, string> = { apps: "#apps", results: "#runs", tests: "#saved" }
const page = (current: boolean) => (current ? "page" : undefined)

export function Header({ at, data }: { at: Place; data?: Catalog }) {
  return (
    <header class="top">
      <div class="shell">
        <a class="brand" href="#apps">
          <img width="31" height="31" src="/mark.svg" alt="" />
          QA Workbench
        </a>
        <nav class="main-tabs" aria-label="Main">
          {(Object.keys(tabs) as Tab[]).map((key) => (
            <a key={key} href={tabLinks[key]} aria-current={page(at === key)}>{tabs[key]}</a>
          ))}
        </nav>
        <Status data={data} />
        <Workspace at={at} />
      </div>
    </header>
  )
}

function Status({ data }: { data?: Catalog }) {
  if (data?.checking) {
    const { multiple, id, stopping } = data.checking
    return (
      <a class="link header-status" title={multiple ? "View current reports" : "View current report"}
        href={multiple ? "#runs" : "#runs/report/" + id}>
        <Mark value="running" decorative />
        {stopping ? "Stopping" : "Running"}
      </a>
    )
  }
  if (data?.active)
    return (
      <a class="link header-status" title="View current run" href={"#runs/" + data.active}>
        <Mark value="running" decorative />
        Running
      </a>
    )
  if (data?.planning) {
    const review = data.planning.stage === "review"
    return (
      <a
        class="link header-status"
        title={review ? "Review proposed plan" : "View planning progress"}
        href={"#planning/" + data.planning.id}
      >
        <Mark value={review ? "review" : "running"} decorative />
        {review ? "Plan ready" : "Planning"}
      </a>
    )
  }
  return (
    <span class="local header-status">
      <span class="dot pass" />
      Local
    </span>
  )
}

// These are links to pages, so this is a disclosure and not an ARIA menu. Tab
// works as usual and the arrow keys are a shortcut.
function Workspace({ at }: { at: Place }) {
  const [open, setOpen] = useState(false)
  const id = useId()
  const box = useRef<HTMLElement>(null)
  const trigger = useRef<HTMLButtonElement>(null)
  const goTo = useRef<"first" | "last">()
  const links = () => [...box.current!.querySelectorAll("a")]
  function close() {
    setOpen(false)
    trigger.current?.focus()
  }
  // Before paint, so a quick second key press finds the focus in the menu.
  useLayoutEffect(() => {
    if (!open) return
    if (goTo.current) links().at(goTo.current === "first" ? 0 : -1)?.focus()
    goTo.current = undefined
    const outside = (e: Event) => {
      if (!box.current?.contains(e.target as Node)) setOpen(false)
    }
    const escape = (e: KeyboardEvent) => {
      if (e.key === "Escape") close()
    }
    const leave = () => setOpen(false)
    document.addEventListener("pointerdown", outside)
    document.addEventListener("focusin", outside)
    document.addEventListener("keydown", escape)
    addEventListener("hashchange", leave)
    return () => {
      document.removeEventListener("pointerdown", outside)
      document.removeEventListener("focusin", outside)
      document.removeEventListener("keydown", escape)
      removeEventListener("hashchange", leave)
    }
  }, [open])
  function arrows(e: KeyboardEvent) {
    if (!["ArrowDown", "ArrowUp", "Home", "End"].includes(e.key)) return
    const all = open ? links() : []
    const index = all.indexOf(document.activeElement as HTMLAnchorElement)
    if (index < 0 && (e.key === "Home" || e.key === "End")) return
    e.preventDefault()
    if (!open) {
      goTo.current = e.key === "ArrowDown" ? "first" : "last"
      return setOpen(true)
    }
    const step = e.key === "ArrowDown" ? index + 1 : index < 0 ? -1 : index - 1
    all.at(e.key === "Home" ? 0 : e.key === "End" ? -1 : step % all.length)!.focus()
  }
  return (
    <nav class="workspace-menu" aria-label="Workspace" ref={box} onKeyDown={arrows}>
      <button
        ref={trigger}
        aria-expanded={open}
        aria-controls={open ? id : undefined}
        aria-current={at in workspace ? "true" : undefined}
        onClick={() => setOpen(!open)}
      >
        Workspace
        <Icon name="down" size={14} />
      </button>
      {open && (
        <ul id={id}>
          {(Object.keys(workspace) as Tool[]).map((key) => (
            <li key={key}>
              <a href={"#" + key} aria-current={page(at === key)} onClick={close}>
                <strong>{workspace[key][0]}</strong>
                <small>{workspace[key][1]}</small>
              </a>
            </li>
          ))}
        </ul>
      )}
    </nav>
  )
}

export function TestsNav({ collections }: { collections: boolean }) {
  return (
    <nav class="subnav" aria-label="Tests">
      <a href="#saved" aria-current={page(!collections)}>Saved tests</a>
      <a href="#collections" aria-current={page(collections)}>Collections</a>
    </nav>
  )
}
