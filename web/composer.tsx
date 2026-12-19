import { useEffect, useRef, useState } from "preact/hooks"
import type { Catalog, Plan, Request } from "../src/model.ts"
import { PlanInfo } from "./run-view.tsx"
import { api, Icon, message, Modal, Notice, type OpenTest, type Refresh } from "./ui.tsx"

export type Preview = { token: string; plan: Plan }
const prefill = (s: string) =>
  s
    .trim()
    .replace(/^test\s+/i, "")
    .split(/\s+/)[0] || ""
function describe(req: Request) {
  return `test ${req.target} for ${req.goal}`
}
const toName = (s: string) =>
  s
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^[^a-z]+/, "")
    .slice(0, 42)
    .replace(/-$/, "")
export function Composer({
  opts,
  data,
  close,
  started,
  refresh,
}: {
  opts: OpenTest
  data: Catalog
  close: () => void
  started: (id: string) => void
  refresh: Refresh
}) {
  const prior = data.cases.find((c) => c.name === opts.saved)?.request
  const req = typeof opts.input === "object" ? (opts.input as Request) : prior
  const [text, setText] = useState(req ? describe(req) : typeof opts.input === "string" ? opts.input : "")
  const [json, setJson] = useState(req ? JSON.stringify(req, null, 2) : "")
  const [advanced, setAdvanced] = useState(!!req && !opts.inputKeys?.length)
  const [fresh, setFresh] = useState(opts.inputKeys)
  const [widths, setWidths] = useState(req?.widths?.join(", ") || "")
  const [fixture, setFixture] = useState(req?.fixture || "")
  const [account, setAccount] = useState(req?.account || "")
  const configured = !!(
    data.pi &&
    (data.models.planner || data.models.executor || (!Object.keys(data.models).length && data.defaultModel))
  )
  const usesAgents = (target: string) =>
    configured &&
    !!data.environments.find(
      (e) => e.name === target && (!e.builtin || target === "workshop") && e.allowModels,
    )
  const [pi, setPi] = useState(req?.usePi ?? usesAgents(prefill(text)))
  const [scripts, setScripts] = useState(req?.scripts !== false)
  const [stepLimit, setStepLimit] = useState(req?.maxSteps?.toString() || "")
  const [planning, setPlanning] = useState(false)
  const [dataFile, setDataFile] = useState<File>()
  const [paths, setPaths] = useState(req?.readPaths?.join("\n") || "")
  const pending = useRef<AbortController>()
  const [ids, setIds] = useState<string[]>(req?.checks || [])
  const [preview, setPreview] = useState<Preview>()
  const [busy, setBusy] = useState(false)
  const [submission, setSubmission] = useState(false)
  const [allow, setAllow] = useState(false)
  const [reuse, setReuse] = useState(true)
  const [err, setErr] = useState("")
  const [saveName, setSaveName] = useState("")
  const [saved, setSaved] = useState("")
  const [saving, setSaving] = useState(opts.name === "")
  const current = prefill(text)
  const env = data.environments.find((e) => e.name === current)
  const textBox = useRef<HTMLTextAreaElement>(null)
  const head = useRef<HTMLDivElement>(null)
  function clean() {
    setSubmission(false)
    setErr("")
    setAllow(false)
    setSaved("")
    setSaving(false)
  }
  function setTarget(t: string) {
    setSubmission(false)
    if (prefill(t) !== current) {
      setIds([])
      setAccount("")
      setFixture("")
      setPi(usesAgents(prefill(t)))
      setScripts(true)
      setPaths("")
      setDataFile(undefined)
      setFresh(undefined)
      setWidths("")
    }
    setText(t)
  }
  function input() {
    if (advanced) return JSON.parse(json)
    if (!text.trim()) throw new Error("Enter an environment or a URL.")
    const goal =
      text
        .trim()
        .replace(/^test\s+/i, "")
        .replace(/^\S+\s*(?:for(?:\s+|$))?/i, "")
        .trim() || "Page health, layout and accessibility"
    return {
      target: current,
      goal,
      account: account || undefined,
      fixture: fixture || undefined,
      usePi: pi && !ids.length,
      scripts: pi && !ids.length ? scripts : undefined,
      readPaths: !env && paths.trim() ? paths.trim().split(/\s+/) : undefined,
      maxSteps: pi && stepLimit ? Number(stepLimit) : undefined,
      checks: ids.length ? ids : undefined,
      widths: widths.trim()
        ? widths
            .trim()
            .split(/[,\s]+/)
            .map(Number)
        : undefined,
    }
  }
  function mode(jsonMode: boolean) {
    if (advanced === jsonMode) return
    try {
      if (jsonMode && (dataFile || fresh?.length))
        throw new Error("Continue in Describe to use a one-run file. Remove it before switching to JSON.")
      if (jsonMode)
        setJson(
          JSON.stringify(
            text.trim()
              ? input()
              : {
                  target: "sample",
                  goal: "Check draft validation",
                  checks: ["validation"],
                  widths: [320, 1024],
                },
            null,
            2,
          ),
        )
      else {
        const value = JSON.parse(json)
        if (value.agentPlan || value.recording)
          throw new Error("Recorded actions and saved plans can be edited in JSON mode.")
        if (value.assertions?.length)
          throw new Error("Page assertions are available in JSON mode. Remove them before switching.")
        if (!value.target || !value.goal) throw new Error("Enter a target and goal first.")
        setText(describe(value))
        setIds(value.checks || [])
        setWidths(value.widths?.join(", ") || "")
        setAccount(value.account || "")
        setFixture(value.fixture || "")
        setPi(value.usePi ?? usesAgents(value.target))
        setScripts(value.scripts !== false)
        setStepLimit(value.maxSteps?.toString() || "")
        setPaths(value.readPaths?.join("\n") || "")
      }
      setAdvanced(jsonMode)
      clean()
    } catch (e) {
      setErr(message(e))
    }
  }
  useEffect(() => () => pending.current?.abort(), [])
  async function load(source?: unknown, run = false) {
    const controller = new AbortController()
    pending.current = controller
    setPlanning(pi || run)
    setBusy(true)
    setErr("")
    setAllow(false)
    try {
      if (autonomous && fresh?.length && !dataFile)
        throw new Error("Choose fresh one-run data or continue without the earlier file.")
      if (dataFile && dataFile.size > 45000) throw new Error("Choose a JSON data file under 45 KB.")
      const values = autonomous && dataFile ? JSON.parse(await dataFile.text()) : undefined
      if (autonomous && fresh?.some((key) => !values || !Object.hasOwn(values, key)))
        throw new Error("The new data file needs these fields: " + fresh.join(", ") + ".")
      const result = await api<Preview>(
        "plan",
        source ?? { input: input(), values, survey: run, allowCommit: !!(submissionEnv && submission) },
        controller.signal,
      )
      if (controller.signal.aborted) return
      if (run && result.plan.agent && result.plan.effect === "interact" && !result.plan.coverageGaps.length) {
        const task = await api("start", { token: result.token })
        started(task.id)
        return
      }
      setSubmission(false)
      setPreview(result)
      setSaveName(toName(result.plan.goal))
    } catch (e) {
      setErr(message(e))
    } finally {
      setBusy(false)
      setPlanning(false)
    }
  }
  useEffect(() => {
    if (opts.previous) void load({ previous: opts.previous })
    else if (opts.saved) void load({ saved: opts.saved })
  }, [])
  useEffect(() => {
    head.current?.closest("dialog")?.scrollTo(0, 0)
  }, [preview])
  function edit() {
    if (!preview) return
    const { plan: p } = preview
    setText(describe(p.request))
    setJson(JSON.stringify(p.request, null, 2))
    setWidths(p.request.widths?.join(", ") || "")
    setIds(p.request.checks || [])
    setAccount(p.request.account || "")
    setFixture(p.request.fixture || "")
    setAdvanced(!!(p.request.assertions?.length || p.request.recording || p.request.agentPlan))
    setScripts(p.request.scripts !== false)
    setPaths(p.request.readPaths?.join("\n") || "")
    setStepLimit(p.request.maxSteps?.toString() || "")
    setPi(!!p.request.usePi)
    clean()
    setPreview(undefined)
  }
  async function action(kind: "start" | "save") {
    setBusy(true)
    setErr("")
    try {
      const result = await api(kind, {
        token: preview!.token,
        allowCommit: kind === "start" && allow,
        fresh: preview!.plan.retestFrom && !reuse ? true : undefined,
        ...(kind === "save" ? { name: saveName } : {}),
      })
      if (kind === "save") {
        setSaved(result.name)
        setSaving(false)
        await refresh()
      } else started(result.id)
    } catch (e) {
      setErr(message(e))
    } finally {
      setBusy(false)
    }
  }
  const p = preview?.plan
  const piAvailable = configured && (env?.allowModels || /^https?:\/\//i.test(current))
  const autonomous = piAvailable && pi && !ids.length && !advanced
  // This choice lives outside both request formats. Loading a saved case
  // or replaying a plan still requires a separate confirmation at start.
  function submissionEnvironment() {
    try {
      const value = advanced ? JSON.parse(json) : undefined
      if (
        advanced
          ? !value ||
            value.usePi === false ||
            value.recording ||
            value.assertions?.length ||
            (value.checks && !value.checks.includes("agent"))
          : !autonomous
      )
        return
      const candidate = advanced ? data.environments.find((e) => e.name === value.target) : env
      if (
        configured &&
        candidate?.allowModels &&
        (candidate.commitOrigins?.length || candidate.agentCommitPaths?.length)
      )
        return candidate
    } catch {
      // Show malformed JSON errors only when the author requests a preview.
    }
  }
  const submissionEnv = submissionEnvironment()
  const dataFields = env?.fixtureFields[fixture || env.defaultFixture || ""]
  async function readRequirement(file?: File) {
    if (!file) return
    if (file.size > 48000) {
      setErr("Use a text requirement of up to 12,000 characters.")
      return
    }
    const requirement = (await file.text()).trim()
    if (!requirement || requirement.length > 12000) {
      setErr("Use a text requirement of 1–12,000 characters.")
      return
    }
    setErr("")
    setIds([])
    setTarget("test " + current + " for " + requirement)
  }
  return (
    <Modal title={p ? "Review test plan" : "New test"} onClose={close}>
      <div class="modal-body" ref={head}>
        {p ? (
          <>
            <h3 class="plan-goal">{p.goal}</h3>
            <PlanInfo p={p} />
            {p.retestFrom && (
              <div class="agent-choice">
                <label class="checkbox">
                  <input
                    type="checkbox"
                    checked={reuse}
                    onChange={(e) => setReuse(e.currentTarget.checked)}
                  />
                  Use the previous browser steps first
                </label>
                <p>
                  {reuse
                    ? "Measure the current page and send fresh results to the reviewer. The executor can take over if controls change or the reviewer needs another check."
                    : "Let the executor choose fresh actions for this plan."}
                </p>
              </div>
            )}
            {p.effect === "commit" && (
              <label class="checkbox caution">
                <input type="checkbox" checked={allow} onChange={(e) => setAllow(e.currentTarget.checked)} />I
                authorize one submission for this run.
              </label>
            )}
            {saving && (
              <div class="row wrap savebox">
                <label>
                  Test name
                  <input
                    value={saveName}
                    placeholder="draft-validation"
                    onInput={(e) => setSaveName(e.currentTarget.value)}
                  />
                </label>
                <button class="btn" disabled={busy || !saveName} onClick={() => action("save")}>
                  Save test
                </button>
              </div>
            )}
            {saved && (
              <Notice>
                Saved as <strong>{saved}</strong>.{" "}
                {p.agent
                  ? "Future runs use this plan with the configured models."
                  : "Future runs use these checks without a model."}
              </Notice>
            )}
          </>
        ) : (
          <div class="composer-inputs" inert={busy}>
            <div class="row spread wrap">
              <div class="segmented">
                <button class={!advanced ? "selected" : ""} onClick={() => mode(false)}>
                  Describe
                </button>
                <button class={advanced ? "selected" : ""} onClick={() => mode(true)}>
                  JSON
                </button>
              </div>
              <button
                class="link"
                onClick={() => {
                  setAdvanced(false)
                  setFresh(undefined)
                  setDataFile(undefined)
                  setAccount("")
                  setFixture("")
                  setTarget(
                    configured
                      ? "test workshop\nThe booking summary for two people must show Fabric, 11:00 and €24 total. Check that leaving the second name blank blocks review. Use the time picker and stop before payment."
                      : data.exampleRequest,
                  )
                  setPi(configured)
                  setIds([])
                  setWidths("")
                  textBox.current?.focus()
                }}
              >
                {configured ? "Try a requirement" : "Use offline example"}
              </button>
            </div>
            {advanced ? (
              <label>
                Structured request
                <textarea
                  class="code"
                  rows={10}
                  value={json}
                  onInput={(e) => {
                    setSubmission(false)
                    setJson(e.currentTarget.value)
                  }}
                  spellcheck={false}
                />
              </label>
            ) : (
              <>
                <label>
                  What should we test?
                  <textarea
                    rows={3}
                    ref={textBox}
                    value={text}
                    placeholder="test sample for keyboard navigation and mobile layout"
                    onInput={(e) => setTarget(e.currentTarget.value)}
                    onKeyDown={(e) => {
                      if (e.key === "Enter" && (e.metaKey || e.ctrlKey) && !busy) void load()
                    }}
                  />
                </label>
                <div class="helper">Paste a URL or choose an environment, then describe the requirement.</div>
                <div class="row wrap targets">
                  {data.environments.map((t) => (
                    <button
                      key={t.name}
                      class={"tiny " + (env?.name === t.name ? "selected" : "")}
                      onClick={() => {
                        const goal =
                          env || /^https?:/.test(current)
                            ? text.replace(/^(?:test\s+)?\S+\s*(?:for(?:\s+|$))?/i, "")
                            : text
                        setTarget("test " + t.name + " for " + goal)
                        textBox.current?.focus()
                      }}
                    >
                      <Icon name={t.builtin ? "screen" : "globe"} size={14} />
                      {t.name}
                    </button>
                  ))}
                </div>
                {(env || /^https?:/.test(current)) && (
                  <label class="file-picker">
                    <Icon name="file" size={15} />
                    Load a requirement from text or Markdown
                    <input
                      type="file"
                      accept=".txt,.md,text/plain,text/markdown"
                      onChange={(e) => void readRequirement(e.currentTarget.files?.[0])}
                    />
                  </label>
                )}
                {piAvailable && !ids.length && (
                  <div class={"agent-choice" + (pi ? " enabled" : "")}>
                    <label class="checkbox">
                      <input
                        type="checkbox"
                        checked={pi}
                        onChange={(e) => {
                          setSubmission(false)
                          setPi(e.currentTarget.checked)
                        }}
                      />
                      <b>Run autonomously with AI</b>
                    </label>
                    {pi && (
                      <>
                        <p>
                          {submissionEnv && submission
                            ? "Inspect and plan visits the entry page. You will review the plan before execution."
                            : "Choose Plan and run to inspect the entry page and test the requirement."}{" "}
                          Preview plan skips the visit. Your model provider receives the goal, visible page
                          text and evidence. Keep secrets out of the request.
                        </p>
                        <div class="row wrap spread">
                          {data.runtimes?.length && env?.allowScripts !== false ? (
                            <label class="checkbox">
                              <input
                                type="checkbox"
                                checked={scripts}
                                onChange={(e) => setScripts(e.currentTarget.checked)}
                              />
                              Allow isolated scripts
                            </label>
                          ) : (
                            <span>Browser tools only · Scripts unavailable</span>
                          )}
                          <label class="row inline-field">
                            Step limit
                            <input
                              type="number"
                              placeholder="200"
                              min="1"
                              max="200"
                              value={stepLimit}
                              onInput={(e) => setStepLimit(e.currentTarget.value)}
                            />
                          </label>
                        </div>
                      </>
                    )}
                  </div>
                )}
                {env && !env.builtin && !env.allowModels && configured && (
                  <p class="helper">To run agent tests, enable models under Environments → Permissions.</p>
                )}
                {env && !env.builtin && env.journeys.length > 0 && (
                  <div class="recipes">
                    <small>Configured journeys</small>
                    {env.checks
                      .filter((c) => env.journeys.includes(c.id))
                      .map((c) => (
                        <button
                          class="recipe"
                          key={c.id}
                          onClick={() => {
                            setText(`test ${env.name} for ${c.title}`)
                            setIds([c.id])
                            setPi(false)
                            setWidths("")
                          }}
                        >
                          <span>{c.title}</span>
                          <small>
                            {c.effect === "commit" ? "Submits once" : "Select"}{" "}
                            <Icon name="right" size={14} />
                          </small>
                        </button>
                      ))}
                  </div>
                )}
                {ids.length > 0 && (
                  <div class="row wrap">
                    <span class="minor">Explicit checks · {ids.join(", ")}</span>
                    <button class="link" onClick={() => setIds([])}>
                      Use description
                    </button>
                  </div>
                )}
                <details class="advanced" open={!!(account || fixture || widths || fresh?.length)}>
                  <summary>Test data, account and viewport</summary>
                  <p class="helper">
                    Test data is optional. A saved set of values (a fixture) can supply a draft title or a
                    fictional name. An account supplies a signed-in session.
                  </p>
                  <div class="grid3">
                    <label>
                      Test data
                      <select
                        disabled={!env?.fixtures.length}
                        value={fixture}
                        onChange={(e) => setFixture(e.currentTarget.value)}
                      >
                        <option value="">
                          {env?.defaultFixture
                            ? env.defaultFixture + " (default)"
                            : env?.fixtures.length
                              ? "From test"
                              : "None"}
                        </option>
                        {env?.fixtures.map((a) => (
                          <option key={a} value={a}>
                            {a}
                          </option>
                        ))}
                      </select>
                    </label>
                    <label>
                      Account
                      <select
                        disabled={!env?.accounts.length}
                        value={account}
                        onChange={(e) => setAccount(e.currentTarget.value)}
                      >
                        <option value="">Guest</option>
                        {env?.accounts.map((a) => (
                          <option key={a}>{a}</option>
                        ))}
                      </select>
                    </label>
                    <label>
                      Widths in px
                      <input
                        value={widths}
                        placeholder="From plan"
                        onInput={(e) => setWidths(e.currentTarget.value)}
                      />
                    </label>
                  </div>
                  {dataFields?.length ? (
                    <p class="helper">Test data fields · {dataFields.join(", ")}</p>
                  ) : null}
                  {autonomous && (
                    <div class="extra-input">
                      {fresh?.length && (
                        <Notice>
                          Choose a fresh JSON file with fields {fresh.join(", ")}. The previous values were
                          temporary.{" "}
                          <button
                            class="link"
                            onClick={() => {
                              setFresh(undefined)
                              setDataFile(undefined)
                            }}
                          >
                            Continue without the earlier file
                          </button>
                        </Notice>
                      )}
                      <label class="file-picker">
                        <input
                          key={current + (dataFile?.name ?? "")}
                          type="file"
                          accept=".json,application/json"
                          onChange={(e) => setDataFile(e.currentTarget.files?.[0])}
                        />
                        <Icon name="file" size={15} />
                        {dataFile ? dataFile.name : "Choose data for this run"}
                      </label>
                      {dataFile && (
                        <button class="link" onClick={() => setDataFile(undefined)}>
                          Remove
                        </button>
                      )}
                      <p class="helper">
                        Use a flat JSON object of named strings. The runner gives the agent field names.
                        Screenshots and replay are disabled for one-run data.
                      </p>
                    </div>
                  )}
                  {!env && /^https?:/.test(current) && (
                    <label>
                      Read-only POST paths
                      <textarea
                        class="path-list"
                        rows={2}
                        value={paths}
                        placeholder="/search"
                        onInput={(e) => setPaths(e.currentTarget.value)}
                      />
                      <span class="helper">
                        Optional. One path per line. Only allow endpoints known to be read-only.
                      </span>
                    </label>
                  )}
                  {env && (
                    <fieldset>
                      <legend>
                        Checks{" "}
                        <small>
                          {piAvailable && pi
                            ? "Selecting a check replaces the agent plan"
                            : "Leave blank to infer from the request"}
                        </small>
                      </legend>
                      <div class="checks-grid">
                        {env.checks.map((c) => (
                          <label key={c.id} class="checkbox">
                            <input
                              type="checkbox"
                              checked={ids.includes(c.id)}
                              onChange={(e) => {
                                setSubmission(false)
                                setIds(
                                  e.currentTarget.checked ? [...ids, c.id] : ids.filter((k) => k !== c.id),
                                )
                              }}
                            />
                            {c.title}
                          </label>
                        ))}
                      </div>
                    </fieldset>
                  )}
                </details>
              </>
            )}
            {submissionEnv && (
              <div class="agent-choice">
                <label class="checkbox caution">
                  <input
                    type="checkbox"
                    checked={submission}
                    disabled={busy}
                    onChange={(e) => setSubmission(e.currentTarget.checked)}
                  />
                  Plan one sandbox submission
                </label>
                <p>
                  Use disposable test data only. This uses one width and requires confirmation before running.
                  Use sandbox credentials for any payment.
                </p>
              </div>
            )}
          </div>
        )}
        {planning && (
          <div role="status" class="live">
            <Icon name="time" />
            Reading the requirement and preparing checks…
          </div>
        )}
        {err && <Notice kind="error">{err}</Notice>}
        <div class="footer">
          {p ? (
            <>
              <button class="btn ghost" onClick={edit} disabled={busy}>
                <Icon name="back" size={15} />
                Edit
              </button>
              <div class="grow" />
              {!saving && !saved && !p.inputKeys?.length && !p.coverageGaps.length && (
                <button class="btn" onClick={() => setSaving(true)} disabled={busy}>
                  <Icon name="save" size={15} />
                  Save as test
                </button>
              )}
              <button
                class="btn primary"
                disabled={busy || !!data.active || (p.effect === "commit" && !allow)}
                onClick={() => action("start")}
              >
                <Icon name="play" size={15} />
                {data.active ? "Run in progress" : busy ? "Working…" : "Run test"}
              </button>
            </>
          ) : (
            <>
              <button class="btn ghost" onClick={close}>
                Cancel
              </button>
              <div class="grow" />
              <button class={autonomous ? "btn" : "btn primary"} disabled={busy} onClick={() => load()}>
                {busy && !planning ? "Preparing…" : "Preview plan"}
                <Icon name="arrow" size={15} />
              </button>
              {autonomous && (
                <button
                  class="btn primary"
                  disabled={busy || !!data.active}
                  onClick={() => load(undefined, true)}
                >
                  <Icon name="play" size={15} />
                  {planning ? "Planning…" : submissionEnv && submission ? "Inspect and plan" : "Plan and run"}
                </button>
              )}
            </>
          )}
        </div>
      </div>
    </Modal>
  )
}
