import { useEffect, useLayoutEffect, useRef, useState } from "preact/hooks"
import { setupKey } from "../src/data-selection.ts"
import type { Reading } from "../src/evidence-spec.ts"
import type { Catalog, Environment, Plan, Probe } from "../src/model.ts"
import { condition, probes } from "../src/scopes.ts"
import { useSuggestions } from "./contract-suggestions.tsx"
import { OpenapiImport } from "./openapi-import.tsx"
import { NewSource } from "./setup-sources.tsx"
import { api, Icon, message, Notice, type Refresh } from "./ui.tsx"
import { revealPanel, sidebar } from "./sidebar.ts"

const comparisons = {
  type: "JSON type",
  equals: "Equals",
  contains: "Contains text",
  exists: "Field exists",
  missing: "Field is absent",
  count: "Array length",
  "at-least": "At least",
  "at-most": "At most",
  "content-type": "Content type",
  "max-ms": "Response time",
  "max-bytes": "Response size",
}
const scope = { "": "One value", all: "Every item", any: "Any item", none: "No item" }
const scalar = { string: "Text", number: "Number", boolean: "Boolean", null: "Null" }
type Op = keyof typeof comparisons
type Rule = {
  key: number
  op: Op
  path: string
  mode: keyof typeof scope
  itemPath: string
  as: keyof typeof scalar
  value: string
}
const response = (op: Op) => op === "max-ms" || op === "max-bytes" || op === "content-type"
const initial = (op: Op) => (op === "type" ? "object" : op === "content-type" ? "application/json" : "")
const number = (r: Rule) =>
  r.op === "at-most" || r.op === "at-least" || (r.op === "equals" && r.as === "number")
const whole = (op: Op) => op === "max-ms" || op === "max-bytes" || op === "count"
const presence = (op: Op) => op === "exists" || op === "missing"

function probe(r: Rule, index: number, source: string): Probe {
  const { op, value } = r
  const read: Reading = { source, op }
  const error = (text: string) => new Error("Check " + (index + 1) + " · " + text)
  if (!response(op)) {
    for (const path of [r.path, r.mode && r.itemPath]) {
      if (path && !path.startsWith("/")) throw error("Start the pointer with /, for example /items/0/name.")
      if (/~(?![01])/.test(path)) throw error("Use ~0 for ~ and ~1 for / inside a field name.")
    }
    if (presence(op) && !(r.mode ? r.itemPath : r.path))
      throw error("Choose a field to check, such as /name.")
    if (r.path) read.path = r.path
    if (r.mode) read.items = { mode: r.mode, path: r.itemPath || undefined }
  }
  if (whole(op)) {
    if (!/^\d+$/.test(value) || !Number.isSafeInteger(Number(value)))
      throw error("Enter a non-negative whole number.")
    read.value = Number(value)
  } else if (number(r)) {
    if (!/^-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?$/.test(value) || !Number.isFinite(Number(value)))
      throw error("Enter a number such as 0 or 12.5.")
    read.value = Number(value)
  } else if (op === "equals" && r.as === "boolean") read.value = value === "true"
  else if (op === "equals" && r.as === "null") read.value = null
  else if (!presence(op)) {
    if (!value && op !== "equals") throw error("Enter an expected value.")
    read.value = value
  }
  const field = r.mode ? r.itemPath || r.path : r.path
  const title = comparisons[op] + (field && !response(op) ? " · " + field : "")
  return { id: "check-" + (index + 1), title: title.slice(0, 240), read }
}

// Suggestions become ordinary form rows with the same validation and controls.
function suggested(read: Omit<Reading, "source">): Omit<Rule, "key"> {
  return {
    op: read.op as Op,
    path: read.path ?? "",
    mode: read.items?.mode ?? "",
    itemPath: read.items?.path ?? "",
    as: "string",
    value: String(read.value ?? ""),
  }
}
function includes(rules: Rule[], read: Omit<Reading, "source">) {
  const { op, path, mode, itemPath, value } = suggested(read)
  return rules.some(
    (r) =>
      r.op === op &&
      (presence(op) || r.value === value) &&
      (response(op) || (r.path === path && r.mode === mode && (!mode || r.itemPath === itemPath))),
  )
}

function Choice<T extends string>({
  label,
  value,
  options,
  choose,
}: {
  label: string
  value: T
  options: Record<T, string>
  choose: (value: T) => void
}) {
  return (
    <label>
      {label}
      <select value={value} onChange={(e) => choose(e.currentTarget.value as T)}>
        {(Object.keys(options) as T[]).map((id) => (
          <option value={id} key={id}>
            {options[id]}
          </option>
        ))}
      </select>
    </label>
  )
}

function Check({
  rule,
  index,
  change,
  remove,
}: {
  rule: Rule
  index: number
  change: (value: Partial<Rule>) => void
  remove: () => void
}) {
  const { op, mode, value } = rule
  const choices =
    op === "type"
      ? ["object", "array", "string", "number", "integer", "boolean", "null"]
      : op === "equals" && rule.as === "boolean"
        ? ["true", "false"]
        : undefined
  const label =
    op === "max-ms"
      ? "Maximum time (ms)"
      : op === "max-bytes"
        ? "Maximum size (bytes)"
        : op === "content-type"
          ? "Media type"
          : op === "type"
            ? "Expected type"
            : op === "count"
              ? "Number of items"
              : "Expected value"
  return (
    <fieldset class="api-rule">
      <legend>Check {index + 1}</legend>
      <button
        type="button"
        class="link small api-remove"
        onClick={remove}
        aria-label={"Remove check " + (index + 1)}
      >
        <Icon name="trash" size={15} /> Remove
      </button>
      <div class="api-fields">
        <Choice
          label="Comparison"
          value={op}
          options={comparisons}
          choose={(op) => change({ op, value: initial(op), as: "string" })}
        />
        {!response(op) && (
          <>
            <Choice label="Apply to" value={mode} options={scope} choose={(mode) => change({ mode })} />
            <label>
              {mode ? "List pointer" : "JSON pointer"}
              <input
                value={rule.path}
                onInput={(e) => change({ path: e.currentTarget.value })}
                maxLength={350}
                placeholder={mode ? "/items" : "/items/0/name"}
                spellcheck={false}
              />
            </label>
            {mode && (
              <label>
                Item pointer
                <input
                  value={rule.itemPath}
                  onInput={(e) => change({ itemPath: e.currentTarget.value })}
                  maxLength={350}
                  placeholder="/name"
                  spellcheck={false}
                />
              </label>
            )}
          </>
        )}
        {op === "equals" && (
          <Choice
            label="Compare as"
            value={rule.as}
            options={scalar}
            choose={(as) => change({ as, value: as === "boolean" ? "true" : "" })}
          />
        )}
        {!presence(op) && !(op === "equals" && rule.as === "null") && (
          <label>
            {label}
            {choices ? (
              <select value={value} onChange={(e) => change({ value: e.currentTarget.value })}>
                {choices.map((type) => (
                  <option value={type}>{type}</option>
                ))}
              </select>
            ) : (
              <input
                value={value}
                maxLength={500}
                inputMode={whole(op) ? "numeric" : number(rule) ? "decimal" : "text"}
                onInput={(e) => change({ value: e.currentTarget.value })}
              />
            )}
          </label>
        )}
      </div>
      <p class="muted small">
        {op === "max-ms"
          ? "Measured through the last byte. The request times out after 8 seconds."
          : op === "max-bytes"
            ? "Measured after decompression. The runner reads up to 1 MiB."
            : op === "content-type"
              ? "Use the exact media type without a charset or other parameters."
              : presence(op)
                ? "Enter the field to check, such as /name."
                : mode
                  ? "Leave a pointer blank for a root list or the whole item."
                  : "Leave the pointer blank to check the whole response."}
      </p>
    </fieldset>
  )
}

type Props = { data: Catalog; name: string; refresh?: Refresh }
type Review = { plan: Plan; token: string; binding: string }

export function ApiTest({ data, name, refresh }: Props) {
  const site = data.environments.find((e) => e.name === name && !e.builtin && !e.localOnly)
  return (
    <section class="page verification api-test">
      <a class="link verification-back" href={"#runs/deployment" + (site ? "/" + name : "")}>
        <Icon name="back" size={15} /> Back to deployment
      </a>
      <h1>New API test</h1>
      {site ? (
        <Builder key={site.name} site={site} refresh={refresh} />
      ) : (
        <Notice kind="error">Choose a saved website environment to check a response.</Notice>
      )}
    </section>
  )
}

function Builder({ site, refresh }: { site: Environment; refresh?: Refresh }) {
  const sources = site.sources?.filter((s) => s.kind === "http") ?? []
  const [endpoint, select] = useState("entry")
  const [status, setStatus] = useState("200")
  const [rules, setRules] = useState<Rule[]>([])
  const [adding, setAdding] = useState(false)
  const [importing, setImporting] = useState(false)
  const [review, setReview] = useState<Review>()
  const [name, setName] = useState<string>()
  const [busy, setBusy] = useState("")
  const [error, setError] = useState("")
  const next = useRef(0)
  const panel = useRef<HTMLElement>(null)
  const editor = useRef<HTMLFieldSetElement>(null)
  const source = sources.find((s) => s.name === endpoint)
  const binding = JSON.stringify([site.host, source])
  const preview = review?.binding === binding ? review : undefined
  const saveName = name ?? setupKey(site.name + "-" + endpoint + "-api", "api")
  useEffect(() => sidebar(panel.current), [])
  useLayoutEffect(() => {
    if (!preview || !panel.current) return
    revealPanel(panel.current)
  }, [preview])
  useEffect(() => {
    if (error) panel.current?.querySelector('[role="alert"]')?.scrollIntoView({ block: "nearest" })
  }, [error])
  function edit() {
    setError("")
    setReview(undefined)
  }
  function choose(id: string) {
    edit()
    select(id)
  }
  function change(updated: Rule[]) {
    edit()
    setRules(updated)
  }
  function focusCheck(index: number) {
    requestAnimationFrame(() => {
      const field = editor.current?.querySelectorAll(".api-rule")[index]?.querySelector("select")
      const target = field ?? editor.current?.querySelector<HTMLButtonElement>(".api-add")
      target?.focus()
    })
  }
  function add() {
    change([
      ...rules,
      {
        key: next.current++,
        op: "type",
        path: "",
        mode: "",
        itemPath: "",
        as: "string",
        value: initial("type"),
      },
    ])
    focusCheck(rules.length)
  }
  const suggestions = useSuggestions({
    target: site.name,
    source,
    binding,
    status,
    room: 39 - rules.length,
    busy: !!busy,
    setBusy: (on) => setBusy(on ? "suggest" : ""),
    included: (read) => includes(rules, read),
    add(reads) {
      change([...rules, ...reads.map((read) => ({ ...suggested(read), key: next.current++ }))])
      focusCheck(rules.length)
    },
    refresh,
  })
  async function submit(action: "plan" | "save" | "start") {
    if (busy || !source) return
    setBusy(action)
    setError("")
    const here = location.hash
    try {
      if (action === "plan") {
        if (!/^[1-5]\d\d$/.test(status)) throw new Error("Enter an HTTP status from 100 to 599.")
        const checks = rules.map((r, i) => probe(r, i, endpoint))
        const input = {
          target: site.name,
          goal:
            source.title +
            " must return HTTP " +
            status +
            (checks.length
              ? " and pass " + checks.length + " response check" + (checks.length === 1 ? "" : "s")
              : "") +
            ".",
          responseOnly: endpoint === "entry",
          usePi: false,
          environmentData: false,
          probes: [
            {
              id: "http-status",
              title: "HTTP status",
              read: { source: endpoint, op: "status", value: Number(status) },
            },
            ...checks,
          ],
        }
        const result = await api<{ plan: Plan; token: string }>("plan", { input })
        const { plan } = result
        if (
          plan.widths.length ||
          plan.effect !== "inspect" ||
          Object.keys(plan.models).length ||
          probes(plan).length !== input.probes.length ||
          probes(plan).some((p) => p.read.source !== endpoint)
        )
          throw new Error(
            "The returned plan did not match this guest request. Check the endpoint and preview again.",
          )
        setReview({ ...result, binding })
      } else if (preview) {
        const { token } = preview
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
  return (
    <>
      <div class="row wrap spread api-intro">
        <p class="lede">
          <strong>{site.name}</strong> · {site.host}
        </p>
        <button
          type="button"
          class="link"
          aria-expanded={importing}
          aria-controls="openapi-import"
          disabled={!!busy}
          onClick={() => setImporting(!importing)}
        >
          <Icon name={importing ? "cross" : "file"} size={15} /> {importing ? "Close import" : "Import from OpenAPI"}
        </button>
      </div>
      <div id="openapi-import">
        {importing && (
          <OpenapiImport
            site={site}
            refresh={refresh}
            busy={busy === "import"}
            setBusy={(on) => setBusy(on ? "import" : "")}
          />
        )}
      </div>
      {/* A single test in progress stays as it is behind an import. */}
      <div class="verify-columns" hidden={importing}>
        <fieldset class="work-surface api-editor" ref={editor} disabled={!!busy} aria-label="API test">
          <section class="verify-pad">
            <div class="row wrap spread">
              <h2>Request</h2>
              <button type="button" class="link small" onClick={() => setAdding(true)}>
                <Icon name="plus" size={15} /> Add endpoint
              </button>
            </div>
            <div class="api-fields api-request">
              <div>
                <label>
                  Endpoint
                  <select value={endpoint} onChange={(e) => choose(e.currentTarget.value)}>
                    {!source && (
                      <option value={endpoint} disabled>
                        Unavailable endpoint
                      </option>
                    )}
                    {sources.map((s) => (
                      <option value={s.name} key={s.name}>
                        {s.name === "entry"
                          ? "Entry URL"
                          : s.title.toLowerCase() === s.name
                            ? s.title
                            : s.title + " · " + s.name}
                      </option>
                    ))}
                  </select>
                </label>
                {suggestions.trigger}
              </div>
              <label>
                Expected status
                <input
                  value={status}
                  inputMode="numeric"
                  onInput={(e) => {
                    edit()
                    setStatus(e.currentTarget.value)
                  }}
                />
              </label>
            </div>
            {suggestions.help}
            {endpoint !== "entry" && source?.note && <p class="muted small">{source.note}</p>}
            {!source && <Notice kind="error">Choose an available HTTP endpoint.</Notice>}
            {source?.showValues && (
              <Notice kind="warn">This endpoint allows measured values in results.</Notice>
            )}
          </section>
          <section class="verify-pad">
            <h2>Response checks</h2>
            <p class="muted small">
              Check fields, content type, time or size. Use public values only. Reports include your
              expectations.
            </p>
            {rules.map((r, index) => (
              <Check
                key={r.key}
                rule={r}
                index={index}
                change={(patch) => change(rules.map((item) => (item === r ? { ...item, ...patch } : item)))}
                remove={() => {
                  change(rules.filter((item) => item !== r))
                  focusCheck(index)
                }}
              />
            ))}
            <button type="button" class="btn api-add" disabled={rules.length >= 39} onClick={add}>
              <Icon name="plus" size={15} /> Add check
            </button>
            {suggestions.panel}
          </section>
        </fieldset>
        <aside class="work-surface verify-pad api-review" ref={panel} tabIndex={-1}>
          <div class="row wrap spread">
            <h2>{preview ? "Review API test" : "Preview"}</h2>
            {preview && (
              <button
                class="link small"
                disabled={!!busy}
                onClick={() => {
                  edit()
                  editor.current?.querySelector("select")?.focus()
                }}
              >
                Edit checks
              </button>
            )}
          </div>
          <p>One guest GET. No redirects, sign-in, browser or model calls.</p>
          {review && !preview && <Notice kind="warn">The endpoint changed. Preview the test again.</Notice>}
          {preview ? (
            <>
              <p class="api-destination">
                <strong>GET · {source?.title}</strong>
                <br />
                Endpoint <b>{endpoint}</b>
                <br />
                Site origin {preview.plan.destination}
              </p>
              <ol>
                {probes(preview.plan).map((p) => (
                  <li key={p.id}>{condition(p.read)}</li>
                ))}
              </ol>
              {rules.length > 0 && !status.startsWith("2") && (
                <Notice kind="warn">Only the status can be verified on a response outside 200–299.</Notice>
              )}
              <label>
                Test name
                <input
                  value={saveName}
                  maxLength={48}
                  disabled={!!busy}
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
            <p class="muted small">Preview and save without contacting the site.</p>
          )}
          {error && <Notice kind="error">{error}</Notice>}
          {preview ? (
            <>
              <button class="btn primary" disabled={!!busy} onClick={() => submit("save")}>
                <Icon name="save" /> {busy === "save" ? "Saving…" : "Save test"}
              </button>
              <button class="btn" disabled={!!busy} onClick={() => submit("start")}>
                <Icon name="play" /> {busy === "start" ? "Starting…" : "Run once"}
              </button>
              <p class="muted small">
                Save to include this test in deployment checks. Run once starts a single test without saving.
              </p>
            </>
          ) : (
            <button class="btn primary" disabled={!!busy || !source} onClick={() => submit("plan")}>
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
            choose(id)
            setAdding(false)
          }}
        />
      )}
    </>
  )
}
