import { widthsLabel } from "../src/scopes.ts"
import { useState } from "preact/hooks"
import type { Catalog, Collection, CollectionItem } from "../src/model.ts"
import { acceptanceItems } from "../src/criteria.ts"
import { needsAttention } from "../src/history-view.ts"
import { byRequirement } from "../src/requirements.ts"
import { requirementTitle, requirementExcerpt, testOutcomes } from "../src/overview.ts"
import { ExportDialog } from "./export.tsx"
import { RunMark } from "./run-mark.tsx"
import { Trends } from "./trends.tsx"
import { BatchProgress, StartBatch } from "./batch.tsx"
import { count } from "./agent-work.tsx"
import { appLink, facts } from "./saved-facts.ts"
import {
  api,
  Badge,
  displayDate,
  duration,
  Icon,
  Mark,
  message,
  Modal,
  Notice,
  targetLabel,
  reuseRequirement,
  statuses,
  type Open,
  type Refresh,
} from "./ui.tsx"

type Shared = { data: Catalog; refresh: Refresh }
type Context = Shared & { open: Open }
type Closing = { close: () => void }

export function UnavailableTests({ names }: { names: string[] }) {
  if (!names.length) return null
  return (
    <Notice kind="warn">
      <strong>
        {names.length === 1 ? "One saved test is unavailable" : names.length + " saved tests are unavailable"}
      </strong>
      <br />
      {names.join(", ")}
      <br />
      All files are untouched. If another runner saved these tests, update and restart this app. Otherwise
      check the local test files.
    </Notice>
  )
}
export function belongs(g: Collection, item: CollectionItem) {
  return "run" in item ? g.runs.includes(item.run) : g.tests.includes(item.test)
}
export function applies(all: Collection[], scope: string, item: CollectionItem) {
  if (scope === "*") return !all.some((g) => belongs(g, item))
  const group = all.find((g) => g.id === scope)
  return !group || belongs(group, item)
}
export function CollectionFilter({
  all,
  value,
  change,
}: {
  all: Collection[]
  value: string
  change: (value: string) => void
}) {
  if (!all.length) return null
  return (
    <select
      class="collection-filter"
      aria-label="Filter by collection"
      value={value}
      onChange={(e) => change(e.currentTarget.value)}
    >
      <option value="">All collections</option>
      <option value="*">Unassigned</option>
      {all.map((g) => (
        <option key={g.id} value={g.id}>
          {g.title}
        </option>
      ))}
    </select>
  )
}

function useEdit(refresh: Refresh, close: () => void) {
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState("")
  async function submit(raw: object, next?: (result: Collection) => void) {
    setBusy(true)
    try {
      const result = await api("collections", raw)
      await refresh()
      close()
      next?.(result)
    } catch (error) {
      setErr(message(error))
    } finally {
      setBusy(false)
    }
  }
  return { busy, submit, notice: err && <Notice kind="error">{err}</Notice> }
}
function toggle(ids: string[], id: string) {
  return ids.includes(id) ? ids.filter((i) => i !== id) : [...ids, id]
}

function Assign({ item, data, close, refresh }: Shared & Closing & { item: CollectionItem }) {
  const [from] = useState(() => data.collections.filter((g) => belongs(g, item)).map((g) => g.id))
  const [ids, set] = useState(from)
  const [create, newTitle] = useState("")
  const { busy, notice, submit } = useEdit(refresh, close)
  return (
    <Modal title={"Organize " + ("run" in item ? "run" : "saved test")} onClose={close}>
      <form
        class="modal-body"
        onSubmit={(e) => {
          e.preventDefault()
          void submit({ op: "assign", item, from, ids, create: create.trim() || undefined })
        }}
      >
        <p>Group related work by feature, release or requirement. You can choose more than one collection.</p>
        {!!data.collections.length && (
          <div class="pick-list">
            {data.collections.map((g) => (
              <label key={g.id}>
                <input type="checkbox" checked={ids.includes(g.id)} onChange={() => set(toggle(ids, g.id))} />
                <span>
                  {g.title}
                  <small>
                    {count(g.tests.length, "saved test")} · {count(g.runs.length, "run")}
                  </small>
                </span>
              </label>
            ))}
          </div>
        )}
        <label>
          New collection
          <input
            value={create}
            onInput={(e) => newTitle(e.currentTarget.value)}
            maxLength={100}
            placeholder="e.g. Search and filters"
          />
        </label>
        {notice}
        <div class="footer">
          <button type="button" class="btn" onClick={close}>
            Cancel
          </button>
          <button
            type="submit"
            class="btn primary"
            disabled={busy || (!data.collections.length && !create.trim())}
          >
            {create.trim() ? "Create and add" : "Save changes"}
          </button>
        </div>
      </form>
    </Modal>
  )
}

export function Organize({ data, item, refresh }: Shared & { item: CollectionItem }) {
  const [show, set] = useState(false)
  const run = "run" in item ? data.runs.find((r) => r.id === item.run) : undefined
  const inGroups = data.collections.filter((g) => belongs(g, item))
  return (
    <div class="memberships">
      {inGroups.map((g) => (
        <a key={g.id} href={"#collections/" + g.id}>
          <Icon name="folder" size={14} />
          {g.title}
        </a>
      ))}
      <button class="link" onClick={() => set(true)}>
        <Icon name={inGroups.length ? "edit" : "folder"} size={14} />
        {inGroups.length ? "Organize" : "Add to collection"}
      </button>
      {run?.ended && <RunMark run={run} runs={data.runs} refresh={refresh} />}
      {show && <Assign item={item} data={data} refresh={refresh} close={() => set(false)} />}
    </div>
  )
}

function Info({ group, refresh, close }: Closing & { group?: Collection; refresh: Refresh }) {
  const [original] = useState(group)
  const [title, setTitle] = useState(group?.title ?? "")
  const [description, setDescription] = useState(group?.description ?? "")
  const [remove, setRemove] = useState(false)
  const { busy, notice, submit } = useEdit(refresh, close)
  const op = remove ? "delete" : original ? "edit" : "create"
  return (
    <Modal
      title={remove ? "Delete collection?" : original ? "Edit collection" : "New collection"}
      onClose={close}
    >
      <form
        class="modal-body"
        onSubmit={(e) => {
          e.preventDefault()
          void submit(
            { op, id: original?.id, revision: original?.revision, ...(!remove && { title, description }) },
            (g) => {
              location.hash = remove ? "collections" : "collections/" + g.id
            },
          )
        }}
      >
        {remove ? (
          <p>
            Delete <b>{title}</b>? The saved tests, runs and evidence stay on this computer.
          </p>
        ) : (
          <>
            <label>
              Name
              <input
                value={title}
                required
                maxLength={100}
                placeholder="e.g. Search and filters"
                onInput={(e) => setTitle(e.currentTarget.value)}
              />
            </label>
            <label>
              Description (optional)
              <textarea
                rows={3}
                maxLength={800}
                value={description}
                placeholder="Which requirement or release are you checking?"
                onInput={(e) => setDescription(e.currentTarget.value)}
              />
            </label>
          </>
        )}
        {notice}
        <div class="footer">
          {original && !remove && (
            <button type="button" class="link remove-group" onClick={() => setRemove(true)}>
              Delete collection
            </button>
          )}
          <div class="grow" />
          <button type="button" class="btn" onClick={remove ? () => setRemove(false) : close}>
            Cancel
          </button>
          <button
            type="submit"
            class={"btn " + (remove ? "danger" : "primary")}
            disabled={busy || (!remove && !title.trim())}
          >
            {remove ? "Delete" : original ? "Save changes" : "Create collection"}
          </button>
        </div>
      </form>
    </Modal>
  )
}

function Members({ data, group, refresh, close }: Shared & Closing & { group: Group }) {
  const [original] = useState(group)
  const [runs, setRuns] = useState(group.runs)
  const [tests, setTests] = useState(group.tests)
  const [saved, tab] = useState(!!data.cases.length || !!group.tests.length)
  const [query, search] = useState("")
  const { busy, notice, submit } = useEdit(refresh, close)
  const terms = query.toLowerCase().trim().split(/\s+/)
  const ids = saved ? tests : runs
  const set = saved ? setTests : setRuns
  const items = saved
    ? [
        ...original.status.tests
          .filter((t) => t.unavailable)
          .map((t) => ({
            key: t.name,
            head: t.name,
            target: "",
            goal: "Unavailable. Uncheck to remove it from this collection.",
            verdict: undefined,
          })),
        ...data.cases.map((t) => ({
          key: t.name,
          head: t.name,
          target: t.request.target,
          goal: t.request.goal,
          verdict: t.latest?.verdict,
        })),
      ]
    : data.runs.map((r) => ({
        key: r.id,
        head: displayDate(r.started),
        target: r.target,
        goal: r.goal,
        verdict: r.verdict,
      }))
  const shown = items.filter((t) =>
    terms.every((term) =>
      [t.key, t.goal, t.head, t.target, t.verdict].join(" ").toLowerCase().includes(term),
    ),
  )
  const all = shown.every((t) => ids.includes(t.key))
  return (
    <Modal title="Manage collection" onClose={close}>
      <div class="modal-body">
        <div class="row wrap spread">
          <div class="segmented">
            {[true, false].map((t) => (
              <button
                key={String(t)}
                aria-pressed={t === saved}
                class={t === saved ? "selected" : ""}
                onClick={() => {
                  tab(t)
                  search("")
                }}
              >
                {t ? "Saved tests" : "Runs"} · {t ? tests.length : runs.length}
              </button>
            ))}
          </div>
          {!!shown.length && (
            <button
              class="link"
              onClick={() =>
                set(
                  all
                    ? ids.filter((id) => !shown.some((t) => t.key === id))
                    : [...new Set([...ids, ...shown.map((t) => t.key)])],
                )
              }
            >
              {all ? "Deselect" : "Select"} {shown.length} shown
            </button>
          )}
        </div>
        <label class="search member-search">
          <Icon name="find" size={16} />
          <input
            type="search"
            aria-label="Search items"
            placeholder={saved ? "Find saved tests" : "Find past runs"}
            value={query}
            onInput={(e) => search(e.currentTarget.value)}
          />
        </label>
        {shown.length ? (
          <div class="pick-list" key={String(saved)}>
            {shown.map((t) => (
              <label key={t.key}>
                <input
                  type="checkbox"
                  checked={ids.includes(t.key)}
                  onChange={() => set(toggle(ids, t.key))}
                />
                <span>
                  {t.head}
                  {t.target && " · " + targetLabel(t.target)}
                  <small>{requirementTitle(t.goal)}</small>
                </span>
                {t.verdict && <Mark value={t.verdict} />}
              </label>
            ))}
          </div>
        ) : (
          <p class="muted">{items.length ? "Nothing matches your search." : "No items here yet."}</p>
        )}
        <p class="minor">Adding a saved test also groups its future runs. Choose past runs separately.</p>
        {notice}
        <div class="footer">
          <button class="btn" onClick={close}>
            Cancel
          </button>
          <button
            class="btn primary"
            disabled={busy}
            onClick={() =>
              submit({ op: "members", id: original.id, revision: original.revision, runs, tests })
            }
          >
            Save changes
          </button>
        </div>
      </div>
    </Modal>
  )
}
// Two versions of a story often start with the same sentence. Surface
// a distinguishing clause without inventing a title for either version.
function distinguish(goals: string[]) {
  const titles = new Map<string, string[]>()
  for (const goal of goals) {
    const heading = requirementTitle(goal)
    const peers = titles.get(heading) ?? []
    peers.push(goal)
    titles.set(heading, peers)
  }
  const hints = new Map<string, string>()
  for (const peers of titles.values()) {
    if (peers.length < 2) continue
    const clauses = peers.map(acceptanceItems)
    const counts = new Map<string, number>()
    for (const set of clauses) for (const text of set) counts.set(text, (counts.get(text) ?? 0) + 1)
    for (const [i, goal] of peers.entries()) {
      const items = clauses[i]!
      const extra = items.find((item) => counts.get(item) === 1)
      const count = items.length === 1 ? "1 acceptance criterion" : items.length + " acceptance criteria"
      if (items.length) hints.set(goal, count + (extra ? " · " + requirementTitle(extra) : ""))
      else {
        const rest = goal.slice(requirementTitle(goal).replace(/…$/, "").length).trim()
        if (rest) hints.set(goal, requirementTitle(rest))
      }
    }
  }
  return hints
}
function RunHistory({ runs, open, id }: { runs: Catalog["runs"]; open: Open; id: string }) {
  const [attention, setAttention] = useState(false)
  const [limit, more] = useState(20)
  const [grouped, setGrouped] = useState<boolean>()
  const requirements = byRequirement(runs)
  const runById = new Map(runs.map((r) => [r.id, r]))
  const hints = distinguish(requirements.map((g) => g.goal))
  const overlap = requirements.some((g) => g.latest.length > 1 || g.latest[0]!.runs > 1)
  const byGoal = requirements.length > 0 && (grouped ?? (overlap && runs.every((r) => !!r.ended)))
  const include = (r: Pick<Catalog["runs"][number], "verdict">) => !attention || needsAttention(r.verdict)
  const recent = runs.filter(include)
  const briefs = requirements
    .map((g) => ({ ...g, latest: g.latest.filter(include) }))
    .filter((g) => g.latest.length)
  const size = byGoal ? briefs.length : recent.length
  const modes = {
    agent: "Agent test",
    retest: "Agent recheck",
    recording: "Recorded test",
    checks: "Local checks",
  }
  return (
    <section class="group-panel group-history">
      <div class="row wrap spread">
        <h2>
          Run history <span class="count">{runs.length}</span>
        </h2>
        {requirements.length > 0 && (
          <div class="segmented">
            <button class={byGoal ? "selected" : ""} aria-pressed={byGoal} onClick={() => setGrouped(true)}>
              By requirement
            </button>
            <button
              class={!byGoal ? "selected" : ""}
              aria-pressed={!byGoal}
              onClick={() => setGrouped(false)}
            >
              All runs
            </button>
          </div>
        )}
        {!!runs.length && (
          <label class="checkbox">
            <input type="checkbox" checked={attention} onChange={() => setAttention(!attention)} />
            Needs attention
          </label>
        )}
      </div>
      {byGoal && (
        <p>
          The latest completed run sets the status for each requirement and environment. Earlier runs can use
          different plans and test data.
          {attention && " Expand earlier runs to see the full history, including passes."}
        </p>
      )}
      {byGoal
        ? briefs.slice(0, limit).map(({ goal, latest }) => (
            <section key={goal} class="brief-results">
              <div class="row spread wrap">
                {goal === requirementTitle(goal) ? (
                  <h3>{goal}</h3>
                ) : (
                  <details>
                    <summary>{requirementTitle(goal)}</summary>
                    <p>{goal}</p>
                  </details>
                )}
                <button
                  class="link"
                  onClick={() =>
                    open({
                      ...reuseRequirement({ ...latest[0]!, goal }, { run: latest[0]!.id }),
                      collections: [id],
                    })
                  }
                >
                  <Icon name="copy" size={14} /> Reuse requirement
                </button>
              </div>
              {hints.has(goal) && <p class="brief-hint">{hints.get(goal)}</p>}
              {latest.map((r) => {
                const entry = (itemId: string, earlier = false) => {
                  const item = runById.get(itemId)!
                  const mode = item.mode && modes[item.mode]
                  return (
                    <a
                      key={item.id}
                      class={"group-entry run-entry" + (earlier ? " earlier" : "")}
                      href={"#runs/" + item.id}
                    >
                      <Badge value={item.verdict} />
                      <div>
                        <strong>
                          {earlier
                            ? item.mark?.title || mode || targetLabel(item.target)
                            : targetLabel(item.target) + (item.mark?.title ? " · " + item.mark.title : "")}
                        </strong>
                        <p>
                          {widthsLabel(item.widths)}
                          {mode && (!earlier || item.mark?.title) && " · " + mode}
                          {item.durationMs !== undefined && " · " + duration(item.durationMs)}
                          {item.mark?.correction && " · Expectation withdrawn"}
                          {!earlier && r.runs > 1 && " · Latest of " + r.runs}
                        </p>
                      </div>
                      <time>{displayDate(item.started)}</time>
                      <Icon name="right" size={16} />
                    </a>
                  )
                }
                return (
                  <div key={r.id} class="site-results">
                    {entry(r.id)}
                    {(r.earlierWidths || Object.keys(r.otherResults).length > 0) && (
                      <div class="history-links">
                        {r.earlierWidths && (
                          <a class="link" href={"#runs/" + r.earlierWidths.id}>
                            {widthsLabel(r.earlierWidths.widths)} only in earlier runs
                            <span class="sr-only"> on {targetLabel(r.target)}</span>
                          </a>
                        )}
                        {(["fail", "review", "inconclusive", "pass"] as const).map((outcome) => {
                          const earlier = r.otherResults[outcome]
                          if (!earlier) return null
                          return (
                            <a class="link" key={earlier} href={"#runs/" + earlier}>
                              {
                                {
                                  fail: "Earlier failure",
                                  review: "Earlier review",
                                  inconclusive: "Earlier inconclusive run",
                                  pass: "Earlier pass",
                                }[outcome]
                              }
                              <span class="sr-only">
                                {" "}
                                on {targetLabel(r.target)} · {displayDate(runById.get(earlier)!.started)}
                              </span>
                            </a>
                          )
                        })}
                      </div>
                    )}
                    {r.earlier.length > 0 && (
                      <details class="earlier-results">
                        <summary>
                          {count(r.earlier.length, "earlier run")}{" "}
                          <span class="sr-only">on {targetLabel(r.target)}</span>
                        </summary>
                        {r.earlier.map((id) => entry(id, true))}
                      </details>
                    )}
                  </div>
                )
              })}
            </section>
          ))
        : recent.slice(0, limit).map((r) => (
            <a key={r.id} class="group-entry run-entry" href={"#runs/" + r.id}>
              <Badge value={r.verdict} />
              <div>
                <strong>{r.mark?.title || requirementTitle(r.goal)}</strong>
                <p>
                  {targetLabel(r.target)} · {widthsLabel(r.widths)}
                  {r.mark?.correction && " · Expectation withdrawn"}
                </p>
              </div>
              <time>{displayDate(r.started)}</time>
              <Icon name="right" size={16} />
            </a>
          ))}
      {!size && (
        <p>
          {runs.length
            ? "No runs need attention in this view."
            : "Start a test here or select past runs in Manage collection."}
        </p>
      )}
      {size > limit && (
        <button class="link" onClick={() => more(limit + 20)}>
          Show more {byGoal ? "requirements" : "runs"}
        </button>
      )}
    </section>
  )
}

type Group = Catalog["collections"][number]
function savedSummary(status: Group["status"]) {
  const { untested, unavailable, withdrawn, stale } = status.summary
  const breakdown = testOutcomes(status.tests.flatMap((t) => (t.latest ? [t.latest] : [])))
  const parts = breakdown ? [breakdown] : []
  if (untested) parts.push(untested + " untested")
  if (withdrawn) parts.push(withdrawn + " withdrawn")
  if (stale) parts.push(stale + " outdated")
  if (unavailable) parts.push(unavailable + " unavailable")
  return parts.join(" · ")
}
function Target({ data, name }: { data: Catalog; name: string }) {
  const href = appLink(data, name)
  return href ? <a class="group-app" href={href}>{name}</a> : <>{targetLabel(name)}</>
}
function Detail({ data, group, open, refresh }: Context & { group: Group }) {
  const [editing, edit] = useState<"info" | "members" | "batch" | "recheck" | "remaining">()
  const [exporting, setExporting] = useState<"saved" | "runs">()
  const close = () => edit(undefined)
  const stats = group.status.summary
  const tests = group.status.tests
    .flatMap(({ name, latest, needsAttention, withdrawn, stale }) => {
      const item = data.cases.find((c) => c.name === name)
      return item ? [{ ...item, latest, needsAttention, withdrawn, stale }] : []
    })
    .sort((a, b) => Number(b.needsAttention) - Number(a.needsAttention))
  const runs = data.runs.filter((r) => group.runs.includes(r.id))

  return (
    <section class="page collection-page">
      <div class="collection-head">
        <div>
          <h1>{group.title}</h1>
          {group.description && <p class="lede">{group.description}</p>}
          <div class="row wrap minor">
            <code>{group.id}</code>
            <button class="link" onClick={() => edit("info")}>
              <Icon name="edit" size={14} />
              Edit
            </button>
            {runs.some((r) => r.ended && r.verdict !== "cancelled") && (
              <button class="link" onClick={() => setExporting("runs")}>
                <Icon name="export" size={14} /> Export results by requirement
              </button>
            )}
            {group.tests.length > 0 && (
              <button class="link" onClick={() => setExporting("saved")}>
                <Icon name="export" size={14} /> Export saved tests
              </button>
            )}
          </div>
          {exporting && (
            <ExportDialog
              key={group.id + exporting}
              collection={group.id}
              saved={exporting === "saved"}
              close={() => setExporting(undefined)}
            />
          )}
        </div>
        <div class="row wrap">
          <button class="btn" onClick={() => edit("members")}>
            <Icon name="folder" size={16} />
            Manage collection
          </button>
          <button class="btn primary" onClick={() => open({ collections: [group.id] })}>
            <Icon name="plus" size={16} />
            Test a requirement here
          </button>
        </div>
      </div>
      <section class="group-panel saved-group">
        <div class="row spread wrap">
          <div>
            <h2>
              Saved tests <span class="count">{group.tests.length}</span>
            </h2>
            {group.tests.length > 0 && <p class="saved-status">{savedSummary(group.status)}</p>}
          </div>
          {tests.length > 0 && (
            <div class="row wrap batch-actions">
              {stats.untested > 0 && (
                <button class="btn primary" disabled={!!data.active} onClick={() => edit("remaining")}>
                  <Icon name="play" size={15} /> Run remaining
                </button>
              )}
              {stats.attention > 0 && (
                <button
                  class={stats.untested ? "btn" : "btn primary"}
                  disabled={!!data.active}
                  onClick={() => edit("recheck")}
                >
                  <Icon name="refresh" size={15} /> Recheck {count(stats.attention, "test")}
                </button>
              )}
              <button class="btn" disabled={!!data.active} onClick={() => edit("batch")}>
                <Icon name="play" size={15} />
                Run saved tests
              </button>
            </div>
          )}
        </div>
        <UnavailableTests names={group.status.tests.filter((t) => t.unavailable).map((t) => t.name)} />
        {stats.withdrawn && (
          <Notice kind="warn">
            Withdrawn expectations are excluded from batches. Open the original result to check the correction,
            then edit a copy or clear the withdrawal if it was a mistake.
          </Notice>
        )}
        {stats.stale && (
          <Notice kind="warn">
            The setup changed. Review outdated plans and update them before running them again.
          </Notice>
        )}
        <BatchProgress data={data} group={group} refresh={refresh} />
        {tests.map((t) => (
          <article key={t.name} class="group-entry">
            <div>
              <strong>{t.name}</strong>
              <p>{requirementExcerpt(t.request.goal)}</p>
              <p>
                <Target data={data} name={t.request.target} /> · {facts(t)}
              </p>
            </div>
            {t.latest ? (
              <a href={"#runs/" + t.latest.id} class="row link">
                <Badge value={t.latest.verdict} />
                {t.latest.verdict === "review" && t.latest.behavior === "pass"
                  ? "Quality findings"
                  : "Latest result"}
                <span class="sr-only"> for {t.name}</span>
              </a>
            ) : t.withdrawn || t.stale ? (
              <a href={"#runs/" + (t.withdrawn ?? t.stale)!.id} class="row link">
                {t.withdrawn ? "Expectation withdrawn" : "Earlier setup"}
                <span class="sr-only"> for {t.name}</span>
              </a>
            ) : (
              <span class="muted">No result yet</span>
            )}
            <button
              class="btn"
              onClick={() =>
                open({
                  ...(t.withdrawn ? { input: t.request } : { saved: t.name }),
                  collections: [group.id],
                })
              }
            >
              <Icon name={t.withdrawn ? "edit" : "play"} size={14} />
              {t.withdrawn ? "Edit copy" : t.stale ? "Review plan" : "Preview"}
              <span class="sr-only"> {t.name}</span>
            </button>
          </article>
        ))}
        {!group.tests.length && (
          <p>
            <button class="link" onClick={() => edit("members")}>
              Add saved tests
            </button>{" "}
            or save a plan to repeat it here.
          </p>
        )}
      </section>
      <Trends key={group.id} id={group.id} runs={runs} open={open} />
      <RunHistory runs={runs} open={open} id={group.id} />
      {(editing === "batch" || editing === "recheck" || editing === "remaining") && (
        <StartBatch
          group={group}
          data={data}
          refresh={refresh}
          close={close}
          mode={editing}
          review={(saved) => {
            close()
            open({ saved, collections: [group.id] })
          }}
        />
      )}
      {editing === "info" && <Info group={group} close={close} refresh={refresh} />}
      {editing === "members" && <Members group={group} data={data} close={close} refresh={refresh} />}
    </section>
  )
}
export function Collections(props: Context & { selected?: string }) {
  const { data, refresh, selected } = props
  const [create, show] = useState(false)
  const group = data.collections.find((g) => g.id === selected)
  if (group) return <Detail {...props} key={group.id} group={group} />
  return (
    <section class="page">
      <div class="row wrap spread">
        <h1>Collections</h1>
        <button class="btn primary" onClick={() => show(true)}>
          <Icon name="plus" size={16} />
          New collection
        </button>
      </div>
      <p class="lede">Keep requirements, saved tests and their runs together across environments.</p>
      {!data.collections.length && (
        <div class="empty">
          <Icon name="folder" size={32} />
          <h2>Group tests for a feature or release</h2>
          <p>Create a collection here, or choose Add to collection on a result or saved test.</p>
        </div>
      )}
      {!!data.collections.length && (
        <div class="work-surface library-collections">
          {data.collections
            .slice()
            .sort((a, b) => b.updated.localeCompare(a.updated))
            .map((g) => {
              const latest = data.runs.find((r) => g.runs.includes(r.id))
              const unfinished = g.status.summary.passed < g.tests.length
              return (
                <a key={g.id} href={"#collections/" + g.id}>
                  <div>
                    <h2>{g.title}</h2>
                    {g.description && <p>{g.description}</p>}
                  </div>
                  <span>
                    {count(g.tests.length, "saved test")}{" "}
                    {!!g.runs.length && <small>{count(g.runs.length, "run")}</small>}
                  </span>
                  {g.tests.length ? (
                    <span class={unfinished ? "has-open" : ""}>{savedSummary(g.status)}</span>
                  ) : latest ? (
                    <span>
                      {statuses[latest.verdict]} <small>{displayDate(latest.started)}</small>
                    </span>
                  ) : (
                    <span class="muted">No runs yet</span>
                  )}
                  <Icon name="right" size={16} />
                </a>
              )
            })}
        </div>
      )}
      {create && <Info refresh={refresh} close={() => show(false)} />}
    </section>
  )
}
