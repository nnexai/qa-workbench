import { useEffect, useLayoutEffect, useRef, useState } from "preact/hooks"
import type { Environment } from "../src/model.ts"
import type { ImportPreview } from "../src/openapi-import.ts"
import { tooLarge, webLimits } from "../src/openapi-limits.ts"
import { emptyListNote, type Note } from "../src/openapi-schema.ts"
import { sidebar } from "./sidebar.ts"
import { api, Icon, message, Notice, type Refresh } from "./ui.tsx"
import { count } from "./verify-shared.tsx"

type Row = NonNullable<ImportPreview["selected"]>[number]
type Saved = { tests: { path: string; test: string; saved: boolean }[] }
type Props = {
  site: Environment
  refresh?: Refresh
  busy: boolean
  setBusy: (busy: boolean) => void
}
// Short lists stay plain. Longer ones get a search.
const long = 8
const app = (site: string, tests: string[]) => "#runs/deployment/" + site + "/" + tests.join(",")

class FileChanged extends Error {}
// Read the file for every request, like the command line does. A file that
// changed since the review then stops the import instead of saving old checks.
async function read(file: File) {
  let bytes: ArrayBuffer
  try {
    bytes = await file.arrayBuffer()
  } catch {
    throw new FileChanged("The file changed or moved after you chose it. Nothing was saved. Choose it again.")
  }
  try {
    return new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes)
  } catch {
    throw new Error("This file is not UTF-8 text. Choose an OpenAPI document saved as JSON.")
  }
}

const noteText = ({ reason, fields, count: total }: Note) => {
  const more = fields && total ? total - fields.length : 0
  return reason + (fields ? ": " + fields.join(", ") + (more ? " and " + more + " more" : "") : total ? " (" + total + ")" : "") + "."
}

function Skipped({ data: { skipped, otherMethods, available } }: { data: ImportPreview }) {
  if (!skipped.length && !otherMethods) return null
  const reasons = [...new Set(skipped.map((s) => s.reason))]
  return (
    <section class="verify-pad openapi-skipped">
      {!!skipped.length && (
        <details open={!available.length}>
          <summary>{count(skipped.length, "GET endpoint")} left out</summary>
          <dl>
            {reasons.map((reason) => (
              <div key={reason}>
                <dt>{reason}</dt>
                {skipped.filter((s) => s.reason === reason).map((s, i) => <dd key={i}>{s.path}</dd>)}
              </div>
            ))}
          </dl>
          <p class="muted">If you know that one of these is safe to read, close the import and build its test yourself.</p>
        </details>
      )}
      {!!otherMethods && (
        <p class="muted small">{count(otherMethods, "operation")} with other methods, such as POST, cannot be imported.</p>
      )}
    </section>
  )
}

function Test({ row, open }: { row: Row; open: boolean }) {
  return (
    <li>
      <h3>GET {row.path}</h3>
      <p>
        {row.state === "saved" ? "Already saved as " : row.state === "new" ? "New test " : "Cannot be saved as "}
        <b>{row.test}</b>
      </p>
      {row.reason && <p class="verify-issue">{row.reason}</p>}
      <details open={open}>
        <summary>{count(row.checks.length, "check")}<span class="sr-only"> for {row.path}</span></summary>
        <ol>{row.checks.map((c, i) => <li key={i}>{c}</li>)}</ol>
      </details>
      {!!row.notes.length && (
        <details open={open}>
          <summary>Limits of this test<span class="sr-only"> for {row.path}</span></summary>
          <ul>{row.notes.map((n) => <li key={n.reason}>{noteText(n)}</li>)}</ul>
        </details>
      )}
    </li>
  )
}

export function OpenapiImport({ site, refresh, busy, setBusy }: Props) {
  const [file, setFile] = useState<File>()
  const [data, setData] = useState<ImportPreview>()
  const [selected, setSelected] = useState<string[]>([])
  const [base, setBase] = useState("")
  const [prefix, setPrefix] = useState(site.name)
  const [query, setQuery] = useState("")
  const [error, setError] = useState("")
  const picker = useRef<HTMLInputElement>(null)
  const field = useRef<HTMLInputElement>(null)
  const returnToBase = useRef(false)
  const heading = useRef<HTMLHeadingElement>(null)
  const alert = useRef<HTMLDivElement>(null)
  const request = useRef<AbortController>()
  const rows = data?.selected
  const step = rows ? "review" : data ? "choose" : "file"
  const applied = data?.basePath ?? ""

  useEffect(() => () => request.current?.abort(), [])
  // Move focus with the change of step. Waiting a frame can steal the user's
  // next keystroke if they already started editing or choosing endpoints.
  useLayoutEffect(() => {
    heading.current?.focus({ preventScroll: true })
    heading.current?.scrollIntoView({ block: "nearest" })
  }, [step, rows, file])
  useLayoutEffect(() => {
    if (busy || !returnToBase.current) return
    returnToBase.current = false
    const input = field.current
    const box = input?.closest("details")
    if (box && !box.open) box.querySelector("summary")?.focus()
    else (input ?? heading.current)?.focus()
  }, [busy, data])
  useLayoutEffect(() => {
    if (!error || busy) return
    alert.current?.focus({ preventScroll: true })
    alert.current?.scrollIntoView({ block: "nearest" })
  }, [error, busy])

  async function act(work: (signal: AbortSignal) => Promise<void>) {
    if (busy) return
    const { signal } = (request.current = new AbortController())
    setBusy(true)
    setError("")
    try {
      await work(signal)
    } catch (e) {
      if (signal.aborted) return
      // An approval is used once. After any problem, start from the selection.
      if (e instanceof FileChanged) {
        setFile(undefined)
        setData(undefined)
      } else setData((d) => d && { ...d, selected: undefined, stamp: undefined })
      setError(e instanceof TypeError || e instanceof SyntaxError
        ? "The local app did not answer. " + (rows ? "The tests may already be saved. Preview them again to see." : "Check that it is still running.")
        : message(e))
    } finally {
      if (!signal.aborted) setBusy(false)
    }
  }
  const input = async (from: File, basePath: string, paths?: string[], start = prefix) => ({
    target: site.name,
    document: await read(from),
    ...(basePath && { basePath }),
    ...(start !== site.name && { prefix: start }),
    ...(paths && { paths }),
  })
  const list = (from: File, basePath: string) =>
    act(async (signal) => {
      if (from.size > webLimits.mebibytes * 1024 ** 2) throw new Error(tooLarge(site.name))
      const next = await api<ImportPreview>("openapi/review", await input(from, basePath, undefined, site.name), signal)
      // A new base path keeps the choice. Another file starts a new one.
      const known = next.available.map((a) => a.path)
      setSelected(from === file ? selected.map((p) => basePath + p.slice(applied.length)).filter((p) => known.includes(p)) : [])
      if (from === file) returnToBase.current = true
      else setPrefix(site.name)
      setFile(from)
      setBase(basePath)
      setQuery("")
      setData(next)
    })
  const review = (paths: string[], start = prefix) => {
    if (!/^[a-z][a-z0-9-]{0,47}$/.test(start))
      return setError("Start the test names with a lowercase letter. Use lowercase letters, digits and hyphens.")
    return act(async (signal) => {
      const next = await api<ImportPreview>("openapi/review", await input(file!, applied, paths, start), signal)
      setSelected(paths)
      setPrefix(start)
      setData(next)
    })
  }
  const save = () =>
    act(async (signal) => {
      const here = location.hash
      const body = { input: await input(file!, applied, selected), expect: data!.stamp }
      const { tests } = await api<Saved>("openapi/save", body, signal)
      await refresh?.()
      if (location.hash === here) location.hash = app(site.name, tests.map((t) => t.test))
    })
  const choose = (label: string, style: string) => (
    <>
      <button type="button" class={style} disabled={busy} onClick={() => picker.current?.click()}>
        <Icon name="file" size={15} /> {busy && step === "file" ? "Reading…" : label}
      </button>
      <input
        type="file"
        accept=".json,application/json"
        hidden
        ref={picker}
        aria-label="OpenAPI JSON file"
        onChange={(e) => {
          const chosen = e.currentTarget.files?.[0]
          // Choosing the same file again must count as a change.
          e.currentTarget.value = ""
          if (chosen) void list(chosen, "")
        }}
      />
    </>
  )
  const problem = <div ref={alert} tabIndex={-1} class="reuse-problem">{error && <Notice kind="error">{error}</Notice>}</div>

  if (!data)
    return (
      <section class="work-surface verify-pad openapi-start" aria-labelledby="openapi-title">
        <h2 id="openapi-title" tabIndex={-1} ref={heading}>Import from OpenAPI</h2>
        <p>
          Create tests from the public GET endpoints in an OpenAPI 3.0 or 3.1 document. You pick the endpoints and
          review every check before anything is saved.
        </p>
        {problem}
        {choose("Choose JSON file", "btn primary")}
        <ul class="muted reuse-effect">
          <li>Up to {webLimits.mebibytes} MiB. Your browser passes the file to this local app only. Workbench does not keep a copy.</li>
          <li>Examples, descriptions and server addresses are ignored, so you can leave them in.</li>
          <li>Endpoint paths and field names become part of the tests and reports. Remove any that are confidential first.</li>
        </ul>
      </section>
    )

  if (rows) {
    const conflicts = rows.filter((r) => r.state === "conflict")
    const added = rows.filter((r) => r.state === "new")
    const fitting = rows.filter((r) => r.state !== "conflict")
    const endpoints = rows.filter((r) => r.newSource && r.state !== "conflict").length
    const lists = rows.length > 3 && rows.some((r) => r.notes.some((n) => n.reason === emptyListNote))
    return (
      <div class="verify-columns openapi-import">
        <section class="work-surface verify-pad" aria-labelledby="openapi-title">
          <h2 id="openapi-title" tabIndex={-1} ref={heading}>Review {count(rows.length, "test")}</h2>
          <p class="muted small">Nothing is saved yet. The site was not contacted.</p>
          <ul class="reuse-tests">
            {/* A conflict decides what happens next, so it comes first. */}
            {[...conflicts, ...fitting].map((r) => <Test key={r.path} row={r} open={rows.length <= 3} />)}
          </ul>
        </section>
        <aside class="work-surface verify-pad deploy-summary" ref={sidebar}>
          <h2>{conflicts.length ? "Cannot save yet" : added.length ? "If you save" : "Already saved"}</h2>
          {conflicts.length ? (
            <>
              <p>
                {count(conflicts.length, "test")} {conflicts.length === 1 ? "conflicts" : "conflict"} with something you
                already have. Saved tests are never replaced.
              </p>
              {!!fitting.length && (
                <button type="button" class="btn primary" disabled={busy} onClick={() => review(fitting.map((r) => r.path))}>
                  Leave out {conflicts.length} and review {fitting.length}
                </button>
              )}
              <form
                class="openapi-names"
                onSubmit={(e) => {
                  e.preventDefault()
                  void review(selected, new FormData(e.currentTarget).get("prefix") as string)
                }}
              >
                <label>
                  Or start the test names with
                  <input name="prefix" defaultValue={prefix} maxLength={48} disabled={busy} autoComplete="off"
                    autoCapitalize="none" spellcheck={false} />
                </label>
                <button class="btn" disabled={busy}>Preview new names</button>
              </form>
            </>
          ) : (
            <ul class="reuse-effect">
              <li>
                {added.length ? count(added.length, "test") : "Nothing new"}
                {!!endpoints && " and " + count(endpoints, "endpoint")} will be added to {site.name}.
              </li>
              {fitting.length > added.length && !!added.length && (
                <li>{count(fitting.length - added.length, "test")} already saved. {fitting.length - added.length === 1 ? "It stays" : "They stay"} unchanged.</li>
              )}
              <li>Nothing runs until you start it. Each test then sends one guest GET to {data.origin}.</li>
              <li>A pass covers only the listed checks.</li>
              {lists && <li>A checked list needs at least one item. An empty list cannot pass.</li>}
            </ul>
          )}
          {problem}
          {!conflicts.length && (added.length ? (
            <button type="button" class="btn primary" disabled={busy || !data.stamp} onClick={save}>
              <Icon name="save" /> {busy ? "Saving…" : "Save " + count(added.length, "test")}
            </button>
          ) : (
            <a class="btn primary" href={app(site.name, rows.map((r) => r.test))}>Select these tests <Icon name="right" /></a>
          ))}
          <button type="button" class="link" disabled={busy}
            onClick={() => { setError(""); setData({ ...data, selected: undefined, stamp: undefined }) }}>
            <Icon name="back" size={15} /> Change selection
          </button>
        </aside>
      </div>
    )
  }

  const all = data.available.map((a) => a.path)
  const words = query.toLowerCase().split(/\s+/).filter(Boolean)
  const shown = data.available.filter((a) => words.every((w) => a.path.toLowerCase().includes(w)))
  const picked = shown.filter((a) => selected.includes(a.path)).length
  const pick = (some: string[], on: boolean) =>
    setSelected(all.filter((p) => (some.includes(p) ? on : selected.includes(p))))
  const typed = base.trim()
  const over = selected.length > webLimits.endpoints
  return (
    <div class={"openapi-import" + (all.length ? " verify-columns openapi-choose" : "")}>
      <section class="work-surface" aria-labelledby="openapi-title">
        <div class="verify-pad row wrap spread">
          <div class="openapi-file">
            <h2 id="openapi-title" tabIndex={-1} ref={heading}>{all.length ? "Choose endpoints" : "No endpoints to import"}</h2>
            <p class="muted small">{file!.name} · OpenAPI {data.document.version}</p>
          </div>
          {choose("Choose another file", "link small")}
          {!!all.length && (
            <p class="openapi-advice">
              Choose only endpoints you know are safe to read. Workbench checks the paths and the access rules in the file.
            </p>
          )}
          {!!all.length && (
            <details class="openapi-base" open={!!data.notes.length || !!applied}>
              <summary>Base path</summary>
              {data.notes.map((n) => <p key={n}>{n}</p>)}
              <form
                onSubmit={(e) => {
                  e.preventDefault()
                  if (typed !== applied) void list(file!, typed)
                }}
              >
                <input ref={field} value={base} disabled={busy} maxLength={1024} placeholder="/api/v1" autoComplete="off"
                  autoCapitalize="none" spellcheck={false} aria-label="Base path" aria-describedby="openapi-base"
                  onInput={(e) => setBase(e.currentTarget.value)} />
                <button class="btn" disabled={busy || typed === applied}>{typed || !applied ? "Apply" : "Remove"}</button>
              </form>
              <p class="muted small" id="openapi-base">Optional. Goes before every path in the document.</p>
            </details>
          )}
        </div>
        {!!all.length && (
          <>
            {all.length > long && (
              <div class="openapi-search">
                <label class="search">
                  <Icon name="find" size={16} />
                  <input type="search" aria-label="Search endpoints" placeholder="Search endpoints" value={query}
                    onInput={(e) => setQuery(e.currentTarget.value)} />
                  <span class="count" aria-live="polite" aria-label={shown.length + " shown"}>{shown.length}</span>
                </label>
              </div>
            )}
            <div class="deploy-bulk">
              {!!shown.length && (
                <label>
                  <input type="checkbox" checked={picked === shown.length} indeterminate={picked > 0 && picked < shown.length}
                    disabled={busy} onChange={(e) => pick(shown.map((a) => a.path), e.currentTarget.checked)} />
                  {shown.length < all.length ? "Select " + shown.length + " shown" : "Select all"}
                </label>
              )}
              <span class="muted" role="status">{selected.length} of {all.length} selected</span>
            </div>
            {!shown.length && <p class="verify-pad" role="status">No endpoints match.</p>}
            <fieldset class="openapi-list">
              <legend class="sr-only">Endpoints to import</legend>
              {shown.map((a) => (
                <label class="deploy-pick" key={a.path}>
                  <input type="checkbox" checked={selected.includes(a.path)} disabled={busy}
                    onChange={(e) => pick([a.path], e.currentTarget.checked)} />
                  <span><b>GET {a.path}</b>{" "}<small>{count(a.checks, "check")}</small></span>
                </label>
              ))}
            </fieldset>
          </>
        )}
        <Skipped data={data} />
        {!all.length && error && <div class="verify-pad">{problem}</div>}
      </section>
      {!!all.length && <aside class="work-surface verify-pad deploy-summary" ref={sidebar}>
        <h2>Preview before saving</h2>
        <p class="muted small">See each check and its limits first. The preview does not contact the site.</p>
        <p class="muted small">
          {data.room
            ? site.name + " has room for " + count(data.room, "new endpoint") + "."
            : site.name + " has no room for new endpoints. You can still use those it already has."}
        </p>
        {/* On a phone this block stays at the bottom of the screen. */}
        <div class="deploy-run">
          {over && <p class="verify-issue">Choose up to {webLimits.endpoints} endpoints at a time.</p>}
          {problem}
          <div class="deploy-go">
            <strong>{typed !== applied ? "Apply the base path first" : selected.length ? count(selected.length, "endpoint") + " selected" : "Choose an endpoint"}</strong>
            <button type="button" class="btn primary" disabled={busy || !selected.length || over || typed !== applied}
              onClick={() => review(selected)}>
              {busy ? "Checking…" : "Preview tests"} <Icon name="right" />
            </button>
          </div>
        </div>
      </aside>}
    </div>
  )
}
