import { render } from "preact"
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "preact/hooks"
import type { Catalog, Models, Role } from "../src/model.ts"
import { RecentUsage } from "./agent-work.tsx"
import { ReviewStats } from "./evaluation.tsx"
import { Environments } from "./environment.tsx"
import { Planning } from "./planning.tsx"
import { Composer } from "./composer.tsx"
import { Collections } from "./collections.tsx"
import { Saved } from "./saved.tsx"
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
import { Runs } from "./run-view.tsx"
import { Header, TestsNav } from "./navigation.tsx"
import { place, tabs, workspace } from "./routes.ts"
import { api, message, Notice, readCopy, type Copy, type Open, type OpenTest, type Refresh } from "./ui.tsx"

type Shared = { data: Catalog; open: Open; refresh: Refresh }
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
  const scoped = selected === "site" || selected === "app"
  const section = at === "apps" && tab !== "runs" ? "apps" : tab
  const latest = useRef(0)
  const held = useRef<Copy>()
  const refresh = useCallback(async () => {
    const request = ++latest.current
    try {
      const copy = await readCopy("catalog", held.current)
      if (request !== latest.current) return
      // Pages reload their own reports and apps whenever they get a new catalog
      // object. Parse an unchanged copy again so that every poll reaches them.
      setCatalog(JSON.parse(copy.text))
      held.current = copy
      setError("")
    } catch (e) {
      if (request !== latest.current) return
      held.current = undefined
      setError(message(e))
    }
  }, [])
  useEffect(() => {
    const update = () => {
      if (location.hash !== firstCheckRoute) address.current = undefined
      setHash(location.hash)
      window.scrollTo(0, 0)
      setCompose(undefined)
      // A check may have finished since the last poll. Never show it as not run.
      void refresh()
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
        {catalog?.restarted && (
          <Notice kind="warn">
            Workbench restarted. Copy any unsaved edits before reloading.{" "}
            <button class="link" onClick={() => location.reload()}>Reload Workbench</button>
          </Notice>
        )}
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
            <Projects id={selected} report={report} refresh={refresh} />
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
            <Suite key={hash} data={catalog} preset={suitePreset(...hash.split("/").slice(2))} />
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
            <Report key={report} id={report} target={detail} refresh={refresh} />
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
            <Runs
              {...shared}
              selected={scoped ? undefined : selected}
              select={select}
              subject={scoped && report ? selected + ":" + report : undefined}
              show={(next) => {
                window.history.replaceState(null, "", next)
                setHash(next)
              }}
            />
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
