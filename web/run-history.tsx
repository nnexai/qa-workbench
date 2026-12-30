import { useLayoutEffect, useRef, useState } from "preact/hooks"
import { modes, selectRuns } from "../src/history-view.ts"
import type { Catalog, Listing } from "../src/model.ts"
import { requirementTitle } from "../src/overview.ts"
import { count } from "./agent-work.tsx"
import { applies, CollectionFilter } from "./collections.tsx"
import { revealPanel, sidebar } from "./sidebar.ts"
import { displayDate, duration, Icon, Mark, statuses, targetLabel } from "./ui.tsx"

const size = 10
const days = new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "short" })

// The first two pins are shortcuts. Keep the others in the timeline.
function contents(runs: Listing[]) {
  const dated = runs.filter((r) => !r.mark?.pinned)
  if (!dated.length) return "Pinned"
  const range = days.formatRange(new Date(dated.at(-1)!.started), new Date(dated[0]!.started))
  return dated.length < runs.length ? "Pinned, " + range : range
}

function Item({ r, current, fresh, select }: { r: Listing; current: boolean; fresh: boolean; select: (id: string) => void }) {
  return (
    <button
      data-run={r.id}
      onClick={() => select(r.id)}
      class={"item" + (current ? " active" : "") + (r.mark?.pinned ? " pinned" : "") + (r.mark?.correction ? " withdrawn" : "")}
      aria-current={current}
    >
      <div class="row spread">
        <span class="row">
          <Mark value={r.verdict} />
          {r.mark?.pinned && (
            <span class="pin-mark" title="Pinned">
              <Icon name="pin" size={14} />
            </span>
          )}
          <span class="target-name">{targetLabel(r.target)}</span>
          {fresh && <span class="report-new">New</span>}
        </span>
        <time>{displayDate(r.started)}</time>
      </div>
      <div class="goal">{r.mark?.title || requirementTitle(r.goal)}</div>
      <div class="item-info">
        <span title={`${r.coverage.reached} of ${r.coverage.required} required observations reached`}>
          {r.mark?.correction
            ? "Expectation withdrawn"
            : r.verdict === "fail" && r.counts?.fail
              ? count(r.counts.fail, "failure")
              : r.verdict === "review"
                ? "Needs review"
                : statuses[r.verdict]}
          {r.verdict === "running" && ` · ${r.coverage.reached}/${r.coverage.required}`}
        </span>
        <span>
          {r.mode ? modes[r.mode] : r.previous ? "Recheck" : ""}
          {r.durationMs !== undefined && (r.mode || r.previous ? " · " : "") + duration(r.durationMs)}
        </span>
      </div>
    </button>
  )
}

export function RunHistory({
  runs,
  collections,
  id,
  fresh,
  select,
}: {
  runs: Listing[]
  collections: Catalog["collections"]
  id: string
  fresh: Set<string>
  select: (id: string) => void
}) {
  const [filter, setFilter] = useState("")
  const [query, setQuery] = useState("")
  const [scope, setScope] = useState("all")
  // The first run of the page being read keeps that page in place while new
  // runs arrive. "open" follows the open run and "top" stays at the start.
  const [place, show] = useState("open")
  useLayoutEffect(() => show("open"), [id])
  const items = useRef<HTMLDivElement>(null)
  const focus = useRef<string>()
  // Where the control being used was before it changed the list.
  const used = useRef(0)

  const matches = selectRuns(
    runs.filter((r) => applies(collections, filter, { run: r.id })),
    { query, status: scope === "pinned" ? "all" : scope, pinned: scope === "pinned" },
  )
  const pins = matches.filter((r) => r.mark?.pinned).slice(0, 2)
  const list = [...pins, ...matches.filter((r) => !pins.includes(r))]
  const pages = Array.from({ length: Math.ceil(list.length / size) }, (_, i) =>
    list.slice(i * size, (i + 1) * size),
  )
  const anchor = place === "open" ? id : place
  const page = Math.max(0, pages.findIndex((p) => p.some((r) => r.id === anchor)))
  const visible = pages[page] ?? []
  const following = pages[page + 1]
  const hidden = !visible.some((r) => r.id === id) && runs.some((r) => r.id === id)
  const measure = () => (used.current = document.activeElement?.getBoundingClientRect().top ?? 0)
  function go(page: number) {
    measure()
    show(page > 0 ? pages[page]![0]!.id : "top")
  }

  // Results start on the first page. Without filters, return to the open run.
  function refine(next: { filter?: string; query?: string; scope?: string }) {
    measure()
    const value = { filter, query, scope, ...next }
    setFilter(value.filter)
    setQuery(value.query)
    setScope(value.scope)
    show(value.filter || value.query.trim() || value.scope !== "all" ? "top" : "open")
  }
  useLayoutEffect(() => {
    if (!focus.current) return
    const item = items.current!.querySelector<HTMLElement>(`[data-run="${focus.current}"]`)
    focus.current = undefined
    if (item) revealPanel(item)
  })
  // Beside a long report, a list that grows is held at its end. Follow the
  // control in use if that moves it out of the window.
  useLayoutEffect(() => {
    const control = document.activeElement
    if (!(control instanceof HTMLElement) || !control.closest(".run-history")) return
    if (control.getBoundingClientRect().top < Math.min(0, used.current)) revealPanel(control)
  }, [filter, query, scope, place])
  function move(e: KeyboardEvent) {
    const step = { ArrowDown: 1, ArrowUp: -1 }[e.key]
    if (!step || e.ctrlKey || e.metaKey || e.altKey || e.shiftKey) return
    const run = (e.target as HTMLElement).closest<HTMLElement>("[data-run]")?.dataset.run
    const next = list[list.findIndex((r) => r.id === run) + step]
    if (!run || !next) return
    e.preventDefault()
    const item = items.current!.querySelector<HTMLElement>(`[data-run="${next.id}"]`)
    if (item) return item.focus()
    focus.current = next.id
    go(page + step)
  }

  return (
    <aside class="run-history" aria-labelledby="run-history-title" ref={sidebar}>
      <div class="history-content">
        <div class="row spread">
          <h2 id="run-history-title">Recent runs</h2>
          <span class="count">{list.length}</span>
        </div>
        <label class="search">
          <Icon name="find" size={16} />
          <input
            aria-label="Search runs"
            placeholder="Search runs"
            value={query}
            onInput={(e) => refine({ query: e.currentTarget.value })}
          />
        </label>
        <CollectionFilter all={collections} value={filter} change={(filter) => refine({ filter })} />
        <div class="history-filters row wrap">
          {[
            ["all", "All"],
            ["attention", "Needs attention"],
            ["pass", "Passed"],
            ...(scope === "pinned" || runs.some((r) => r.mark?.pinned) ? [["pinned", "Pinned"]] : []),
          ].map(([value, label]) => (
            <button
              key={value}
              class={scope === value ? "selected" : ""}
              aria-pressed={scope === value}
              onClick={() => refine({ scope: value })}
            >
              {label}
            </button>
          ))}
        </div>
        {pages.length > 1 && (
          <div class="pair-picker history-pages" role="group" aria-label="Recent runs pages">
            <button class="btn icon" aria-label="Previous page" disabled={!page} onClick={() => go(page - 1)}>
              <Icon name="back" />
            </button>
            <select
              aria-label="History page"
              value={String(page)}
              onChange={(e) => go(Number(e.currentTarget.value))}
            >
              {pages.map((runs, i) => (
                <option key={i} value={String(i)}>
                  Page {i + 1} · {contents(runs)}
                </option>
              ))}
            </select>
            <button class="btn icon" aria-label="Next page" disabled={!following} onClick={() => go(page + 1)}>
              <Icon name="arrow" />
            </button>
          </div>
        )}
        {hidden && (
          <button
            class="link history-open"
            onClick={() => {
              focus.current = id
              refine({ filter: "", query: "", scope: "all" })
            }}
          >
            <Icon name="target" size={15} /> Show the open run
          </button>
        )}
        <div class="run-items" ref={items} role="group" aria-label="Runs" onKeyDown={move}>
          {visible.map((r) => (
            <Item key={r.id} r={r} current={r.id === id} fresh={fresh.has(r.id)} select={select} />
          ))}
          {!list.length && <p class="placeholder">No runs match that search.</p>}
        </div>
        {following && (
          <button
            class="link history-more"
            onClick={() => {
              focus.current = following[0]!.id
              go(page + 1)
            }}
          >
            Next {count(following.length, "run")} <Icon name="right" size={14} />
          </button>
        )}
        <p class="sr-only" aria-live="polite">
          {count(list.length, "run")}
          {pages.length > 1 && `, page ${page + 1} of ${pages.length}`}
        </p>
      </div>
    </aside>
  )
}
