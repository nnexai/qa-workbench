import type { ComponentChildren } from "preact"
import { useEffect, useLayoutEffect, useRef, useState } from "preact/hooks"
import type { FirstReview, FirstSave } from "../src/first-check.ts"
import { api, Icon, message, Notice, type Refresh } from "./ui.tsx"
import { runReport } from "./verify-shared.tsx"

export const firstCheckRoute = "#runs/test-url"
const deployment = (site: string) => "#runs/deployment/" + site
const bodies = { json: "Any valid JSON", object: "A JSON object", array: "A JSON list", none: "Status only" }
type Screen = "phone" | "desktop"
type Saved = Extract<FirstSave, { saved: true }>
type Problem = { text: string; field?: "url" | "place" | "site" | "test"; suggestion?: string }

// A dropped connection or a cut-off reply says nothing about the outcome.
// Every deliberate refusal arrives as an ordinary error message.
const lost = (e: unknown) => e instanceof TypeError || e instanceof SyntaxError

function Option({ id, name, checked, choose, title, children }: {
  id?: string
  name: string
  checked: boolean
  choose: () => void
  title: string
  children?: ComponentChildren
}) {
  return (
    <label class={"first-option" + (checked ? " selected" : "")}>
      <input id={id} type="radio" name={name} checked={checked} onChange={choose} />
      <span>
        <b>{title}</b>
        {children && <small>{children}</small>}
      </span>
    </label>
  )
}

export type FirstAddress = { url: string; kind: "page" | "json" }

export function FirstCheck({ refresh, initial }: { refresh?: Refresh; initial?: FirstAddress }) {
  const [url, setUrl] = useState(initial?.url ?? "")
  const [kind, setKind] = useState<FirstAddress["kind"]>(initial?.kind ?? "page")
  const [screens, setScreens] = useState<Screen[]>(["phone", "desktop"])
  const [screenshots, setScreenshots] = useState(true)
  const [hosts, setHosts] = useState("")
  const [status, setStatus] = useState("200")
  const [body, setBody] = useState<keyof typeof bodies>("json")
  const [field, setField] = useState("")
  const [reviewed, setReviewed] = useState<{ review: FirstReview; input: object }>()
  // Reflect the selection immediately. Only a completed review can change the save target.
  const [pendingSite, setPendingSite] = useState<string>()
  // An app at the same host is never picked for the user, and neither is another
  // copy of it. Saving waits for an explicit choice of one or the other.
  const [decided, setDecided] = useState(false)
  // Suggestions follow the review. A name the user typed stays put.
  const [names, setNames] = useState<{ site?: string; test?: string }>({})
  const [saved, setSaved] = useState<Saved>()
  const [unsure, setUnsure] = useState(false)
  const [busy, setBusy] = useState("")
  const [problem, setProblem] = useState<Problem>()
  const top = useRef<HTMLDivElement>(null)
  const review = reviewed?.review
  const open = !!review?.nearby.length && !decided && pendingSite === undefined
  const selectedSite = pendingSite ?? review?.site
  const step = saved ? "saved" : review ? "review" : "form"
  const site = review?.site ?? names.site ?? review?.names.site ?? ""
  const test = names.test ?? review?.names.test ?? ""
  const first = useRef(true)
  const ready = 200 <= Number(status) && Number(status) < 300
  const reply = ready ? body : "none"

  // The address form on Apps already requested a review. Only the local plan
  // is read here. Running or saving still needs the user's explicit choice.
  useEffect(() => {
    if (initial) void preview()
  }, [])

  useLayoutEffect(() => {
    if (first.current) {
      first.current = false
      return
    }
    window.scrollTo(0, 0)
    top.current?.querySelector<HTMLElement>(step === "form" ? "#first-url" : "h2")?.focus({ preventScroll: true })
  }, [step])
  // Controls are disabled while a request runs, which drops keyboard focus.
  // Put it on the problem, or back where the user was.
  const origin = useRef<Element | null>(null)
  function begin(action: string) {
    origin.current = document.activeElement
    setBusy(action)
    setProblem(undefined)
  }
  useLayoutEffect(() => {
    if (busy) return
    const from = origin.current
    origin.current = null
    if (problem) {
      const target = top.current?.querySelector<HTMLElement>("#first-" + (problem.field ?? "problem"))
      target?.focus({ preventScroll: true })
      top.current?.querySelector("#first-problem")?.scrollIntoView({ block: "nearest" })
    } else if (from instanceof HTMLElement && from.isConnected && document.activeElement === document.body) from.focus()
  }, [problem, busy])

  async function preview(chosen?: string, choice = false) {
    if (busy) return
    if (choice) setPendingSite(chosen ?? "")
    begin("review")
    try {
      if (kind === "json" && !/^[1-5]\d\d$/.test(status)) throw new Error("Enter an expected status from 100 to 599.")
      const input =
        kind === "page"
          ? { kind, url, site: chosen, screens, screenshots, hosts: hosts.split(/[\s,]+/).filter(Boolean) }
          : { kind, url, site: chosen, status: Number(status), body: reply, field: reply === "none" ? "" : field.trim() }
      const review = await api<FirstReview>("first-check/review", input)
      setReviewed({ review, input })
      setDecided(choice)
      setUnsure(false)
    } catch (e) {
      const text = lost(e) ? "The local app did not answer. Check that it is still running." : message(e)
      setProblem({ text, field: !reviewed && /address|path|query/i.test(text) && !/asset host/i.test(text) ? "url" : undefined })
    } finally {
      setPendingSite(undefined)
      setBusy("")
    }
  }

  async function settle(result: Saved, here: string) {
    if (result.report && !result.already) {
      void refresh?.()
      if (location.hash === here) location.hash = runReport(result.report)
      return
    }
    await refresh?.()
    setSaved(result)
  }
  async function save(run: boolean) {
    if (busy || !reviewed) return
    if (open) return setProblem({ text: "Choose where to save this test.", field: "place" })
    begin(run ? "run" : "save")
    const here = location.hash
    const payload = { input: reviewed.input, expect: reviewed.review.stamp, site, test }
    try {
      const result = await api<FirstSave>("first-check/" + (run ? "run" : "save"), payload)
      setUnsure(false)
      if (result.saved) await settle(result, here)
      else if (result.reason === "name")
        setProblem({ text: result.message, field: result.field, suggestion: result.suggestion })
      else {
        setReviewed(undefined)
        setProblem({ text: result.message })
      }
    } catch (e) {
      if (lost(e)) await find()
      else setProblem({ text: message(e) })
    } finally {
      setBusy("")
    }
  }
  // Ask what happened. Never repeat the save or the run to find out.
  async function find() {
    if (!reviewed) return
    begin("find")
    try {
      const payload = { input: reviewed.input, expect: reviewed.review.stamp, site, test }
      const result = await api<Saved | { saved: false }>("first-check/find", payload)
      setUnsure(false)
      if (result.saved) {
        await refresh?.()
        setSaved({ ...result, already: true })
      } else setProblem({ text: "The reply was lost and no test was saved. You can try again." })
    } catch (e) {
      setUnsure(true)
      setProblem({
        text: lost(e)
          ? "The local app stopped answering. Your test may already be saved. Check once the app is running."
          : message(e) + " Your test may already be saved. Enter the same address again to find it.",
      })
    } finally {
      setBusy("")
    }
  }
  async function start() {
    if (busy || !saved) return
    begin("start")
    const here = location.hash
    try {
      const result = await api<Omit<Saved, "saved">>("first-check/start", { site: saved.site, test: saved.test })
      if (result.report) await settle({ ...result, saved: true }, here)
      else setSaved({ ...result, saved: true })
    } catch (e) {
      setProblem({ text: lost(e) ? "The local app did not answer. Starting again opens the same report if one exists." : message(e) })
    } finally {
      setBusy("")
    }
  }
  function edit() {
    setReviewed(undefined)
    setProblem(undefined)
    setUnsure(false)
  }
  function again() {
    setSaved(undefined)
    setNames({})
    setUrl("")
    edit()
  }

  const cleaned = url.trim().split(/[?#]/)[0]!
  const invalid = (name: Problem["field"]) =>
    problem?.field === name ? { "aria-invalid": true, "aria-describedby": "first-problem" } : {}
  const error = problem && (
    <div id="first-problem" tabIndex={-1}>
      <Notice kind="error">
        {problem.text}
        {problem.field === "url" && /query/.test(problem.text) && cleaned !== url.trim() && (
          <button type="button" class="btn" onClick={() => {
            setUrl(cleaned)
            setProblem(undefined)
            top.current?.querySelector<HTMLElement>("#first-url")?.focus()
          }}>Remove it</button>
        )}
        {problem.suggestion && (
          <button type="button" class="btn" onClick={() => {
            const target = problem.field as "site" | "test"
            setNames({ ...names, [target]: problem.suggestion })
            setProblem(undefined)
            top.current?.querySelector<HTMLElement>("#first-" + target)?.focus()
          }}>Use {problem.suggestion}</button>
        )}
      </Notice>
    </div>
  )

  return (
    <section class="page verification first-check">
      <a class="link verification-back" href="#apps">
        <Icon name="back" size={15} /> All apps
      </a>
      <h1>Test a URL</h1>
      <p class="lede">Check a page or JSON endpoint as a guest and keep the test for later releases.</p>
      <div ref={top} class="work-surface verify-pad" aria-busy={!!busy}>
        {step === "form" && (
          <form noValidate onSubmit={(e) => { e.preventDefault(); void preview() }}>
            <fieldset disabled={!!busy}>
              <label for="first-url">Address</label>
              <input id="first-url" type="text" inputMode="url" value={url} maxLength={4096} placeholder="https://example.com"
                autoComplete="off" autoCapitalize="none" spellcheck={false} {...invalid("url")}
                onInput={(e) => { setUrl(e.currentTarget.value); setProblem(undefined) }} />
              <p class="muted small">Only test sites you are allowed to test. Use a public address without private values.</p>
              {problem?.field === "url" && error}
              <div class="first-group" role="radiogroup" aria-labelledby="first-kind">
                <h2 id="first-kind">What is it?</h2>
                <div class="first-options">
                  <Option name="kind" title="Web page" checked={kind === "page"} choose={() => { setKind("page"); setProblem(undefined) }}>
                    Open it in a fresh browser
                  </Option>
                  <Option name="kind" title="JSON endpoint" checked={kind === "json"} choose={() => { setKind("json"); setProblem(undefined) }}>
                    Send one GET request
                  </Option>
                </div>
              </div>
              {kind === "page" ? (
                <>
                  <div class="first-group" role="group" aria-labelledby="first-screens">
                    <h2 id="first-screens">Screen sizes</h2>
                    {([["phone", "Phone · 390 px"], ["desktop", "Desktop · 1280 px"]] as const).map(([id, label]) => (
                      <label class="checkbox" key={id}>
                        <input type="checkbox" checked={screens.includes(id)}
                          onChange={(e) => setScreens((["phone", "desktop"] as const).filter((s) => s === id ? e.currentTarget.checked : screens.includes(s)))} />
                        {label}
                      </label>
                    ))}
                  </div>
                  <details class="advanced">
                    <summary>Screenshots and asset hosts</summary>
                    <label class="checkbox">
                      <input type="checkbox" checked={screenshots} onChange={(e) => setScreenshots(e.currentTarget.checked)} />
                      Keep screenshots on this computer as evidence
                    </label>
                    <label for="first-hosts">Asset hosts <span class="muted">(optional)</span></label>
                    <textarea id="first-hosts" rows={2} value={hosts} placeholder="https://cdn.example.com" spellcheck={false}
                      autoCapitalize="none" aria-describedby="first-hosts-help" onInput={(e) => setHosts(e.currentTarget.value)} />
                    <p class="muted small" id="first-hosts-help">
                      Scripts, fonts and images from other hosts are blocked unless you list them here. Enter one origin per line.
                    </p>
                  </details>
                </>
              ) : (
                <div class="first-group">
                  <h2>Expected response</h2>
                  <div class="first-fields">
                    <label>HTTP status
                      <input value={status} inputMode="numeric" maxLength={3} autoComplete="off" onInput={(e) => setStatus(e.currentTarget.value)} />
                    </label>
                    <label>Response body
                      <select value={reply} disabled={!ready} onChange={(e) => setBody(e.currentTarget.value as keyof typeof bodies)}>
                        {Object.entries(bodies).map(([id, label]) => <option key={id} value={id}>{label}</option>)}
                      </select>
                    </label>
                  </div>
                  {reply === "none" ? (
                    <p class="muted small">{ready ? "The response body will not be checked." : "Only the status can be checked outside 200 to 299."}</p>
                  ) : (
                    <label class="first-field">Required field <span class="muted">(optional)</span>
                      <input value={field} maxLength={350} placeholder="/version" autoComplete="off" autoCapitalize="none"
                        spellcheck={false} onInput={(e) => setField(e.currentTarget.value)} />
                    </label>
                  )}
                </div>
              )}
              {problem && problem.field !== "url" && error}
              <div class="first-actions">
                <button class="btn primary">{busy ? "Preparing…" : "Review test"} <Icon name="right" /></button>
                <span class="muted small">Nothing is sent to the site yet.</span>
              </div>
            </fieldset>
          </form>
        )}

        {step === "review" && review && (
          <form noValidate onSubmit={(e) => { e.preventDefault(); void save(true) }}>
            <fieldset disabled={!!busy}>
              <div class="row wrap spread">
                <h2 tabIndex={-1}>Review test</h2>
                <button type="button" class="link small" onClick={edit}><Icon name="edit" size={15} /> Edit</button>
              </div>
              <div class="first-target">
                <span class="muted small">{review.kind === "page" ? "Guest browser · opens with GET" : "Guest request · one GET"}</span>
                <strong>{review.address}</strong>
                <span>{review.kind === "page"
                  ? "At " + review.widths.map((w) => (w === 390 ? "phone " : "desktop ") + w + " px").join(" and ") + (review.widths.length > 1 ? ", one fresh visit each" : ", one fresh visit")
                  : "No browser, cookies or redirects"}</span>
              </div>
              {/^http:/i.test(review.address) && !/^http:\/\/(?:localhost|127\.0\.0\.1|\[::1\])(?:[:/]|$)/i.test(review.address) && (
                <Notice kind="warn">This address uses HTTP. If the site redirects to HTTPS, the check will stop there. Edit the address to use https:// instead.</Notice>
              )}
              <h3>What it checks</h3>
              <ul class="first-checks">{review.checks.map((c) => <li key={c}>{c}</li>)}</ul>
              <p class="first-limit">
                {review.kind === "page"
                  ? "A pass covers these page basics at the sizes shown. It does not show that sign-in, checkout or any other user journey works."
                  : "A pass covers this response at one moment. It does not show that the data is correct or that an app can use it."}
              </p>
              {review.kind === "page" && !review.hosts.length && (
                <p class="muted small">
                  Files from other hosts are blocked. If the page requests any, the result is inconclusive. Choose Edit to list trusted asset hosts.
                </p>
              )}
              {review.kind === "page" && (
                <details>
                  <summary>Browser access and evidence</summary>
                  <p>Page scripts can read from this site. Submissions, other write requests and pages on other hosts are blocked.</p>
                  {!!review.hosts.length && <p>The page can also read from {review.hosts.join(", ")}.</p>}
                  <p>{review.screenshots ? "Screenshots stay on this computer with the report." : "No screenshots are kept."}</p>
                  {review.ready && <p>The check waits for the ready marker saved with this site.</p>}
                  <p>Locale {review.locale} · time zone {review.timezone}</p>
                </details>
              )}
              {!!review.saved.length && (
                <Notice>
                  This address already has the same kind of test.{" "}
                  {review.saved.slice(0, 3).map((s) => (
                    <a class="link" key={s.test} href={deployment(s.site)}>Open {s.test} in {s.site}</a>
                  ))}
                </Notice>
              )}
              {review.sources.map((s) => (
                <Notice key={s.site + " " + s.id}>
                  {s.site} already reads this address as the endpoint <b>{s.id}</b>
                  {s.tests.length ? " in " + s.tests.slice(0, 3).join(", ") + (s.tests.length > 3 ? " and " + (s.tests.length - 3) + " more" : "") : ""}. It stays unchanged.
                </Notice>
              ))}
              <div class="first-group">
                <h3 id="first-save">Save as</h3>
                {!!review.nearby.length && (
                  <p class="muted small">
                    {review.nearby.length > 1 ? "These apps use" : "This app uses"} the same host. Tests in one app can run together.
                  </p>
                )}
                {!!(review.sites.length || review.nearby.length) && (
                  <div class="first-options" role="radiogroup" aria-labelledby="first-save" {...invalid("place")}>
                    {review.nearby.map((s, i) => (
                      <Option key={s.name} id={i ? undefined : "first-place"} name="site" title={"Add to " + s.name}
                        checked={selectedSite === s.name} choose={() => void preview(s.name, true)}>
                        Starts at {s.start} · {s.tests === 1 ? "1 test" : s.tests + " tests"}
                      </Option>
                    ))}
                    {review.sites.filter((s) => !s.issue).map((s) => (
                      <Option key={s.name} name="site" title={"Use " + s.name} checked={selectedSite === s.name} choose={() => void preview(s.name, true)}>
                        Adds a guest test. Its settings and sign-ins stay unchanged.
                      </Option>
                    ))}
                    <Option name="site" title="New app" checked={!open && !selectedSite} choose={() => void preview(undefined, true)}>Keeps existing apps unchanged</Option>
                  </div>
                )}
                {review.path !== undefined && (
                  <p class="first-limit">
                    Only this test opens <b>{review.path}</b>. The start address, settings and other tests of {review.site} stay unchanged.
                  </p>
                )}
                {!!review.limits.length && (
                  <ul class="first-notes">{review.limits.map((text) => <li key={text}>{text}</li>)}</ul>
                )}
                {review.sites.some((s) => s.issue) && (
                  <p class="muted small">{review.sites.filter((s) => s.issue).map((s) => s.name).join(", ")} cannot be reused because POST requests are allowed there.</p>
                )}
                {!open && <div class="first-fields first-names">
                  {!review.site && (
                    <label>App name
                      <input id="first-site" value={site} maxLength={48} autoComplete="off" autoCapitalize="none" spellcheck={false} {...invalid("site")}
                        onInput={(e) => { setNames({ ...names, site: e.currentTarget.value }); setProblem(undefined) }} />
                    </label>
                  )}
                  <label>Test name
                    <input id="first-test" value={test} maxLength={48} autoComplete="off" autoCapitalize="none" spellcheck={false} {...invalid("test")}
                      onInput={(e) => { setNames({ ...names, test: e.currentTarget.value }); setProblem(undefined) }} />
                  </label>
                </div>}
                {!open && <p class="muted small">Use lowercase letters, digits and hyphens.</p>}
              </div>
              {error}
              <div class="first-actions">
                {unsure ? (
                  <button type="button" class="btn primary" onClick={() => void find()}>
                    <Icon name="refresh" /> {busy ? "Checking…" : "Check what was saved"}
                  </button>
                ) : (
                  <>
                    <button class="btn primary"><Icon name="play" /> {busy === "run" ? "Saving and starting…" : busy === "find" ? "Checking…" : "Save and run"}</button>
                    <button type="button" class="btn" onClick={() => void save(false)}><Icon name="save" /> {busy === "save" ? "Saving…" : "Save only"}</button>
                  </>
                )}
              </div>
              <p class="muted small">Nothing has been sent to the site yet. Save and run starts the check in the background.</p>
            </fieldset>
          </form>
        )}

        {step === "saved" && saved && (
          <>
            <h2 tabIndex={-1}>{saved.report ? "Your test is saved and has a report" : "Your test is saved"}</h2>
            <p>
              <b>{saved.test}</b> on <b>{saved.site}</b>
              {saved.report ? "" : " · not run yet"}
            </p>
            {saved.already && !saved.report && <p class="muted">No report was found for it. Nothing was saved twice.</p>}
            {saved.problem && <Notice kind="warn">The check did not start. {saved.problem}</Notice>}
            {error}
            <div class="first-actions">
              {saved.report ? (
                <a class="btn primary" href={runReport(saved.report)}>Open report <Icon name="right" /></a>
              ) : (
                <button class="btn primary" disabled={!!busy} onClick={() => void start()}>
                  <Icon name="play" /> {busy ? "Starting…" : "Run saved test"}
                </button>
              )}
              <a class="btn" href={deployment(saved.site)}>Open all {saved.site} tests</a>
              <button class="link" disabled={!!busy} onClick={again}>Test another URL</button>
            </div>
            <p class="muted small">Run it with the other tests of this app from Apps.</p>
          </>
        )}
      </div>
      <p class="sr-only" role="status">{busy === "review" ? "Preparing the review" : busy === "find" ? "Checking what was saved" : busy ? "Working" : ""}</p>
    </section>
  )
}
