import { render } from "preact"
import { useCallback, useEffect, useState } from "preact/hooks"
import type { Catalog, Models, Role, Environment } from "../src/model.ts"
import { RecentUsage } from "./agent-work.tsx"
import { Planning } from "./planning.tsx"
import { Composer } from "./composer.tsx"
import { Collections, Organize, CollectionFilter, applies } from "./collections.tsx"
import { Requirement, Runs } from "./run-view.tsx"
import {
  api,
  Badge,
  displayDate,
  Icon,
  Mark,
  message,
  Modal,
  Notice,
  targetLabel,
  type Open,
  type OpenTest,
  type Refresh,
} from "./ui.tsx"

type Shared = { data: Catalog; open: Open; refresh: Refresh }
function Saved({ data, open, refresh }: Shared) {
  const [collection, setCollection] = useState("")
  const [del, setDel] = useState("")
  const [err, setErr] = useState("")
  const [query, setQuery] = useState("")
  const [target, setTarget] = useState("")
  const targets = [...new Set(data.cases.map((c) => c.request.target))].sort()
  const scope = targets.includes(target) ? target : ""
  const terms = query.toLowerCase().trim().split(/\s+/)
  const list = data.cases.filter(({ name, request }) => {
    if (!applies(data.collections, collection, { test: name }) || (scope && request.target !== scope))
      return false
    const text = [name, targetLabel(request.target), request.goal, ...(request.checks ?? [])]
      .join(" ")
      .toLowerCase()
    return terms.every((t) => text.includes(t))
  })
  return (
    <section class="page">
      <h1>Saved tests</h1>
      <p class="lede">Rerun the same checks and widths without asking a model to plan again.</p>
      {data.cases.length > 0 && (
        <div class="row wrap saved-filters">
          <label class="search">
            <Icon name="find" size={16} />
            <input
              type="search"
              aria-label="Search saved tests"
              placeholder="Search saved tests"
              value={query}
              onInput={(e) => setQuery(e.currentTarget.value)}
            />
            <span class="count" aria-live="polite">
              {list.length}
            </span>
          </label>
          <CollectionFilter all={data.collections} value={collection} change={setCollection} />
          {targets.length > 1 && (
            <select
              aria-label="Filter by environment"
              value={scope}
              onChange={(e) => setTarget(e.currentTarget.value)}
            >
              <option value="">All environments</option>
              {targets.map((t) => (
                <option key={t} value={t}>
                  {targetLabel(t)}
                </option>
              ))}
            </select>
          )}
        </div>
      )}
      {data.cases.length > 0 && !list.length && (
        <div class="empty">
          <p>No saved tests match these filters.</p>
          <button
            class="btn"
            onClick={() => {
              setQuery("")
              setTarget("")
              setCollection("")
            }}
          >
            Clear filters
          </button>
        </div>
      )}
      <div class="cardgrid">
        {list.map((c) => (
          <article key={c.name} class="card">
            <div class="row spread">
              <span class="overline">
                <Icon name="save" size={16} />
                {c.name}
              </span>
              <button class="icon" aria-label={"Delete " + c.name} onClick={() => setDel(c.name)}>
                <Icon name="trash" size={16} />
              </button>
            </div>
            <Requirement goal={c.request.goal} heading="h2" />
            <p>
              {targetLabel(c.request.target)} · {c.request.widths?.join(" / ")} px
            </p>
            <div class="row wrap chips">
              {c.requiresCommit && <span class="caution">Requires submission approval</span>}
              {c.request.checks?.map((id) => (
                <code key={id}>{id}</code>
              ))}
            </div>
            {c.latest ? (
              <a class="row wrap saved-result" href={"#runs/" + c.latest.id}>
                <Badge value={c.latest.verdict} /> Latest run · {displayDate(c.latest.started)}
                <Icon name="right" size={14} />
              </a>
            ) : (
              <span class="minor">No matching run yet</span>
            )}
            <Organize data={data} refresh={refresh} item={{ test: c.name }} />
            <div class="card-bottom">
              <button class="btn" onClick={() => open({ input: c.request })}>
                Edit copy
              </button>
              <button class="btn primary" onClick={() => open({ saved: c.name })}>
                <Icon name="play" size={14} />
                Preview
              </button>
            </div>
          </article>
        ))}
      </div>
      {!data.cases.length && (
        <div class="empty">
          <Icon name="save" size={30} />
          <h2>No saved tests yet</h2>
          <p>Preview a plan and choose Save as test.</p>
          <button class="btn" onClick={() => open({ input: data.exampleRequest })}>
            Try the example
          </button>
        </div>
      )}
      {del && (
        <Modal title="Remove saved test?" onClose={() => setDel("")}>
          <div class="modal-body">
            <p>Remove {del} from this computer? Previous runs will remain.</p>
            {err && <Notice kind="error">{err}</Notice>}
            <div class="footer">
              <button class="btn" onClick={() => setDel("")}>
                Cancel
              </button>
              <button
                class="btn danger"
                onClick={async () => {
                  try {
                    await api("unsave", { name: del })
                    setDel("")
                    await refresh()
                  } catch (e) {
                    setErr(message(e))
                  }
                }}
              >
                Remove test
              </button>
            </div>
          </div>
        </Modal>
      )}
    </section>
  )
}
function accessFields(env?: Environment) {
  return (
    <>
      <label class="checkbox">
        <input type="checkbox" name="screenshots" defaultChecked={!!env?.screenshots} />
        Allow local screenshots for guest runs
      </label>
      <label class="checkbox">
        <input type="checkbox" name="allowModels" defaultChecked={!!env?.allowModels} />
        Enable agent tests by default
      </label>
      <label class="checkbox">
        <input type="checkbox" name="allowScripts" defaultChecked={env?.allowScripts !== false} />
        Allow isolated Python and JavaScript
      </label>
      <Notice>
        Agents can interact with visible controls. The goal, visible text and evidence may go to your model
        provider. Use disposable test data.
      </Notice>
      <details
        class="advanced"
        open={
          !!(
            env?.readPaths?.length ||
            env?.agentWritePaths?.length ||
            env?.agentCommitPaths?.length ||
            env?.commitOrigins?.length
          )
        }
      >
        <summary>Network permissions</summary>
        <p class="helper">
          One same-origin path per line. A trailing slash on a named path allows its subtree. The root path
          matches only itself. Leave blank to block writes.
        </p>
        <label>
          Read-only POST paths
          <textarea
            name="readPaths"
            class="path-list"
            rows={3}
            defaultValue={env?.readPaths?.join("\n") || ""}
            placeholder="/search"
          />
        </label>
        <p class="helper">
          Use only endpoints you have verified do not change state. Applies to inspections too.
        </p>
        <label>
          Agent write paths
          <textarea
            name="agentWritePaths"
            class="path-list"
            rows={3}
            defaultValue={env?.agentWritePaths?.join("\n") || ""}
            placeholder="/drafts/"
          />
        </label>
        <p class="helper">
          Allow routine edits such as saving a draft here. Recorded actions use these permissions too. Keep
          final submissions and destructive actions out of this list.
        </p>
        <details class="advanced" open={!!(env?.agentCommitPaths?.length || env?.commitOrigins?.length)}>
          <summary>Submissions that need approval</summary>
          <p class="helper">
            Optional. For disposable test systems only. A final action such as submitting a form needs
            approval for each run. Keep these paths separate from routine edits.
          </p>
          <label>
            Submission POST paths
            <textarea
              name="agentCommitPaths"
              class="path-list"
              rows={2}
              defaultValue={env?.agentCommitPaths?.join("\n") || ""}
              placeholder="/sandbox/submit"
            />
          </label>
          <label>
            External submission origins
            <textarea
              name="commitOrigins"
              class="path-list"
              rows={2}
              defaultValue={env?.commitOrigins?.join("\n") || ""}
              placeholder="https://service.example.invalid"
            />
          </label>
          <p class="helper">
            Only for redirects to another service, such as a test payment provider. Use one exact HTTPS origin
            per line, without a path or trailing slash. Approved tests can send data there.
          </p>
        </details>
      </details>
    </>
  )
}
function Environments({ data, open, refresh }: Shared) {
  const [show, setShow] = useState("")
  const [err, setErr] = useState("")
  const [busy, setBusy] = useState(false)
  const [binding, setBinding] = useState("fixture")
  const permit = data.environments.find((e) => show === "permissions/" + e.name)
  function close() {
    setShow("")
    setErr("")
    setBinding("fixture")
  }
  return (
    <section class="page">
      <div class="row spread wrap">
        <h1>Environments</h1>
        <button class="btn" onClick={() => setShow("+")}>
          <Icon name="plus" />
          Add environment
        </button>
      </div>
      <p class="lede">Give a site a short name and keep test data on this computer.</p>
      <div class="cardgrid">
        {data.environments.map((env) => (
          <article key={env.name} class="card">
            <div class="row spread">
              <span class="env-symbol">
                <Icon name={env.builtin ? "screen" : "globe"} size={20} />
              </span>
              <small>{env.builtin ? "Built in" : "Local only"}</small>
            </div>
            <h2>{env.name}</h2>
            <p>{env.description || env.host}</p>
            <div class="rows">
              {[
                ["Host", env.host],
                ["Checks", env.checks.length],
                ["Agent tests", env.allowModels ? "Available" : "Off"],
                ["Test data", env.fixtures.join(", ") || "None"],
                ["Accounts", env.accounts.join(", ") || "Guest"],
                ["Widths", env.widths.join(", ") + " px"],
              ].map((pair) => (
                <div class="row spread" key={pair[0]}>
                  <span>{pair[0]}</span>
                  <b>{pair[1]}</b>
                </div>
              ))}
            </div>
            <div class="card-bottom">
              {!env.builtin && (
                <button class="btn" onClick={() => setShow(env.name)}>
                  Add data
                </button>
              )}
              {!env.builtin && (
                <button class="btn" onClick={() => setShow("permissions/" + env.name)}>
                  Permissions
                </button>
              )}
              <button class="btn" onClick={() => open({ input: `test ${env.name} for ` })}>
                Test here
                <Icon name="arrow" size={15} />
              </button>
            </div>
          </article>
        ))}
      </div>
      <div class="helperbox">
        <Icon name="lock" />
        <span>
          Private journeys, request permissions and account files live outside the project. Run{" "}
          <code>npm run qa -- doctor</code> to locate your workspace.
        </span>
      </div>
      {show && (
        <Modal
          title={
            permit ? "Permissions · " + permit.name : show === "+" ? "Add environment" : "Add data to " + show
          }
          onClose={close}
        >
          <form
            class="modal-body"
            onSubmit={async (e) => {
              e.preventDefault()
              setErr("")
              setBusy(true)
              const form = Object.fromEntries(new FormData(e.currentTarget)) as Record<string, string>
              try {
                const paths = (value?: string) => value?.split(/\s+/).filter(Boolean) ?? []
                const access = {
                  allowModels: !!form.allowModels,
                  allowScripts: !!form.allowScripts,
                  screenshots: !!form.screenshots,
                  readPaths: paths(form.readPaths),
                  agentWritePaths: paths(form.agentWritePaths),
                  agentCommitPaths: paths(form.agentCommitPaths),
                  commitOrigins: paths(form.commitOrigins),
                }
                if (permit) {
                  await api("permissions", { name: permit.name, ...access })
                } else if (show === "+") {
                  await api("environments", {
                    name: form.name,
                    url: form.url,
                    description: form.description,
                    timezone: form.timezone || undefined,
                    locale: form.locale || undefined,
                    ready: form.ready || undefined,
                    ...access,
                    widths: form.widths?.split(/[,\s]+/).map(Number),
                  })
                } else {
                  await api("bind", {
                    target: show,
                    name: form.name,
                    ...(binding === "fixture"
                      ? { fixture: JSON.parse(form.fixture!) }
                      : binding === "journey"
                        ? { journey: JSON.parse(form.journey!) }
                        : { state: form.state, marker: form.marker || undefined }),
                  })
                }
                await refresh()
                close()
              } catch (e) {
                setErr(message(e))
              } finally {
                setBusy(false)
              }
            }}
          >
            {permit ? (
              accessFields(permit)
            ) : show === "+" ? (
              <>
                <label>
                  Environment name
                  <input name="name" required placeholder="staging" />
                </label>
                <label>
                  Starting URL
                  <input type="url" name="url" required placeholder="Paste an HTTP or HTTPS address" />
                </label>
                <label>
                  Description
                  <input name="description" placeholder="Optional" />
                </label>
                <div class="grid3">
                  <label>
                    Widths in px
                    <input name="widths" defaultValue="390, 1280" required />
                  </label>
                  <label>
                    Locale
                    <input name="locale" defaultValue="en-GB" />
                  </label>
                  <label>
                    Time zone
                    <input name="timezone" defaultValue="UTC" />
                  </label>
                </div>
                <label>
                  Ready selector
                  <input name="ready" placeholder="Optional, e.g. main" />
                </label>
                {accessFields()}
              </>
            ) : (
              <>
                <div class="segmented">
                  {["fixture", "account", "journey"].map((t) => (
                    <button
                      type="button"
                      class={t === binding ? "selected" : ""}
                      onClick={() => setBinding(t)}
                    >
                      {t === "fixture" ? "Test data" : t === "account" ? "Account" : "Journey"}
                    </button>
                  ))}
                </div>
                <label>
                  Alias
                  <input required name="name" placeholder="sample-data" />
                </label>
                {binding === "fixture" ? (
                  <>
                    <label>
                      Test data (JSON)
                      <textarea
                        class="code"
                        name="fixture"
                        rows={6}
                        required
                        placeholder={'{\n  "title": "Field notes"\n}'}
                      />
                    </label>
                    <Notice>
                      A fixture supplies reusable values such as a draft title or a fictional name. Give it an
                      alias and use lowercase keys with string values. Use Account for sign-in.
                    </Notice>
                  </>
                ) : binding === "journey" ? (
                  <>
                    <label>
                      Journey definition
                      <textarea
                        class="code"
                        name="journey"
                        rows={12}
                        required
                        spellcheck={false}
                        defaultValue={JSON.stringify(
                          {
                            title: "Check menu dismissal",
                            keywords: ["menu"],
                            effect: "interact",
                            steps: [
                              { op: "click", selector: "[aria-haspopup=menu]" },
                              {
                                op: "expect",
                                id: "opened",
                                selector: "[role=menu]",
                                state: "visible",
                                title: "Menu opens",
                              },
                              { op: "press", selector: "[role=menuitem]:first-child", key: "Escape" },
                              {
                                op: "expect",
                                id: "return",
                                selector: "[aria-haspopup=menu]",
                                state: "focused",
                                title: "Focus returns",
                              },
                            ],
                          },
                          null,
                          2,
                        )}
                      />
                    </label>
                    <Notice>
                      Adjust the selectors for your application. Use commit for a submitting journey.
                      Configure allowed write paths separately on disk.
                    </Notice>
                  </>
                ) : (
                  <>
                    <label>
                      Browser state filename
                      <input required name="state" placeholder="reader.json" />
                    </label>
                    <label>
                      Signed-in selector
                      <input name="marker" placeholder="A control visible only when signed in" />
                    </label>
                    <Notice>
                      Register an existing Playwright storage state from the local accounts folder, or sign in
                      with <code>npm run qa -- login {show} reader --ready SELECTOR</code> instead.
                    </Notice>
                  </>
                )}
              </>
            )}
            {err && <Notice kind="error">{err}</Notice>}
            <div class="footer">
              <button class="btn ghost" type="button" onClick={close}>
                Cancel
              </button>
              <button class="btn primary" disabled={busy}>
                {permit
                  ? "Save permissions"
                  : show === "+"
                    ? "Add environment"
                    : binding === "fixture"
                      ? "Add test data"
                      : "Add " + binding}
              </button>
            </div>
          </form>
        </Modal>
      )}
    </section>
  )
}
const roleText: Record<Role, [string, string]> = {
  planner: ["Planning", "Turn the requirement into a plan and test data."],
  executor: ["Execution", "Drive the browser, run scripts and collect evidence."],
  reviewer: ["Review", "Check the evidence and request a live follow-up."],
  reporter: ["Reporting", "Summarize measured results, including missed checks."],
}
function Settings({ data, refresh }: Shared) {
  const [status, setStatus] = useState("")
  const [values, setValues] = useState<Models>(data.models)
  function change(role: Role, field: "model" | "thinking", value: string) {
    setValues((current) => ({
      ...current,
      [role]: { model: "", thinking: "medium", ...current[role], [field]: value },
    }))
    setStatus("Save to use these settings.")
  }
  const [err, setErr] = useState("")
  return (
    <section class="page settings">
      <div class="row spread">
        <h1>Models</h1>
        <span class="local">
          <span class={"dot " + (data.pi ? "pass" : "inconclusive")} />
          {data.pi ? "Runner ready" : "Runner unavailable"}
        </span>
      </div>
      <p class="lede">Use one model throughout or choose a model and thinking level for each role.</p>
      <form
        class="card"
        onSubmit={async (e) => {
          e.preventDefault()
          const models: Models = {}
          setStatus("")
          setErr("")
          for (const r of Object.keys(roleText) as Role[])
            if (values[r]?.model.trim())
              models[r] = { model: values[r]!.model.trim(), thinking: values[r]!.thinking }
          try {
            await api("models", models)
            await refresh()
            setStatus("Saved on this computer.")
          } catch (e) {
            setErr(message(e))
          }
        }}
      >
        {data.defaultModel && (
          <div class="row wrap spread defaults">
            <div>
              <small>Runner default</small>
              <p>{data.defaultModel}</p>
            </div>
            <button
              type="button"
              class="btn"
              onClick={() => {
                setValues(
                  Object.fromEntries(
                    Object.keys(roleText).map((role) => [
                      role,
                      { model: data.defaultModel!, thinking: "medium" },
                    ]),
                  ),
                )
                setStatus("Save to use these settings.")
              }}
            >
              Use for all roles
            </button>
          </div>
        )}
        {(Object.keys(roleText) as Role[]).map((r) => (
          <div class="role" key={r}>
            <div>
              <h2>{roleText[r][0]}</h2>
              <span>{roleText[r][1]}</span>
            </div>
            <label>
              Model
              <input
                name={r}
                placeholder="provider/model"
                value={values[r]?.model || ""}
                onInput={(e) => change(r, "model", e.currentTarget.value)}
              />
            </label>
            <label>
              Thinking
              <select
                name={r + "-level"}
                value={values[r]?.thinking || "medium"}
                onChange={(e) => change(r, "thinking", e.currentTarget.value)}
              >
                {["off", "minimal", "low", "medium", "high", "xhigh"].map((x) => (
                  <option key={x} value={x}>
                    {x}
                  </option>
                ))}
              </select>
            </label>
          </div>
        ))}
        <Notice>
          A single planner or executor can cover both roles. Leave review or reporting blank to skip it. With
          all roles blank, explicitly requested agent tests use the runner default when available.
          <br />
          The model can read the requirement, visible page text and evidence. Account files and screenshots
          stay local.
          <br />
          Isolated scripts · {data.runtimes?.join(" and ") || "Unavailable"}
        </Notice>
        {err && <Notice kind="error">{err}</Notice>}
        <div class="footer">
          <span role="status">{status}</span>
          <button class="btn primary">Save models</button>
        </div>
      </form>
      <RecentUsage />
    </section>
  )
}
function App() {
  const [catalog, setCatalog] = useState<Catalog>()
  const [error, setError] = useState("")
  const [compose, setCompose] = useState<OpenTest>()
  const [hash, setHash] = useState(location.hash)
  const [tab, selected] = hash.slice(1).split("/")
  const section = tab || "runs"
  const refresh = useCallback(async () => {
    try {
      const data = await api<Catalog>("catalog")
      setCatalog(data)
      setError("")
    } catch (e) {
      setError(message(e))
    }
  }, [])
  useEffect(() => {
    const update = () => {
      setHash(location.hash)
      window.scrollTo(0, 0)
      setCompose(undefined)
    }
    addEventListener("hashchange", update)
    addEventListener("focus", refresh)
    void refresh()
    const timer = setInterval(() => {
      if (!document.hidden) void refresh()
    }, 7000)
    return () => {
      removeEventListener("hashchange", update)
      removeEventListener("focus", refresh)
      clearInterval(timer)
    }
  }, [])
  function select(id?: string) {
    location.hash = id ? "runs/" + id : "runs"
  }
  const shared = catalog && { data: catalog, refresh, open: setCompose }
  return (
    <>
      <header class="top">
        <div class="shell">
          <a class="brand" href="#runs">
            <img width="31" height="31" src="/mark.svg" alt="" />
            QA Workbench
          </a>
          <nav aria-label="Workspace">
            {[
              ["runs", "Runs"],
              ["collections", "Collections"],
              ["saved", "Saved tests", "Saved"],
              ["environments", "Environments"],
              ["models", "Models"],
            ].map(([key, title, short]) => (
              <a
                key={key}
                href={"#" + key}
                aria-label={title}
                aria-current={
                  section === key || (section === "planning" && key === "runs") ? "page" : undefined
                }
              >
                {short ? (
                  <>
                    <span class="full-nav">{title}</span>
                    <span class="short-nav">{short}</span>
                  </>
                ) : (
                  title
                )}
              </a>
            ))}
          </nav>
          <div class="grow" />
          {catalog?.active ? (
            <button class="link small" title="View current run" onClick={() => select(catalog.active)}>
              <Mark value="running" />
              Running
            </button>
          ) : catalog?.planning ? (
            <a
              class="link small planning-link"
              title={catalog.planning.stage === "review" ? "Review proposed plan" : "View planning progress"}
              href={"#planning/" + catalog.planning.id}
            >
              <Mark value={catalog.planning.stage === "review" ? "review" : "running"} />
              {catalog.planning.stage === "review" ? "Plan ready" : "Planning"}
            </a>
          ) : (
            <span class="local">
              <span class="dot pass" />
              Local
            </span>
          )}
          <button
            class="btn primary"
            onClick={() =>
              setCompose(
                section === "collections" && selected && catalog?.collections.some((g) => g.id === selected)
                  ? { collections: [selected] }
                  : {},
              )
            }
            disabled={!catalog}
          >
            <Icon name="plus" size={17} />
            New test
          </button>
        </div>
      </header>
      <main class="shell">
        {error && (
          <Notice kind="error">
            {error}{" "}
            <button class="link" onClick={refresh}>
              Try again
            </button>
          </Notice>
        )}
        {shared ? (
          section === "planning" && selected ? (
            <Planning key={selected} id={selected} select={select} open={setCompose} refresh={refresh} />
          ) : section === "collections" ? (
            <Collections {...shared} selected={selected} />
          ) : section === "saved" ? (
            <Saved {...shared} />
          ) : section === "environments" ? (
            <Environments {...shared} />
          ) : section === "models" ? (
            <Settings {...shared} />
          ) : (
            <Runs {...shared} selected={selected} select={select} />
          )
        ) : (
          !error && <p>Loading workspace…</p>
        )}
      </main>
      {compose && catalog && (
        <Composer
          opts={compose}
          preparing={(id) => {
            setCompose(undefined)
            location.hash = "planning/" + id
            void refresh()
          }}
          data={catalog}
          refresh={refresh}
          close={() => setCompose(undefined)}
          started={(id) => {
            setCompose(undefined)
            select(id)
            void refresh()
          }}
        />
      )}
    </>
  )
}
render(<App />, document.getElementById("app")!)
