import { useEffect, useId, useRef, useState } from "preact/hooks"
import type { androidList } from "../src/android/registry.ts"
import { matchesCase, search } from "../src/history-view.ts"
import { fromRequest } from "../src/journey.ts"
import type { Catalog } from "../src/model.ts"
import { count } from "./agent-work.tsx"
import { applies, Organize, UnavailableTests } from "./collections.tsx"
import { firstCheckRoute } from "./first-check.tsx"
import { appLink, evidence, facts, kindOf, type SavedTest } from "./saved-facts.ts"
import {
  api,
  displayDate,
  Icon,
  Mark,
  message,
  Modal,
  Notice,
  reuseRequirement,
  targetLabel,
  type Open,
  type Refresh,
} from "./ui.tsx"

type Shared = { data: Catalog; open: Open; refresh: Refresh }

const states: Record<string, { label: string; has: (t: SavedTest) => boolean }> = {
  attention: { label: "Needs attention", has: (t) => !!evidence(t)?.attention },
  unrun: { label: "Not run yet", has: (t) => !t.latest },
}
const kinds: typeof states = {
  browser: { label: "Browser tests", has: (t) => kindOf(t) === "browser" },
  api: { label: "API tests", has: (t) => kindOf(t) === "api" },
  model: { label: "Uses a model", has: (t) => kindOf(t) === "model" },
}
const inGroup = "collection/"
const unassigned = inGroup + "*"
const androidHome = "#runs/android"

type View = { query: string; show: string; target: string }
const everything: View = { query: "", show: "", target: "" }
// Opening a result and coming back should return to the same list.
let kept = everything

function filterCases({ cases, collections }: Catalog, { query, show, target }: View) {
  const matches = matchesCase(query)
  const has = (states[show] ?? kinds[show])?.has
  const scope = show.startsWith(inGroup) ? show.slice(inGroup.length) : ""
  return cases.filter(
    (c) =>
      applies(collections, scope, { test: c.name }) &&
      (!target || c.request.target === target) &&
      (!has || has(c)) &&
      matches(c),
  )
}

/** Apps first, then built-in examples and anything without a page of its own. */
function byApp(data: Catalog, list: SavedTest[]) {
  const other = (name: string) => Number(!appLink(data, name))
  return [...new Set(list.map((c) => c.request.target))]
    .sort((a, b) => other(a) - other(b) || a.localeCompare(b))
    .map((name) => ({
      name,
      tests: list
        .filter((c) => c.request.target === name)
        .sort((a, b) => a.name.localeCompare(b.name, "en", { numeric: true })),
    }))
}

type Android = ReturnType<typeof androidList>
type Phone = Android["journeys"][number]

// Read on the first search that needs it, then again only when the tester
// returns to this window. Typing never asks the server.
function useAndroid(needed: boolean) {
  const [wanted, setWanted] = useState(needed)
  const [android, setAndroid] = useState<Android>()
  const [error, setError] = useState("")
  const [attempt, setAttempt] = useState(0)
  if (needed && !wanted) setWanted(true)
  useEffect(() => {
    if (!wanted) return
    let request: AbortController | undefined
    async function read() {
      request?.abort()
      const { signal } = (request = new AbortController())
      try {
        const next = await api<Android>("android", undefined, signal)
        if (signal.aborted) return
        setAndroid(next)
        setError("")
      } catch (e) {
        if (!signal.aborted) setError(message(e))
      }
    }
    void read()
    addEventListener("focus", read)
    return () => {
      removeEventListener("focus", read)
      request?.abort()
    }
  }, [wanted, attempt])
  const retry = () => {
    setError("")
    setAttempt(attempt + 1)
  }
  return { android, error: needed ? error : "", retry, reading: needed && !android && !error }
}

export function Saved({ data, open, refresh }: Shared) {
  const [view, setView] = useState(kept)
  const [remove, setRemove] = useState("")
  const [removed, setRemoved] = useState("")
  const title = useRef<HTMLHeadingElement>(null)
  // The button that opened the dialog is gone, so focus cannot return to it.
  useEffect(() => {
    if (removed) title.current?.focus()
  }, [removed])
  const { cases, collections } = data
  const targets = [...new Set(cases.map((c) => c.request.target))].sort()
  const target = targets.includes(view.target) ? view.target : ""
  const group = collections.find((g) => inGroup + g.id === view.show)
  const show = group || states[view.show] || kinds[view.show] || view.show === unassigned ? view.show : ""
  // Journeys have no environment, collection or test kind. Include them in
  // plain searches and show them immediately in an Android-only workspace.
  const includeAndroid = !show && !target && (!cases.length || !!view.query.trim())
  const { android, error, retry, reading } = useAndroid(includeAndroid)
  const searchable = !!cases.length || !!android?.journeys.length || (reading && !!view.query)
  const query = searchable ? view.query : ""
  const list = filterCases(data, { query, show, target })
  const matches = search(query)
  const phones = includeAndroid
    ? (android?.journeys ?? []).filter((j) => matches([j.title, j.name, j.package, "Android"]))
    : []
  const shown = list.length + phones.length
  const unreadable = includeAndroid ? (android?.unavailable ?? []).filter((name) => !shown || matches([name])) : []
  const empty = !shown && !reading && !error
  const change = (next: Partial<View>) => {
    setRemoved("")
    setView((kept = { ...view, ...next }))
  }
  return (
    <section class="page library">
      <div class="row wrap spread">
        <h1 ref={title} tabIndex={-1}>Saved tests</h1>
        <button class="btn primary" onClick={() => open({})}>
          <Icon name="plus" size={16} />
          Test a requirement
        </button>
      </div>
      <p class="lede">
        Repeat the same checks without planning them again. Android journeys stay{" "}
        <a class="link" href={androidHome}>with their app</a>.
      </p>
      <UnavailableTests names={data.unavailableCases} />
      {searchable && (
        <div class="library-filters">
          <label class="search">
            <Icon name="find" size={16} />
            <input
              type="search"
              aria-label="Search saved tests"
              placeholder="Search saved tests"
              value={view.query}
              onInput={(e) => change({ query: e.currentTarget.value })}
            />
            <span class="count" aria-live="polite" aria-label={shown + " shown"}>{shown}</span>
          </label>
          {cases.length > 0 && (
            <select aria-label="Filter saved tests" value={show} onChange={(e) => change({ show: e.currentTarget.value })}>
              <option value="">All tests</option>
              {[states, kinds].flatMap(Object.entries<(typeof states)[string]>).map(([id, f]) => (
                <option key={id} value={id}>{f.label} ({cases.filter(f.has).length})</option>
              ))}
              {!!collections.length && (
                <optgroup label="Collections">
                  {collections.map((g) => <option key={g.id} value={inGroup + g.id}>{g.title}</option>)}
                  <option value={unassigned}>Unassigned</option>
                </optgroup>
              )}
            </select>
          )}
          {targets.length > 1 && (
            <select aria-label="Filter by environment" value={target} onChange={(e) => change({ target: e.currentTarget.value })}>
              <option value="">All environments</option>
              {targets.map((t) => <option key={t} value={t}>{targetLabel(t)}</option>)}
            </select>
          )}
        </div>
      )}
      {group && (
        <p class="library-group">
          <a class="link" href={"#collections/" + group.id}>
            <Icon name="folder" size={15} /> Open {group.title}
          </a>
        </p>
      )}
      <p class="library-removed" role="status">{removed && removed + " was removed. Its runs are still in Results."}</p>
      {error && (
        <Notice kind="error">
          Android journeys could not be read. {error} <button class="link" onClick={retry}>Try again</button>
        </Notice>
      )}
      {reading && !shown && <p class="library-reading" role="status">Reading Android apps…</p>}
      {empty && (!!cases.length || !!query.trim()) && (
        <div class="work-surface library-none">
          <p>
            {unreadable.length ? "No matches in the tests Workbench could read." : "No saved tests match these filters."}
            {includeAndroid && !!android?.journeys.length && !unreadable.length && " No Android journeys match either."}
          </p>
          <button class="link" onClick={() => change(everything)}>Clear filters</button>
        </div>
      )}
      {byApp(data, list).map(({ name, tests }) => (
        <AppTests key={name} name={name} tests={tests} data={data} open={open} refresh={refresh} remove={setRemove} />
      ))}
      {byPackage(phones).map(({ name, journeys }) => (
        <AppJourneys key={name} name={name} journeys={journeys} all={android!.journeys} />
      ))}
      {!!unreadable.length && (
        <Notice kind="warn">
          This list may be incomplete. The Android registration{unreadable.length > 1 && "s"} {unreadable.join(", ")}{" "}
          cannot be read. <a class="link" href={androidHome}>Check Android apps</a>
        </Notice>
      )}
      {empty && !cases.length && !data.unavailableCases.length && !unreadable.length && !query.trim() && (
        <div class="empty">
          <Icon name="save" size={30} />
          <h2>No saved tests yet</h2>
          <p>
            Describe a requirement or <a class="link" href={firstCheckRoute}>test a URL</a> to save your first check.
          </p>
          <button class="link" onClick={() => open({ input: data.exampleRequest })}>Try the example</button>
        </div>
      )}
      {remove && (
        <Remove
          name={remove}
          refresh={refresh}
          close={() => setRemove("")}
          done={() => {
            setRemoved(remove)
            setRemove("")
          }}
        />
      )}
    </section>
  )
}

const byPackage = (journeys: Phone[]) =>
  [...new Set(journeys.map((j) => j.package))].sort().map((name) => ({
    name,
    journeys: journeys.filter((j) => j.package === name),
  }))

/** Journeys found by a search. They are only links, because each one runs from its app. */
function AppJourneys({ name, journeys, all }: { name: string; journeys: Phone[]; all: Phone[] }) {
  const id = useId()
  // Two builds can share a version, so the APK then tells them apart.
  const shared = (j: Phone) =>
    all.some((o) => o.package === name && o.version === j.version && o.sha256 !== j.sha256)
  return (
    <section class="library-app" aria-labelledby={id}>
      <header>
        <h2 id={id}>{name}</h2>
        <p>Android app · {count(journeys.length, "journey")}</p>
        <a class="library-quiet" href={androidHome + "/" + name}>
          Open app<span class="sr-only"> {name}</span>
          <Icon name="right" size={14} />
        </a>
      </header>
      <ul class="work-surface library-journeys">
        {journeys.map((j) => (
          <li key={j.name}>
            <a href={androidHome + "/" + j.name}>
              <Icon name="phone" size={18} />
              <span>
                <strong>{j.title}</strong>{" "}
                <small>
                  {j.name} · Version {j.version}
                  {shared(j) && " · APK " + j.sha256.slice(0, 10)} · {count(j.steps.length, "step")}
                </small>
              </span>
              <Icon name="right" size={15} />
            </a>
          </li>
        ))}
      </ul>
    </section>
  )
}

type Row = Shared & { remove: (name: string) => void }

function AppTests({ name, tests, ...shared }: Row & { name: string; tests: SavedTest[] }) {
  const id = useId()
  const { data } = shared
  const site = data.environments.find((e) => e.name === name)
  const all = data.cases.filter((c) => c.request.target === name).length
  // A deployment check leaves out model calls and submissions.
  const together = tests.filter((t) => kindOf(t) !== "model" && !t.requiresCommit).length > 1
  // A filtered list opens with only these tests selected.
  const href = appLink(data, name, together && tests.length < all ? tests.map((t) => t.name) : undefined)
  const where = site?.builtin ? "Built-in example" : site?.host || (URL.canParse(name) ? "" : "No longer set up")
  return (
    <section class="library-app" aria-labelledby={id}>
      <header>
        <h2 id={id}>{targetLabel(name)}</h2>
        <p>{[where, count(tests.length, "test")].filter(Boolean).join(" · ")}</p>
        {href && (
          <a class="library-quiet" href={href}>
            {together ? "Run together" : "Open app"}
            <span class="sr-only"> on {name}</span>
            <Icon name="right" size={14} />
          </a>
        )}
      </header>
      <div class="work-surface">
        {tests.map((t) => <Test key={t.name} test={t} {...shared} />)}
      </div>
    </section>
  )
}

function Test({ test, data, open, refresh, remove }: Row & { test: SavedTest }) {
  const [more, setMore] = useState(false)
  const id = useId()
  const { name, request, latest, stale } = test
  const copy = () => open({ input: request })
  return (
    <article class={"library-test" + (more ? " open" : "")}>
      <div class="library-about">
        <h3 id={id}>
          <button aria-expanded={more} aria-controls={more ? id + "-more" : undefined} onClick={() => setMore(!more)}>
            <Icon name="down" size={15} />
            <span>{name}</span>
          </button>
        </h3>
        <p class="library-goal">{request.goal}</p>
        <p class="library-facts">
          {facts(test)}
          {test.requiresCommit && <span class="caution">Requires submission approval</span>}
        </p>
      </div>
      <Latest test={test} />
      {latest?.correction ? (
        <button class="btn" aria-describedby={id} onClick={copy}>Edit copy</button>
      ) : (
        <button class="btn" aria-describedby={id} onClick={() => open({ saved: name })}>
          {stale ? "Review plan" : "Preview"}
        </button>
      )}
      {more && (
        <div class="library-more" id={id + "-more"}>
          {!!request.checks?.length && (
            <p class="library-checks">
              Checks {request.checks.map((check) => <code key={check}>{check}</code>)}
            </p>
          )}
          <Organize data={data} refresh={refresh} item={{ test: name }} />
          <div class="library-actions">
            {appLink(data, request.target) && fromRequest(request) && (
              <a class="library-quiet" href={"#runs/journey/" + request.target + "/" + name}>
                <Icon name="list" size={14} /> Edit journey<span class="sr-only"> {name}</span>
              </a>
            )}
            {!latest?.correction && (
              <button class="library-quiet" aria-describedby={id + "-copy"} onClick={copy}>
                <Icon name="edit" size={14} /> Edit copy
              </button>
            )}
            <button
              class="library-quiet"
              aria-describedby={id + "-reuse"}
              onClick={() => open(reuseRequirement(request, { test: name }))}
            >
              <Icon name="copy" size={14} /> Reuse requirement
            </button>
            <button class="library-quiet library-delete" aria-label={"Delete " + name} onClick={() => remove(name)}>
              <Icon name="trash" size={14} /> Delete
            </button>
          </div>
          <p class="library-help">
            <span id={id + "-copy"}>Edit copy opens the exact checks as JSON.</span>{" "}
            <span id={id + "-reuse"}>Reuse requirement keeps only the words, for any app.</span>
          </p>
        </div>
      )}
    </article>
  )
}

function Latest({ test }: { test: SavedTest }) {
  const result = evidence(test)
  if (!result) return <span class="library-latest none">Not run yet</span>
  return (
    <a class="library-latest" href={"#runs/" + result.id}>
      <Mark value={result.mark} decorative />
      <span>
        <span class="sr-only">Latest run of {test.name}: </span>
        {result.label} <small>{displayDate(result.started)}</small>
      </span>
    </a>
  )
}

type Removal = { name: string; refresh: Refresh; close: () => void; done: () => void }
function Remove({ name, refresh, close, done }: Removal) {
  const [error, setError] = useState("")
  const [busy, setBusy] = useState(false)
  async function submit() {
    setBusy(true)
    setError("")
    try {
      await api("unsave", { name })
      await refresh()
      done()
    } catch (e) {
      setError(message(e))
      setBusy(false)
    }
  }
  return (
    <Modal title="Remove saved test?" onClose={close}>
      <div class="modal-body">
        <p class="library-remove">
          Remove <b>{name}</b> from this computer and its collections? Previous runs will remain.
        </p>
        {error && <Notice kind="error">{error}</Notice>}
        <div class="footer">
          <button class="btn" onClick={close}>Cancel</button>
          <button class="btn danger" disabled={busy} onClick={submit}>Remove test</button>
        </div>
      </div>
    </Modal>
  )
}
