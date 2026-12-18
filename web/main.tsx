import { render } from "preact"
import { useCallback, useEffect, useState } from "preact/hooks"
import type { Catalog, Models, Role } from "../src/model.ts"
import { Composer } from "./composer.tsx"
import { Runs } from "./run-view.tsx"
import {
  api,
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
  const [del, setDel] = useState("")
  const [err, setErr] = useState("")
  return (
    <section class="page">
      <h1>Saved tests</h1>
      <p class="lede">Rerun the same checks and widths without asking a model to plan again.</p>
      <div class="cardgrid">
        {data.cases.map((c) => (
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
            <h2>{c.request.goal}</h2>
            <p>
              {targetLabel(c.request.target)} · {c.request.widths?.join(" / ")} px
            </p>
            <div class="row wrap chips">
              {c.request.checks?.map((id) => (
                <code key={id}>{id}</code>
              ))}
            </div>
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
function Environments({ data, open, refresh }: Shared) {
  const [show, setShow] = useState("")
  const [err, setErr] = useState("")
  const [busy, setBusy] = useState(false)
  const [binding, setBinding] = useState("fixture")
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
                ["Fixtures", env.fixtures.join(", ") || "None"],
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
        <Modal title={show === "+" ? "Add environment" : "Add data to " + show} onClose={close}>
          <form
            class="modal-body"
            onSubmit={async (e) => {
              e.preventDefault()
              setErr("")
              setBusy(true)
              const form = Object.fromEntries(new FormData(e.currentTarget)) as Record<string, string>
              try {
                if (show === "+") {
                  await api("environments", {
                    name: form.name,
                    url: form.url,
                    description: form.description,
                    timezone: form.timezone || undefined,
                    locale: form.locale || undefined,
                    ready: form.ready || undefined,
                    allowModels: !!form.allowModels,
                    screenshots: !!form.screenshots,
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
            {show === "+" ? (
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
                <label class="checkbox">
                  <input type="checkbox" name="screenshots" />
                  Allow local screenshots for guest runs
                </label>
                <label class="checkbox">
                  <input type="checkbox" name="allowModels" />
                  Allow optional Pi roles when requested
                </label>
                <Notice>
                  New environments start with page inspection. Add trusted journeys in your local
                  configuration to interact with forms.
                </Notice>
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
                      {t === "fixture" ? "Fixture" : t === "account" ? "Account" : "Journey"}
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
                      Fixture values
                      <textarea
                        class="code"
                        name="fixture"
                        rows={6}
                        required
                        placeholder={'{\n  "title": "Field notes"\n}'}
                      />
                    </label>
                    <Notice>
                      Use a JSON object with lowercase keys and string values. Store credentials separately as
                      account state.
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
                {show === "+" ? "Add environment" : "Add " + binding}
              </button>
            </div>
          </form>
        </Modal>
      )}
    </section>
  )
}
const roleText: Record<Role, [string, string]> = {
  planner: ["Planning", "Match a request to available checks and identify gaps."],
  executor: ["Execution", "Choose one extra read-only probe after the planned checks."],
  reviewer: ["Review", "Suggest a follow-up based on the observed outcomes."],
  reporter: ["Reporting", "Summarize measured results, including missed checks."],
}
function Settings({ data, refresh }: Shared) {
  const [status, setStatus] = useState("")
  const [err, setErr] = useState("")
  return (
    <section class="page settings">
      <div class="row spread">
        <h1>Pi models</h1>
        <span class="local">
          <span class={"dot " + (data.pi ? "pass" : "inconclusive")} />
          {data.pi ? "Pi installed" : "Pi unavailable"}
        </span>
      </div>
      <p class="lede">Each role is optional. Leave the model blank to keep it off.</p>
      <form
        class="card"
        onSubmit={async (e) => {
          e.preventDefault()
          const obj = Object.fromEntries(new FormData(e.currentTarget)) as Record<string, string>
          const models: Models = {}
          setStatus("")
          setErr("")
          for (const r of Object.keys(roleText) as Role[])
            if (obj[r]?.trim()) models[r] = { model: obj[r]!.trim(), thinking: obj[r + "-level"] as "low" }
          try {
            await api("models", models)
            await refresh()
            setStatus("Saved on this computer.")
          } catch (e) {
            setErr(message(e))
          }
        }}
      >
        {(Object.keys(roleText) as Role[]).map((r) => (
          <div class="role" key={r}>
            <div>
              <h2>{roleText[r][0]}</h2>
              <span>{roleText[r][1]}</span>
            </div>
            <label>
              Pi model
              <input name={r} placeholder="provider/model" defaultValue={data.models[r]?.model || ""} />
            </label>
            <label>
              Thinking
              <select name={r + "-level"} defaultValue={data.models[r]?.thinking || "low"}>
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
          Models run only when enabled for the environment and requested for a run. Pi uses its configured
          provider. The runner decides the verdict and never sends account state, fixture values or
          screenshots to Pi.
        </Notice>
        {err && <Notice kind="error">{err}</Notice>}
        <div class="footer">
          <span role="status">{status}</span>
          <button class="btn primary">Save models</button>
        </div>
      </form>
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
              ["saved", "Saved tests"],
              ["environments", "Environments"],
              ["models", "Models"],
            ].map(([key, title]) => (
              <a key={key} href={"#" + key} aria-current={section === key ? "page" : undefined}>
                {title}
              </a>
            ))}
          </nav>
          <div class="grow" />
          {catalog?.active ? (
            <button class="link small" onClick={() => select(catalog.active)}>
              <Mark value="running" />
              Running
            </button>
          ) : (
            <span class="local">
              <span class="dot pass" />
              Local
            </span>
          )}
          <button class="btn primary" onClick={() => setCompose({})} disabled={!catalog}>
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
          section === "saved" ? (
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
