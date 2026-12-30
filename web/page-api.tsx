import { useEffect, useLayoutEffect, useRef, useState } from "preact/hooks"
import type { ListOrder, ListProof } from "../src/actions.ts"
import { setupKey } from "../src/data-selection.ts"
import type { Catalog, Environment, Plan } from "../src/model.ts"
import type { FinderRequest, ListMatch } from "../src/page-api-finder.ts"
import {
  matchExpectation,
  matchLimits,
  pointerLabel,
  type ApiMatch,
  type ApiProof,
  type OpenStep,
} from "../src/page-api-spec.ts"
import { NewSource } from "./setup-sources.tsx"
import { api, displayDate, Icon, message, Notice, type Refresh } from "./ui.tsx"

type Props = { data: Catalog; name: string; refresh?: Refresh }

export function PageApiTest({ data, name, refresh }: Props) {
  const site = data.environments.find((e) => e.name === name && !e.builtin && !e.localOnly)
  return (
    <section class="page verification api-test page-api">
      <a class="link verification-back" href={"#runs/deployment" + (site ? "/" + name : "")}>
        <Icon name="back" size={15} /> Back to deployment
      </a>
      <h1>Compare page with API</h1>
      {site ? (
        <Builder key={site.name} site={site} refresh={refresh} />
      ) : (
        <Notice kind="error">Choose a saved website environment to compare its page with an API.</Notice>
      )}
    </section>
  )
}

const states = (m: ListMatch) =>
  m.state === "equal"
    ? "All match in the same order"
    : m.state === "reordered"
      ? "Same entries in a different order"
      : m.state === "leading"
        ? "Matches the first " + m.page + " API entries"
        : m.matched + " of " + m.page + " page entries match"

type Fields = {
  selector: string
  path: string
  itemPath: string
  order: ListOrder
  first: string
  ignoreCase: boolean
}
const blank: Fields = { selector: "", path: "", itemPath: "", order: "same", first: "", ignoreCase: false }
type Step = OpenStep & { key: number }
type Review = { plan: Plan; token: string; check: ApiMatch; selector: string }

function Builder({ site, refresh }: { site: Environment; refresh?: Refresh }) {
  const sources = (site.sources ?? []).filter(
    (s) => s.kind === "http" && s.name !== "entry" && (!s.format || s.format === "json"),
  )
  const [chosen, setEndpoint] = useState(sources[0]?.name ?? "")
  const [fields, setFields] = useState(blank)
  const [widths, setWidths] = useState(site.widths)
  const [steps, setSteps] = useState<Step[]>([])
  const [matches, setMatches] = useState<ListMatch[]>()
  const [manual, setManual] = useState(false)
  const [adding, setAdding] = useState(false)
  const [review, setReview] = useState<Review>()
  const [name, setName] = useState<string>()
  const [busy, setBusy] = useState("")
  const [error, setError] = useState("")
  const next = useRef(0)
  const panel = useRef<HTMLElement>(null)
  const editor = useRef<HTMLFieldSetElement>(null)
  const search = useRef<AbortController>()
  const endpoint = chosen || sources[0]?.name || ""
  const source = sources.find((s) => s.name === endpoint)
  const saveName = name ?? setupKey(site.name + "-" + endpoint + "-page-match", "page-match")
  const picked = matches?.find(
    (m) => m.selector === fields.selector && m.path === fields.path && m.itemPath === fields.itemPath,
  )
  useEffect(() => () => search.current?.abort(), [])
  useLayoutEffect(() => {
    if (!review || !panel.current) return
    panel.current.scrollTop = 0
    panel.current.focus()
  }, [review])
  useEffect(() => {
    if (error) document.querySelector('.page-api [role="alert"]')?.scrollIntoView({ block: "nearest" })
  }, [error])
  function edit(patch: Partial<Fields> = {}) {
    setError("")
    setReview(undefined)
    setFields((f) => ({ ...f, ...patch }))
  }
  // A different page state or endpoint makes the earlier suggestions stale.
  // Drop a suggested selection as well, but keep anything entered by hand.
  function rescope() {
    edit(picked ? { ...blank, order: fields.order } : {})
    setMatches(undefined)
  }
  function pick(m: ListMatch) {
    edit({ selector: m.selector, path: m.path, itemPath: m.itemPath, ignoreCase: m.ignoreCase, first: "" })
  }
  function openSteps(): OpenStep[] {
    return steps.map(({ role, name }) => {
      if (!name.trim()) throw new Error("Enter the visible name of each control to open first.")
      return { role, name: name.trim() }
    })
  }
  async function find() {
    if (busy || !source) return
    const request = new AbortController()
    search.current = request
    rescope()
    setBusy("find")
    try {
      if (!widths.length) throw new Error("Choose at least one screen width.")
      const input: FinderRequest = { target: site.name, source: endpoint, widths, open: openSteps() }
      const found = await api<{ matches: ListMatch[] }>("page-api/find", input, request.signal)
      if (request.signal.aborted) return
      setMatches(found.matches)
      if (found.matches[0]) pick(found.matches[0])
      else setManual(true)
    } catch (e) {
      if (!request.signal.aborted) setError(message(e))
    } finally {
      setBusy("")
    }
  }
  function definition(): ApiMatch {
    const { selector, path, itemPath, order, first, ignoreCase } = fields
    if (!selector.trim()) {
      setManual(true)
      throw new Error("Find a matching list or enter a page selector.")
    }
    for (const pointer of [path, itemPath]) {
      if (pointer && !pointer.startsWith("/")) throw new Error("Start each pointer with /, for example /items.")
      if (/~(?![01])/.test(pointer)) throw new Error("Use ~0 for ~ and ~1 for / inside a field name.")
    }
    if (first && (!/^[1-9]\d*$/.test(first) || Number(first) > matchLimits.entries))
      throw new Error("Enter a page size from 1 to " + matchLimits.entries + ".")
    return {
      source: endpoint,
      path: path || undefined,
      itemPath: itemPath || undefined,
      order,
      first: first ? Number(first) : undefined,
      ignoreCase: ignoreCase || undefined,
    }
  }
  async function submit(action: "plan" | "save" | "start") {
    if (busy || !source) return
    setBusy(action)
    setError("")
    const here = location.hash
    try {
      if (action === "plan") {
        if (!widths.length) throw new Error("Choose at least one screen width.")
        const check = definition()
        const selector = fields.selector.trim()
        const expected = matchExpectation(check, source.title)
        const input = {
          target: site.name,
          goal: expected,
          usePi: false,
          environmentData: false,
          widths,
          recording: {
            actions: [
              ...openSteps().map((step) => ({ op: "click", ...step })),
              { op: "match_api", id: "page-list", selector },
            ],
            checkpoints: [
              { id: "page-list", title: (source.title + " on the page").slice(0, 240), expected, api: check },
            ],
          },
        }
        const { plan, token } = await api<{ plan: Plan; token: string }>("plan", { input })
        if (plan.effect !== "inspect" || Object.keys(plan.models).length || plan.widths.join() !== widths.join())
          throw new Error("The returned plan did not match this comparison. Preview it again.")
        setReview({ plan, token, check, selector })
      } else if (review) {
        const { token } = review
        if (action === "save") {
          if (!/^[a-z][a-z0-9-]{0,47}$/.test(saveName))
            throw new Error(
              "Start the test name with a lowercase letter. Use lowercase letters, digits and hyphens.",
            )
          await api("save", { token, name: saveName })
          await refresh?.()
          if (location.hash === here) location.hash = "#runs/deployment/" + site.name
        } else {
          const run = await api<{ id: string }>("start", { token })
          if (location.hash === here) location.hash = "#runs/" + run.id
        }
      }
    } catch (e) {
      const problem = message(e)
      setError(problem)
      if (/expired|changed|already used/i.test(problem)) setReview(undefined)
    } finally {
      setBusy("")
    }
  }
  function changeStep(key: number, patch: Partial<OpenStep>) {
    rescope()
    setSteps(steps.map((s) => (s.key === key ? { ...s, ...patch } : s)))
  }
  const locked = !!busy
  return (
    <>
      <p class="lede">
        <strong>{site.name}</strong> · {site.host}
      </p>
      <p class="page-api-intro">
        Catch an entry that is wrong, missing, repeated, out of order or out of date on the page.
      </p>
      <div class="verify-columns">
        <fieldset class="work-surface api-editor" ref={editor} disabled={locked} aria-label="Comparison">
          <section class="verify-pad">
            <div class="row wrap spread">
              <h2>Lists</h2>
              <button type="button" class="link small" onClick={() => setAdding(true)}>
                <Icon name="plus" size={15} /> Add endpoint
              </button>
            </div>
            {sources.length ? (
              <label class="page-api-source">
                JSON endpoint
                <select
                  value={endpoint}
                  onChange={(e) => {
                    rescope()
                    setEndpoint(e.currentTarget.value)
                  }}
                >
                  {!source && (
                    <option value={endpoint} disabled>
                      Unavailable endpoint
                    </option>
                  )}
                  {sources.map((s) => (
                    <option value={s.name} key={s.name}>
                      {s.title.toLowerCase() === s.name ? s.title : s.title + " · " + s.name}
                    </option>
                  ))}
                </select>
              </label>
            ) : (
              <Notice>Add the public JSON endpoint that holds the list shown on the page.</Notice>
            )}
            {steps.map((s, i) => (
              <div class="page-api-step" role="group" aria-label={"Open first " + (i + 1)} key={s.key}>
                <label>
                  Open first
                  <select
                    value={s.role}
                    onChange={(e) => changeStep(s.key, { role: e.currentTarget.value as OpenStep["role"] })}
                  >
                    <option value="link">Link</option>
                    <option value="button">Button</option>
                    <option value="tab">Tab</option>
                  </select>
                </label>
                <label>
                  Visible name
                  <input
                    value={s.name}
                    maxLength={240}
                    onInput={(e) => changeStep(s.key, { name: e.currentTarget.value })}
                  />
                </label>
                <button
                  type="button"
                  class="icon"
                  aria-label={"Remove step " + (i + 1)}
                  onClick={() => {
                    rescope()
                    setSteps(steps.filter((item) => item !== s))
                    requestAnimationFrame(() =>
                      editor.current?.querySelector<HTMLButtonElement>(".page-api-open")?.focus(),
                    )
                  }}
                >
                  <Icon name="trash" />
                </button>
              </div>
            ))}
            {!!sources.length && steps.length < matchLimits.opens && (
              <button
                type="button"
                class="link small page-api-open"
                onClick={() => {
                  rescope()
                  setSteps([...steps, { key: next.current++, role: "link", name: "" }])
                  requestAnimationFrame(() => {
                    const added = editor.current?.querySelectorAll<HTMLSelectElement>(".page-api-step select")
                    added?.[added.length - 1]?.focus()
                  })
                }}
              >
                <Icon name="plus" size={14} />{" "}
                {steps.length ? "Open another control" : "The list is behind a link, button or tab"}
              </button>
            )}
            {!!sources.length && (
              <div class="page-api-find">
                <button type="button" class="btn" onClick={find} disabled={!source}>
                  <Icon name="find" /> {matches ? "Find again" : "Find matching lists"}
                </button>
                <p class="muted small">Opens the page as a guest and reads the endpoint. Saves no data.</p>
              </div>
            )}
            <div role="status" class="page-api-status">
              {busy === "find"
                ? "Looking for the same list on the page and in the API…"
                : matches && !matches.length
                  ? "No list on the page shares its labels with this endpoint. Check the endpoint or enter the selectors."
                  : matches
                    ? matches.length + (matches.length === 1 ? " matching list found." : " matching lists found.")
                    : ""}
            </div>
            {!!matches?.length && (
              <fieldset class="page-api-matches">
                <legend>Matching lists</legend>
                {matches.map((m) => (
                  <label class="verify-option" key={m.selector + m.path + m.itemPath}>
                    <input
                      type="radio"
                      name="page-api-match"
                      checked={m === picked}
                      onChange={() => pick(m)}
                    />
                    <span>
                      <b>{m.sample.join(" · ") + (m.page > m.sample.length ? " …" : "")}</b>
                      <small class={m.state === "equal" ? "" : "page-api-differs"}>
                        {states(m)}
                        {m.ignoreCase ? " if letter case is ignored" : ""}
                      </small>
                      <small>
                        {m.page} on the page · {m.api} in the API · {pointerLabel(m)}
                      </small>
                      {!!m.missingAt.length && (
                        <small class="page-api-differs">
                          No readable list at {m.missingAt.join(" / ")} px
                        </small>
                      )}
                    </span>
                  </label>
                ))}
              </fieldset>
            )}
            {picked?.state === "leading" && !fields.first && (
              <Notice kind="warn">
                The page shows {picked.page} of {picked.api} API entries. This fails unless the page is
                paginated.{" "}
                {picked.page <= matchLimits.entries && (
                  <button type="button" class="link" onClick={() => edit({ first: String(picked.page) })}>
                    Use a page size of {picked.page}
                  </button>
                )}
              </Notice>
            )}
            {picked?.state === "reordered" && fields.order === "same" && (
              <Notice kind="warn">
                The order differs now, so this test would fail. Choose any order if position does not matter.
              </Notice>
            )}
            <details
              class="page-api-manual"
              open={manual}
              onToggle={(e) => setManual(e.currentTarget.open)}
            >
              <summary>Selector and pointers</summary>
              <label>
                Page selector
                <input
                  value={fields.selector}
                  maxLength={480}
                  placeholder="ul.catalog > li > strong"
                  spellcheck={false}
                  autoCapitalize="none"
                  aria-describedby="page-api-selector-hint"
                  onInput={(e) => edit({ selector: e.currentTarget.value })}
                />
              </label>
              <p class="muted small" id="page-api-selector-hint">
                A CSS selector for one text label per entry.
              </p>
              <div class="api-fields">
                <label>
                  List pointer
                  <input
                    value={fields.path}
                    maxLength={350}
                    placeholder="/items"
                    spellcheck={false}
                    autoCapitalize="none"
                    onInput={(e) => edit({ path: e.currentTarget.value })}
                  />
                </label>
                <label>
                  Text field pointer
                  <input
                    value={fields.itemPath}
                    maxLength={350}
                    placeholder="/name"
                    spellcheck={false}
                    autoCapitalize="none"
                    onInput={(e) => edit({ itemPath: e.currentTarget.value })}
                  />
                </label>
              </div>
              <p class="muted small">Leave a pointer blank for a root list or a list of strings.</p>
            </details>
          </section>
          <section class="verify-pad">
            <h2>Comparison</h2>
            <div class="api-fields page-api-options">
              <label>
                Order
                <select
                  value={fields.order}
                  onChange={(e) => edit({ order: e.currentTarget.value as ListOrder })}
                >
                  <option value="same">Same order as the API</option>
                  <option value="any">Any order</option>
                </select>
              </label>
              <label>
                <span>
                  Page size <span class="muted">(if paginated)</span>
                </span>
                <input
                  value={fields.first}
                  inputMode="numeric"
                  maxLength={3}
                  placeholder="All entries"
                  onInput={(e) => edit({ first: e.currentTarget.value.trim() })}
                />
              </label>
            </div>
            <label class="verify-option">
              <input
                type="checkbox"
                checked={fields.ignoreCase}
                onChange={(e) => edit({ ignoreCase: e.currentTarget.checked })}
              />
              <span>Ignore letter case</span>
            </label>
            {site.widths.length > 1 && (
              <fieldset class="page-api-widths">
                <legend>Screen widths</legend>
                <div class="row wrap">
                  {site.widths.map((w) => (
                    <label class="verify-option" key={w}>
                      <input
                        type="checkbox"
                        checked={widths.includes(w)}
                        onChange={(e) => {
                          edit()
                          setWidths(
                            site.widths.filter((x) => (x === w ? e.currentTarget.checked : widths.includes(x))),
                          )
                        }}
                      />
                      <span>{w} px</span>
                    </label>
                  ))}
                </div>
              </fieldset>
            )}
          </section>
        </fieldset>
        <aside
          class="work-surface verify-pad api-review"
          ref={panel}
          tabIndex={-1}
          aria-label={review ? "Review comparison" : "Preview"}
        >
          <div class="row wrap spread">
            <h2>{review ? "Review comparison" : "Preview"}</h2>
            {review && (
              <button
                class="link small"
                disabled={locked}
                onClick={() => {
                  edit()
                  editor.current?.querySelector("select")?.focus()
                }}
              >
                Edit
              </button>
            )}
          </div>
          <p>
            Reads the API before and after the page at each width, as a guest. No sign-in, writes or model
            calls.
          </p>
          {review ? (
            <>
              <div class="api-destination">
                <strong>{matchExpectation(review.check, source?.title ?? endpoint)}</strong>
                <dl>
                  <dt>Page</dt>
                  <dd>
                    {review.plan.destination}
                    {steps.map((s) => (
                      <span key={s.key}>
                        <br />
                        Open {s.role} “{s.name.trim()}”
                      </span>
                    ))}
                    <br />
                    <code>{review.selector}</code>
                  </dd>
                  <dt>API</dt>
                  <dd>
                    {endpoint} · <code>{pointerLabel(review.check)}</code>
                  </dd>
                  <dt>Widths</dt>
                  <dd>{review.plan.widths.join(" / ")} px</dd>
                </dl>
              </div>
              <label>
                Test name
                <input
                  value={saveName}
                  maxLength={48}
                  disabled={locked}
                  autoComplete="off"
                  autoCapitalize="none"
                  spellcheck={false}
                  onInput={(e) => {
                    setError("")
                    setName(e.currentTarget.value)
                  }}
                />
              </label>
              <p class="muted small">Use lowercase letters, digits and hyphens.</p>
            </>
          ) : (
            <p class="muted small">
              A difference fails. An unavailable API, a changing list or an unreadable page stays
              inconclusive. Values found only in the API stay hidden.
            </p>
          )}
          {error && <Notice kind="error">{error}</Notice>}
          {review ? (
            <>
              <button class="btn primary" disabled={locked} onClick={() => submit("save")}>
                <Icon name="save" /> {busy === "save" ? "Saving…" : "Save test"}
              </button>
              <button class="btn" disabled={locked} onClick={() => submit("start")}>
                <Icon name="play" /> {busy === "start" ? "Starting…" : "Run once"}
              </button>
              <p class="muted small">Save to include this test in deployment checks.</p>
            </>
          ) : (
            <button class="btn primary" disabled={locked || !source} onClick={() => submit("plan")}>
              {busy === "plan" ? "Checking…" : "Preview test"} <Icon name="right" />
            </button>
          )}
        </aside>
      </div>
      {adding && (
        <NewSource
          env={site}
          back={() => setAdding(false)}
          remove={() => setAdding(false)}
          saved={async (id) => {
            await refresh?.()
            rescope()
            setEndpoint(id)
            setAdding(false)
          }}
        />
      )}
    </>
  )
}

const outcomes: Record<Exclude<ApiProof["outcome"], "compared">, string> = {
  changed: "The list changed between the reads",
  unavailable: "No complete comparison",
  unreadable: "The page list could not be read",
  unsettled: "The page list kept changing",
}
export function ApiEvidence({ proof, counts }: { proof: ApiProof; counts?: ListProof }) {
  const reads = [
    ["Before the page", proof.before],
    ["After the list", proof.after],
  ] as const
  return (
    <div class="metric api-evidence">
      <label>Page and API</label>
      {counts && (
        <p>
          {counts.initial} on the page · {counts.observed} in the API · {counts.matched} matched
        </p>
      )}
      <p>
        {proof.title} · <code>{pointerLabel(proof)}</code>
        {proof.first ? " · First " + proof.first : ""}
        {proof.order === "any" ? " · Any order" : " · Same order"}
        {proof.ignoreCase ? " · Case ignored" : ""}
      </p>
      <p>
        {proof.outcome === "compared" ? "" : outcomes[proof.outcome] + ". "}API values are not retained.
      </p>
      <ul>
        {reads.map(([label, read]) => (
          <li key={label}>
            {label} ·{" "}
            {read
              ? displayDate(read.readAt) +
                " · HTTP " +
                read.status +
                " · " +
                read.ms +
                " ms · " +
                read.bytes.toLocaleString() +
                " bytes"
              : "No usable response"}
          </li>
        ))}
      </ul>
    </div>
  )
}
