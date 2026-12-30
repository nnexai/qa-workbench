import { matchesCase } from "../src/history-view.ts"
import { render } from "preact"
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "preact/hooks"
import type { Catalog, Models, Role } from "../src/model.ts"
import { RecentUsage } from "./agent-work.tsx"
import { ReviewStats } from "./evaluation.tsx"
import { Environments } from "./environment.tsx"
import { Planning } from "./planning.tsx"
import { Composer } from "./composer.tsx"
import { Collections, Organize, CollectionFilter, applies, UnavailableTests } from "./collections.tsx"
import { Projects } from "./projects.tsx"
import { Deployment } from "./deployment.tsx"
import { DeploymentHistory } from "./deployment-history.tsx"
import { Reuse } from "./reuse.tsx"
import { Suite, suitePreset } from "./suite.tsx"
import { Stability } from "./stability.tsx"
import { ApiTest } from "./api-test.tsx"
import { Readiness } from "./readiness.tsx"
import { PageApiTest } from "./page-api.tsx"
import { ApiStrength } from "./api-strength.tsx"
import { Android, AndroidApps } from "./android.tsx"
import { FirstCheck, firstCheckRoute, type FirstAddress } from "./first-check.tsx"
import { PhoneEditor } from "./phone-editor.tsx"
import { PhoneComparison } from "./phone-diff.tsx"
import { JourneyBuilder } from "./journey.tsx"
import { Report } from "./verify-report.tsx"
import { Requirement, Runs } from "./run-view.tsx"
import { Header, TestsNav } from "./navigation.tsx"
import { place, tabs, workspace } from "./routes.ts"
import {
  api,
  Badge,
  displayDate,
  Icon,
  message,
  Modal,
  Notice,
  targetLabel,
  reuseRequirement,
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
  const matches = matchesCase(query)
  const list = data.cases.filter(
    (c) =>
      applies(data.collections, collection, { test: c.name }) &&
      (!scope || c.request.target === scope) &&
      matches(c),
  )
  return (
    <section class="page">
      <div class="row wrap spread">
        <h1>Saved tests</h1>
        <button class="btn" onClick={() => open({})}>
          <Icon name="plus" size={16} />
          Test a requirement
        </button>
      </div>
      <p class="lede">
        Rerun the same checks and widths without asking a model to plan again. Android journeys stay{" "}
        <a class="link" href="#runs/android">with their app</a>.
      </p>
      <UnavailableTests names={data.unavailableCases} />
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
              {targetLabel(c.request.target)} ·{" "}
              {c.request.widths?.length ? c.request.widths.join(" / ") + " px" : "No browser"}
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
              <button
                class="link reuse-link"
                onClick={() => open(reuseRequirement(c.request, { test: c.name }))}
              >
                <Icon name="copy" size={14} /> Reuse requirement
              </button>
              <div class="row wrap">
                <button class="btn" onClick={() => open({ input: c.request })}>
                  Edit copy
                </button>
                <button class="btn primary" onClick={() => open({ saved: c.name })}>
                  <Icon name="play" size={14} />
                  Preview
                </button>
              </div>
            </div>
          </article>
        ))}
      </div>
      {!data.cases.length && !data.unavailableCases.length && (
        <div class="empty">
          <Icon name="save" size={30} />
          <h2>No saved tests yet</h2>
          <p>Save a plan you can run again. <a class="link" href={firstCheckRoute}>Test a URL</a> to start with a page or API.</p>
          <button class="link" onClick={() => open({ input: data.exampleRequest })}>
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
const roleText: Record<Role, [string, string]> = {
  planner: ["Planning", "Turn the requirement into a plan and test data."],
  executor: ["Execution", "Drive the browser, run scripts and collect evidence."],
  reviewer: ["Review", "Check the evidence and request a live follow-up."],
  reporter: ["Reporting", "Summarize measured results, including missed checks."],
}
function Settings({ data, refresh, open }: Shared) {
  const [status, setStatus] = useState("")
  const [values, setValues] = useState<Models>(data.models)
  const [runner, setRunner] = useState(data.runnerModel ?? "")
  const effective = runner.trim() || data.piModel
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
            await api("models", { models, runnerModel: runner.trim() || null })
            await refresh()
            setStatus("Saved on this computer.")
          } catch (e) {
            setErr(message(e))
          }
        }}
      >
        <div class="field-action defaults">
          <label>
            Runner default
            <input
              name="runnerModel"
              value={runner}
              aria-describedby="runner-help"
              placeholder={data.piModel || "provider/model"}
              onInput={(e) => {
                setRunner(e.currentTarget.value)
                setStatus("Save to use these settings.")
              }}
            />
          </label>
          <small id="runner-help">Applies to this workspace. Leave blank to use Pi’s default.</small>
          <button
            type="button"
            class="btn"
            disabled={!effective}
            onClick={() => {
              if (!effective) return
              setValues(
                Object.fromEntries(
                  Object.keys(roleText).map((role) => [role, { model: effective, thinking: "medium" }]),
                ),
              )
              setStatus("Save to use these settings.")
            }}
          >
            Use for all roles
          </button>
        </div>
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
      <ReviewStats runs={data.runs} open={open} />
    </section>
  )
}
function App() {
  const [catalog, setCatalog] = useState<Catalog>()
  const [error, setError] = useState("")
  const [compose, setCompose] = useState<OpenTest>()
  const [hash, setHash] = useState(location.hash)
  // Never copy an address into browser history, including on an invalid paste.
  const address = useRef<FirstAddress>()
  function reviewAddress(input: FirstAddress) {
    address.current = input
    location.hash = firstCheckRoute
  }
  const [tab, selected, report, detail] = hash.slice(1).split("/")
  const at = place(hash)
  const section = at === "apps" && tab !== "runs" ? "apps" : tab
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
      if (location.hash !== firstCheckRoute) address.current = undefined
      setHash(location.hash)
      window.scrollTo(0, 0)
      setCompose(undefined)
    }
    addEventListener("hashchange", update)
    if (location.hash !== hash) update()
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
  useLayoutEffect(() => {
    document.title = (at in tabs ? tabs[at as keyof typeof tabs] : workspace[at as keyof typeof workspace][0]) + " · QA Workbench"
  }, [at])
  const gitOnly = catalog?.localProjects && !catalog.environments.some((e) => !e.builtin && !e.localOnly)
  const shared = catalog && { data: catalog, refresh, open: setCompose }
  return (
    <>
      <Header at={at} data={catalog} />
      <main class="shell">
        {error && (
          <Notice kind="error">
            {error}{" "}
            <button class="link" onClick={refresh}>
              Try again
            </button>
          </Notice>
        )}
        {at === "tests" && <TestsNav collections={section === "collections"} />}
        {section === "apps" && gitOnly && (
          <p class="home-note">
            Your Git projects are in the Workspace menu.{" "}
            <a class="link" href="#projects">Open Local projects</a>
          </p>
        )}
        {shared ? (
          section === "apps" ? (
            <Deployment {...shared} reviewAddress={reviewAddress} />
          ) : section === "planning" && selected ? (
            <Planning key={selected} id={selected} select={select} open={setCompose} refresh={refresh} />
          ) : section === "collections" ? (
            <Collections {...shared} selected={selected} />
          ) : section === "projects" ? (
            <Projects id={selected} report={report} />
          ) : section === "runs" && selected === "deployment" ? (
            <Deployment key={report + "/" + detail} {...shared} reviewAddress={reviewAddress} name={report} tests={detail} />
          ) : section === "runs" && selected === "history" ? (
            <DeploymentHistory
              kind={report}
              id={detail}
              select={(path) => {
                const next = "#runs/history/" + path
                window.history.replaceState(null, "", next)
                setHash(next)
              }}
            />
          ) : section === "runs" && selected === "suite" ? (
            <Suite key={report + "/" + detail} data={catalog} preset={suitePreset(report, detail)} />
          ) : section === "runs" && selected === "reuse" && report ? (
            <Reuse key={report + "/" + detail} data={catalog} name={report} tests={detail} refresh={refresh} />
          ) : section === "runs" && selected === "stability" ? (
            <Stability
              hash={hash}
              select={(next) => {
                window.history.replaceState(null, "", next)
                setHash(next)
              }}
            />
          ) : section === "runs" && selected === "test-url" ? (
            <FirstCheck refresh={refresh} initial={address.current} />
          ) : section === "runs" && selected === "api" && report ? (
            <ApiTest key={report} {...shared} name={report} />
          ) : section === "runs" && selected === "strength" && report ? (
            <ApiStrength key={report} {...shared} name={report} />
          ) : section === "runs" && selected === "journey" && report ? (
            <JourneyBuilder key={report + "/" + detail} {...shared} name={report} test={detail} />
          ) : section === "runs" && selected === "ready" && report ? (
            <Readiness key={report} {...shared} name={report} />
          ) : section === "runs" && selected === "page-api" && report ? (
            <PageApiTest key={report} {...shared} name={report} />
          ) : section === "runs" && selected === "android" ? (
            report ? <Android key={report} name={report} /> : <AndroidApps />
          ) : section === "runs" && selected === "android-journey" ? (
            <PhoneEditor key={report} name={report} />
          ) : section === "runs" && selected === "phone-diff" && report ? (
            <PhoneComparison key={report + "/" + detail} id={report} target={detail} />
          ) : section === "runs" && selected === "report" && report ? (
            <Report key={report} id={report} target={detail} />
          ) : section === "saved" ? (
            <Saved {...shared} />
          ) : section === "environments" ? (
            <Environments
              {...shared}
              site={selected}
              select={(site) => {
                const next = site ? "#environments/" + site : "#environments"
                window.history.replaceState(null, "", next)
                setHash(next)
              }}
            />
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
