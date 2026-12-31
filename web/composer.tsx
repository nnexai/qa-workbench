import { useEffect, useRef, useState } from "preact/hooks"
import type { Catalog, Plan, Request } from "../src/model.ts"
import {
  address,
  editableRequest,
  isAddress,
  responseGoal,
  smokeDescription,
  smokeGoal,
  splitRequest,
} from "../src/request.ts"
import { TestSetup, selectionSummary } from "./test-setup.tsx"
import { available, selectedNames, selection } from "../src/data-selection.ts"
import { belongs } from "./collections.tsx"
import { PlanInfo } from "./run-view.tsx"
import { ProjectForm } from "./work-form.tsx"
import { hasOneRun, OneRunDetails, oneRunValues, type OneRun } from "./one-run.tsx"
import { api, Icon, message, Modal, Notice, targetLabel, type OpenTest, type Refresh } from "./ui.tsx"

export type Preview = { token: string; plan: Plan; update?: string; verifyAs?: string }
const toName = (s: string) =>
  s
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^[^a-z]+/, "")
    .slice(0, 42)
    .replace(/-$/, "")
const twice =
  "The test runs twice at one width. The replay uses the recording without a model. " +
  "Any writes this website allows can happen both times."
export function Composer({
  opts,
  data,
  close,
  started,
  preparing,
  refresh,
}: {
  opts: OpenTest
  data: Catalog
  close: () => void
  started: (id: string) => void
  preparing: (id: string) => void
  refresh: Refresh
}) {
  const source =
    opts.reuse?.source ??
    (opts.previous ? { run: opts.previous } : opts.saved ? { test: opts.saved } : undefined)
  const inherited = source ? data.collections.filter((g) => belongs(g, source)).map((g) => g.id) : []
  const [chosen, setChosen] = useState<string[] | undefined>(
    opts.collections ?? (opts.reuse ? inherited : undefined),
  )
  const collectionIds = chosen ?? inherited
  const prior = data.cases.find((c) => c.name === opts.saved)?.request
  const req = typeof opts.input === "object" ? (opts.input as Request) : prior
  const initial = opts.reuse
    ? { target: "", goal: opts.reuse.goal }
    : (req ?? splitRequest(typeof opts.input === "string" ? opts.input : ""))
  const [site, setSite] = useState(initial.target)
  const [response, setResponse] = useState(!!req?.responseOnly)
  const [text, setText] = useState(initial.goal)
  const [projectMode, setProjectMode] = useState(!!opts.localProject)
  const [screenshots, setScreenshots] = useState(req?.screenshots ?? true)
  const [json, setJson] = useState(req ? JSON.stringify(req, null, 2) : "")
  const [advanced, setAdvanced] = useState(
    !!req && (!opts.describe || !!req.skills?.length || req.path !== undefined) && !opts.inputKeys?.length,
  )
  const [widths, setWidths] = useState(req?.widths?.join(", ") || "")
  const [setupOpen, setSetupOpen] = useState(!!opts.configureSetup)
  const [fixture, setFixture] = useState(req?.fixture || "")
  const [allowSimulation, setAllowSimulation] = useState(req?.allowSimulation)
  const [environmentData, setEnvironmentData] = useState(req?.environmentData)
  const [account, setAccount] = useState(req?.account || "")
  const configured = !!(
    data.pi &&
    (data.models.planner || data.models.executor || (!Object.keys(data.models).length && data.defaultModel))
  )
  const [modelChoice, setPi] = useState<boolean | undefined>(req?.usePi)
  const [scripts, setScripts] = useState(req?.scripts !== false)
  const [stepLimit, setStepLimit] = useState(req?.maxSteps?.toString() || "")
  const [planning, setPlanning] = useState(false)
  const [oneRun, setOneRun] = useState<OneRun>({ requested: opts.inputKeys })
  // One-run inputs can only be supplied in Describe. Retain the selected
  // skills when reopening one of these requests to supply fresh values.
  const [pairedSkills, pair] = useState(opts.inputKeys?.length ? req?.skills : undefined)
  const temporary = hasOneRun(oneRun)
  const [paths, setPaths] = useState(req?.readPaths?.join("\n") || "")
  const pending = useRef<AbortController>()
  const [ids, setIds] = useState<string[]>(req?.checks || [])
  const [preview, setPreview] = useState<Preview | undefined>(opts.preview)
  const [busy, setBusy] = useState(false)
  const [submission, setSubmission] = useState(false)
  const [allow, setAllow] = useState(false)
  const [reuse, setReuse] = useState(true)
  const [err, setErr] = useState("")
  const [saveName, setSaveName] = useState(opts.preview ? toName(opts.preview.plan.goal) : "")
  const [saved, setSaved] = useState("")
  const [saving, setSaving] = useState(opts.name === "")
  const [verify, setVerify] = useState(opts.verifyAs !== undefined)
  const [verifyName, setVerifyName] = useState(opts.verifyAs ?? "")
  const [verifyWidth, setVerifyWidth] = useState<number>()
  // The server holds this choice with the plan. Clearing it here drops it for this start.
  const [keep, setKeep] = useState(true)
  const following = !!preview?.verifyAs && keep
  const current = address(site)
  const env = data.environments.find((e) => e.name === current)
  const chosenSite = !!env || isAddress(current)
  const canReadResponse = chosenSite && !env?.builtin && !env?.localOnly
  const responseOnly = canReadResponse && response
  const noPage = responseOnly || env?.localOnly
  const piAvailable = !!(configured && (env?.allowModels || isAddress(current)))
  const quick =
    !env?.localOnly && !advanced && !ids.length && (!text.trim() || (!responseOnly && smokeDescription(text)))
  const pi = piAvailable && !quick && (modelChoice ?? (!env?.builtin || current === "workshop"))
  const autonomous = pi && !ids.length && !advanced
  const typedWidths = widths.trim() ? widths.trim().split(/[,\s]+/).map(Number) : undefined
  const sizes = typedWidths ?? env?.widths ?? []
  const oneWidth = verifyWidth !== undefined && sizes.includes(verifyWidth) ? verifyWidth : sizes[0]
  const verifiable = autonomous && !!env && !env.builtin && !noPage
  const restricted =
    env &&
    !env.builtin &&
    selectedNames(fixture || undefined).some(
      (name) => !available(env.dataInfo?.[name], name === env.defaultFixture),
    )
  const shotAllowed = !!(isAddress(current) || env?.screenshots) && !account && !temporary && !restricted
  const textBox = useRef<HTMLTextAreaElement>(null)
  const head = useRef<HTMLDivElement>(null)
  function clean() {
    setSubmission(false)
    setErr("")
    setAllow(false)
    setSaved("")
    setSaving(false)
  }
  function changeSite(next: string, goal?: string) {
    setSubmission(false)
    setErr("")
    if (address(next) !== current) {
      if (!next || data.environments.some((e) => e.name === address(next) && (e.builtin || e.localOnly)))
        setResponse(false)
      setIds([])
      setAccount("")
      setFixture("")
      setEnvironmentData(undefined)
      setAllowSimulation(undefined)
      setPi((value) => (value === false ? false : undefined))
      setScripts(true)
      setPaths("")
      setVerify(false)
      setOneRun({})
      pair(undefined)
      setWidths("")
      setStepLimit("")
    }
    setSite(next)
    if (goal !== undefined) setText(goal)
  }
  function command(t: string) {
    const { target, goal } = splitRequest(t)
    if (!isAddress(target) && !data.environments.some((e) => e.name === target)) return false
    changeSite(target, goal)
    return true
  }
  function describe(t: string) {
    setSubmission(false)
    if ((/^test\s+\S+\s+for\b/i.test(t) || (!site && /^\S+\s+\S/.test(t))) && command(t)) return
    setText(t)
  }
  function input() {
    if (advanced) return JSON.parse(json)
    if (!current) throw new Error("Enter an environment or a URL.")
    if (!chosenSite) throw new Error("Choose a saved environment or paste the address of a page.")
    if (quick && account)
      throw new Error("Clear the account to run a guest smoke test, or enter a requirement.")
    if (pairedSkills?.length && (quick || responseOnly))
      throw new Error("Clear the selected skills or describe a browser test.")
    if (env?.localOnly && !text.trim()) throw new Error("Describe what the source should contain.")
    if (responseOnly)
      return {
        target: current,
        responseOnly: true,
        goal: quick ? responseGoal : text.trim(),
        usePi: pi,
        fixture: fixture || undefined,
        environmentData,
      }
    const goal = quick ? smokeGoal : text.trim() || "Selected checks"
    return {
      target: current,
      goal,
      screenshots: shotAllowed && screenshots,
      account: account || undefined,
      fixture: fixture || undefined,
      environmentData,
      allowSimulation: quick ? undefined : allowSimulation,
      skills: pairedSkills,
      usePi: pi && !ids.length,
      scripts: pi && !ids.length ? scripts : undefined,
      readPaths: !env && paths.trim() ? paths.trim().split(/\s+/) : undefined,
      maxSteps: pi && stepLimit ? Number(stepLimit) : undefined,
      checks: quick ? ["smoke"] : ids.length ? ids : undefined,
      widths: verify ? [oneWidth] : typedWidths,
    }
  }
  function mode(jsonMode: boolean) {
    if (advanced === jsonMode) return
    try {
      if (jsonMode && temporary)
        throw new Error("Continue in Describe to use one-run data. Remove it before switching to JSON.")
      if (jsonMode && verify)
        throw new Error("Continue in Describe to save and verify. Turn it off before switching to JSON.")
      if (jsonMode)
        setJson(
          JSON.stringify(
            current
              ? input()
              : text.trim()
                ? { target: "", goal: text.trim() }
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
        if (value.skills?.length)
          throw new Error("Edit explicit skill inputs in JSON mode to keep their values.")
        if (value.agentPlan || value.recording)
          throw new Error("Recorded actions and saved plans can be edited in JSON mode.")
        if (value.probes?.length)
          throw new Error("Edit explicit source checks in JSON mode to keep their comparisons.")
        if (value.path !== undefined)
          throw new Error("This test opens another page of the website. Edit it in JSON mode to keep its path.")
        if (value.assertions?.length)
          throw new Error("Page assertions are available in JSON mode. Remove them before switching.")
        if (!value.target || !value.goal) throw new Error("Enter a target and goal first.")
        changeSite(value.target, value.goal)
        setResponse(!!value.responseOnly)
        setScreenshots(value.screenshots ?? true)
        setIds(value.checks?.[0] === "smoke" ? [] : value.checks || [])
        setWidths(value.widths?.join(", ") || "")
        setAccount(value.account || "")
        setFixture(value.fixture || "")
        setEnvironmentData(value.environmentData)
        setAllowSimulation(value.allowSimulation)
        setPi(value.usePi)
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
    setPlanning(autonomous && !source)
    setBusy(true)
    setErr("")
    setAllow(false)
    try {
      if (temporary && !autonomous)
        throw new Error("One-run data needs an agent test. Turn on AI or remove the temporary data.")
      const values = await oneRunValues(oneRun)
      // Send the choice even if this request cannot use it. The server says why.
      const verifyAs = verify ? verifyName : undefined
      if (run && autonomous && !source && !(submissionEnv && submission)) {
        const job = await api(
          "launch",
          { input: input(), values, collections: chosen, verifyAs },
          controller.signal,
        )
        if (!controller.signal.aborted) preparing(job.id)
        return
      }
      const result = await api<Preview>(
        "plan",
        source ?? {
          input: input(),
          values,
          survey: run,
          allowCommit: !!(submissionEnv && submission),
          verifyAs,
        },
        controller.signal,
      )
      if (controller.signal.aborted) return
      if (
        run &&
        !result.plan.pendingSimulation &&
        !result.plan.coverageGaps.length &&
        ((result.plan.agent && result.plan.effect !== "commit") ||
          (result.plan.checks.length === 1 &&
            (result.plan.checks[0]?.id === "smoke" || result.plan.request.responseOnly) &&
            result.plan.effect === "inspect"))
      ) {
        const task = await api("start", { token: result.token, collections: chosen })
        started(task.id)
        return
      }
      setSubmission(false)
      setKeep(true)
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
  useEffect(() => {
    const box = textBox.current
    if (!opts.addedCriterion || !box) return
    const clause = box.value.lastIndexOf("\n- ") + 3
    // A long brief wraps again as the dialog opens or a phone rotates. Keep
    // the suggested line in view only while it is still selected.
    const reveal = () => {
      if (
        document.activeElement !== box ||
        box.selectionStart !== clause ||
        box.selectionEnd !== box.value.length
      )
        return
      const footer = head.current?.querySelector(".footer")
      if (footer && box.getBoundingClientRect().bottom + 10 > footer.getBoundingClientRect().top)
        box.scrollIntoView({ block: "center" })
      box.scrollTop = box.scrollHeight
    }
    const observer = new ResizeObserver(reveal)
    const handle = requestAnimationFrame(() => {
      box.focus({ preventScroll: true })
      box.setSelectionRange(clause, box.value.length)
      observer.observe(box)
      reveal()
    })
    return () => {
      cancelAnimationFrame(handle)
      observer.disconnect()
    }
  }, [])
  function edit() {
    if (!preview) return
    const { plan: p } = preview
    if (
      quick &&
      responseOnly &&
      p.request.responseOnly &&
      p.goal === responseGoal &&
      !opts.saved &&
      !opts.previous
    ) {
      clean()
      setPreview(undefined)
      return
    }
    changeSite(p.request.target, p.request.goal)
    setResponse(!!p.request.responseOnly)
    setScreenshots(p.request.screenshots ?? p.screenshots)
    const request = editableRequest(p)
    setJson(JSON.stringify(request, null, 2))
    // Saving and verifying narrowed the width and simulation of this plan
    // only. Keep what the author entered, in case they turn it off.
    if (preview.verifyAs) setVerify(keep)
    else {
      setWidths(p.request.widths?.join(", ") || "")
      setAllowSimulation(p.request.allowSimulation)
    }
    setIds(p.request.checks?.[0] === "smoke" ? [] : p.request.checks || [])
    setAccount(p.request.account || "")
    setFixture(p.request.fixture || "")
    setEnvironmentData(p.request.environmentData)
    pair(temporary ? p.request.skills : undefined)
    setAdvanced(
      !!(
        request.assertions?.length ||
        p.request.path !== undefined ||
        p.request.recording ||
        (p.request.skills?.length && !temporary) ||
        p.request.agentPlan ||
        p.request.probes?.length
      ),
    )
    setScripts(p.request.scripts !== false)
    setPaths(p.request.readPaths?.join("\n") || "")
    setStepLimit(p.request.maxSteps?.toString() || "")
    setPi(!!p.request.usePi)
    clean()
    setPreview(undefined)
  }
  async function action(kind: "start" | "save" | "update") {
    setBusy(true)
    setErr("")
    try {
      const result = await api(kind === "update" ? "save" : kind, {
        token: preview!.token,
        collections: chosen,
        allowCommit: kind === "start" && preview!.plan.effect === "commit" && allow,
        allowSimulation: kind === "start" && preview!.plan.pendingSimulation && allow,
        fresh: preview!.plan.retestFrom && !reuse ? true : undefined,
        verifyAs: kind === "start" && preview!.verifyAs && !keep ? false : undefined,
        ...(kind === "save"
          ? { name: saveName }
          : kind === "update"
            ? { name: preview!.update, overwrite: true }
            : {}),
      })
      if (kind !== "start") {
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
  // This choice lives outside both request formats. Loading a saved case
  // or replaying a plan still requires a separate confirmation at start.
  function submissionEnvironment() {
    try {
      const value = advanced ? JSON.parse(json) : undefined
      if (
        advanced
          ? !value ||
            value.usePi === false ||
            value.responseOnly ||
            value.recording ||
            value.probes?.length ||
            value.assertions?.length ||
            (value.checks && !value.checks.includes("agent"))
          : !autonomous || responseOnly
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
  const dataFields = env?.fixtureFields[(typeof fixture === "string" && fixture) || env.defaultFixture || ""]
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
    setText(requirement)
    setSubmission(false)
  }
  if (projectMode)
    return <ProjectForm close={close} text={text} back={(brief) => { setText(brief); setProjectMode(false) }}/>
  const form = (
    <Modal
      title={
        p
          ? "Review test plan"
          : opts.addedCriterion
            ? "Add to requirement"
            : opts.reuse
              ? "Reuse requirement"
              : (req && !opts.describe) || source
                ? "New test"
                : "Test a requirement"
      }
      onClose={close}
    >
      <div class="modal-body" ref={head}>
        {p ? (
          <>
            <h3 class="plan-goal">{p.goal}</h3>
            {p.pendingSimulation && (
              <div class="agent-choice">
                <strong>Simulated setup proposed</strong>
                {p.skills?.map(({ name }) => {
                  const skill = data.environments
                    .find((e) => e.name === p.target)
                    ?.skills?.find((s) => s.name === name)
                  return skill?.kind === "simulated" && <p key={name}>{skill.description}</p>
                })}
                <p>The result will cover the page with simulated inputs. No transactions can be submitted.</p>
                <label class="checkbox">
                  <input
                    type="checkbox"
                    checked={allow}
                    onChange={(e) => setAllow(e.currentTarget.checked)}
                  />
                  Allow simulated setup for this test
                </label>
              </div>
            )}
            {opts.previous && (
              <p class="setup-hint">
                Repeat the same checks against the current site. Workbench keeps the original result and
                compares matching observations when this run finishes.
              </p>
            )}
            <PlanInfo p={p} env={data.environments.find((e) => e.name === p.target)} />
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
            {preview?.verifyAs && (
              <div class={"agent-choice" + (keep ? " enabled" : "")}>
                <label class="checkbox">
                  <input type="checkbox" checked={keep} onChange={(e) => setKeep(e.currentTarget.checked)} />
                  <b>Save as {preview.verifyAs} and verify</b>
                </label>
                <p>
                  {!keep
                    ? "This plan runs once. Nothing is saved as a test."
                    : p.coverageGaps.length
                      ? "A plan with open requirements cannot be saved. Edit the request, or clear this to run it once."
                      : twice}
                </p>
              </div>
            )}
            {p.effect === "commit" && (
              <label class="checkbox caution">
                <input type="checkbox" checked={allow} onChange={(e) => setAllow(e.currentTarget.checked)} />I
                authorize one submission for this run.
              </label>
            )}
            {preview?.update && !saved && !saving && !p.coverageGaps.length && !p.pendingSimulation && (
              <div class="agent-choice">
                <strong>Use this setup for {preview.update}</strong>
                <p>
                  Keep the name, collections and previous results. The updated test will need a new run to
                  verify it.
                </p>
                <button class="btn" disabled={busy} onClick={() => action("update")}>
                  Update saved test
                </button>
              </div>
            )}
            {saving && (
              <div class="field-action">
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
                {preview?.update === saved ? "Updated" : "Saved as"} <strong>{saved}</strong>.{" "}
                {p.agent
                  ? "Future runs use this plan with the configured models."
                  : "Future runs use these checks without a model."}
              </Notice>
            )}
          </>
        ) : (
          <div class="composer-inputs" inert={busy}>
            {opts.reviewHint && (
              <p class="reuse-note">
                <strong>From the review</strong> · {opts.reviewHint} This note stays out of the new request.
                Choose any sign-in and restricted data again.
              </p>
            )}
            {opts.addedCriterion && (
              <p class="reuse-note">
                Review the new criterion at the end of the request. The fresh plan starts at{" "}
                {req?.widths?.[0]} px. Choose any account and test data again.
              </p>
            )}
            {opts.reuse && (
              <p class="reuse-note">
                Copied the description from <strong>{targetLabel(opts.reuse.target)}</strong>. Choose a
                destination for a fresh plan using its own settings and test data.
              </p>
            )}
            <div class="row spread wrap">
              <div class="segmented">
                <button class={!advanced ? "selected" : ""} onClick={() => mode(false)}>
                  Describe
                </button>
                <button class={advanced ? "selected" : ""} onClick={() => mode(true)}>
                  JSON
                </button>
                {!source && !opts.addedCriterion && !opts.reuse && (
                  <button onClick={() => setProjectMode(true)}>Local project</button>
                )}
              </div>
              {!opts.reuse && !opts.addedCriterion && (
                <button
                  class="link"
                  onClick={() => {
                    setAdvanced(false)
                    setResponse(false)
                    setOneRun({})
                    setAccount("")
                    setFixture("")
                    command(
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
              )}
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
                <div class="target-field">
                  <label>
                    URL or environment
                    <input
                      type="text"
                      list="sites"
                      value={site}
                      placeholder="Paste a web address or choose a saved site"
                      autoComplete="off"
                      autoCapitalize="off"
                      spellcheck={false}
                      onPaste={(e) => {
                        const pasted = e.clipboardData?.getData("text/plain")?.trim()
                        if (pasted && /\s/.test(pasted) && command(pasted)) {
                          e.preventDefault()
                          textBox.current?.focus()
                        }
                      }}
                      onInput={(e) => {
                        const t = e.currentTarget.value
                        if (/\s/.test(t.trim()) && command(t)) {
                          textBox.current?.focus()
                          return
                        }
                        changeSite(t)
                      }}
                      onKeyDown={(e) => {
                        if (
                          e.key === "Enter" &&
                          !busy &&
                          !data.active &&
                          chosenSite &&
                          quick &&
                          !e.isComposing
                        )
                          void load(undefined, true)
                      }}
                    />
                  </label>
                  <datalist id="sites">
                    {data.environments.map((t) => (
                      <option key={t.name} value={t.name}>
                        {t.description || t.host}
                      </option>
                    ))}
                  </datalist>
                  {!site && data.environments.some((t) => !t.builtin) && (
                    <div class="row wrap targets">
                      {data.environments
                        .filter((t) => !t.builtin)
                        .slice(0, 4)
                        .map((t) => (
                          <button
                            key={t.name}
                            class="tiny"
                            onClick={() => {
                              changeSite(t.name)
                              textBox.current?.focus()
                            }}
                          >
                            <Icon name="globe" size={14} />
                            {t.name}
                          </button>
                        ))}
                    </div>
                  )}
                  {env && (
                    <span class="minor target-info">
                      {env.host} {env.description ? "· " + env.description : ""}
                    </span>
                  )}
                  {canReadResponse && (
                    <div class="response-option">
                      <label class="checkbox">
                        <input
                          type="checkbox"
                          checked={responseOnly}
                          onChange={(e) => {
                            setResponse(e.currentTarget.checked)
                            setIds([])
                            setAccount("")
                            clean()
                          }}
                        />
                        Check the URL response only
                      </label>
                      {responseOnly && (
                        <span class="minor">One guest request. No browser, cookies or redirects.</span>
                      )}
                    </div>
                  )}
                </div>
                <div class="requirement-field">
                  <div class="row wrap spread">
                    <label for="requirement">What should we test?</label>
                    <label class="file-picker" title="Load from text or Markdown">
                      <Icon name="file" size={15} /> Load file
                      <input
                        type="file"
                        aria-label="Load a requirement from text or Markdown"
                        accept=".txt,.md,text/plain,text/markdown"
                        onChange={(e) => void readRequirement(e.currentTarget.files?.[0])}
                      />
                    </label>
                  </div>
                  <textarea
                    id="requirement"
                    rows={opts.addedCriterion ? 7 : 4}
                    ref={textBox}
                    value={text}
                    placeholder={
                      responseOnly
                        ? "Describe the expected data or status. Leave blank to check for HTTP 200."
                        : env?.localOnly
                          ? "Describe what the export or record should contain."
                          : "Paste a story or acceptance criteria. Leave blank for a quick smoke test."
                    }
                    onInput={(e) => describe(e.currentTarget.value)}
                    onPaste={(e) => {
                      const pasted = e.clipboardData?.getData("text/plain")?.trim()
                      if (!site && !text && pasted && command(pasted)) e.preventDefault()
                    }}
                    onBlur={() => {
                      if (!site && text.trim()) command(text)
                    }}
                    onKeyDown={(e) => {
                      if (e.key === "Enter" && (e.metaKey || e.ctrlKey) && !busy && !data.active)
                        void load(undefined, autonomous || quick)
                    }}
                  />
                </div>
                {quick && (
                  <div class="quick-note">
                    <Icon name="play" size={17} />
                    <div>
                      {responseOnly ? (
                        <>
                          <b>HTTP status</b>
                          <p>Expects HTTP 200. No model calls.</p>
                        </>
                      ) : (
                        <>
                          <b>Page smoke test</b>
                          <p>
                            Checks loading, layout, accessibility, controls and browser errors. Guest session
                            · no model calls.
                          </p>
                        </>
                      )}
                    </div>
                  </div>
                )}
                {piAvailable && !ids.length && !quick && (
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
                    {pi ? (
                      <p>
                        {noPage ? (
                          "Agents plan and review the comparisons. Your provider can receive source descriptions and measured results. Charges may apply."
                        ) : (
                          <>
                            {submissionEnv && submission
                              ? "You’ll review the plan before any submission."
                              : "Agents inspect, plan, test and review."}{" "}
                            Your provider can receive the request and page content. Charges may apply.
                          </>
                        )}
                      </p>
                    ) : (
                      <p>
                        {noPage
                          ? "Enable AI to plan comparisons from a description, or supply explicit checks in JSON."
                          : 'Paste quoted labels one per line, such as button "Save". Use agents for multi-step requirements.'}
                      </p>
                    )}
                  </div>
                )}
                {(verify || verifiable) && (
                  <div class={"agent-choice" + (verify ? " enabled" : "")}>
                    <label class="checkbox">
                      <input
                        type="checkbox"
                        checked={verify}
                        onChange={(e) => {
                          setErr("")
                          setVerify(e.currentTarget.checked)
                          setVerifyName(verifyName || toName(text))
                        }}
                      />
                      <b>Save and verify after this run</b>
                    </label>
                    <p>{verify ? twice : "Optional. Keep this run as a test and repeat it once without a model."}</p>
                    {verify && (
                      <div class="row wrap verify-as">
                        <label>
                          New test name
                          <input
                            value={verifyName}
                            placeholder="opening-hours"
                            autoCapitalize="off"
                            spellcheck={false}
                            onInput={(e) => setVerifyName(e.currentTarget.value)}
                          />
                        </label>
                        <label>
                          Browser width
                          <select
                            value={oneWidth}
                            onChange={(e) => setVerifyWidth(Number(e.currentTarget.value))}
                          >
                            {sizes.map((w) => (
                              <option key={w} value={w}>
                                {w} px
                              </option>
                            ))}
                          </select>
                        </label>
                      </div>
                    )}
                  </div>
                )}
                {!configured && chosenSite && !quick && !ids.length && (
                  <p class="helper">
                    {noPage
                      ? "Set up Pi in Models for free-form requirements, or supply comparisons in JSON."
                      : 'Paste quoted labels one per line, such as button "Save", or select checks below. Set up Pi in Models for free-form requirements.'}
                  </p>
                )}
                {env && !env.builtin && !env.allowModels && configured && !quick && (
                  <p class="helper">To run agent tests, enable models under Environments → Permissions.</p>
                )}
                {chosenSite && !noPage && (
                  <div class="row spread wrap capture-options">
                    <span>
                      {verify ? oneWidth : widths.trim() || (env?.widths ?? [390, 1280]).join(" / ")} px
                    </span>
                    {shotAllowed ? (
                      <label class="checkbox">
                        <input
                          type="checkbox"
                          checked={screenshots}
                          onChange={(e) => setScreenshots(e.currentTarget.checked)}
                        />
                        Save screenshots locally
                      </label>
                    ) : (
                      <span>Screenshots off</span>
                    )}
                  </div>
                )}
                {env && !env.builtin && !noPage && env.journeys.length > 0 && (
                  <div class="recipes">
                    <small>Configured journeys</small>
                    {env.checks
                      .filter((c) => env.journeys.includes(c.id))
                      .map((c) => (
                        <button
                          class="recipe"
                          key={c.id}
                          onClick={() => {
                            setText(c.title)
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
                {!!pairedSkills?.length && (
                  <div class="row wrap">
                    <span class="minor">Selected skills · {pairedSkills.map((s) => s.name).join(", ")}</span>
                    <button class="link" onClick={() => pair(undefined)}>
                      Clear selection
                    </button>
                  </div>
                )}
                {env && !env.builtin && (
                  <button type="button" class="setup-band" onClick={() => setSetupOpen(true)}>
                    <Icon name="controls" size={19} />
                    <span>
                      <b>Test setup</b>
                      <small>
                        {selectionSummary(
                          env,
                          { account, fixture: fixture || undefined, environmentData, allowSimulation },
                          responseOnly,
                        )}
                      </small>
                    </span>
                    <strong>
                      {env.fixtures.length ||
                      (!responseOnly && env.skills?.length) ||
                      (!responseOnly && env.accounts.length) ||
                      env.localOnly ||
                      (!responseOnly && (env.sources?.length ?? 0) > 1)
                        ? "Change"
                        : "Add"}
                    </strong>
                    <Icon name="right" size={15} />
                  </button>
                )}
                {account && <p class="setup-hint">Screenshots are off for signed-in tests.</p>}
                {restricted && !account && !noPage && (
                  <p class="setup-hint">Screenshots are off for restricted data.</p>
                )}
                {(autonomous || temporary) && (
                  <OneRunDetails
                    key={current}
                    input={oneRun}
                    anonymous={!env}
                    change={(next) => {
                      setOneRun(next)
                      setErr("")
                      setSubmission(false)
                      setAllow(false)
                    }}
                  />
                )}
                {!noPage && (
                  <details class="advanced" open={!!(widths || (env?.builtin && fixture))}>
                    <summary>
                      {env?.builtin ? "Test data and screen size" : "Screen size and options"}
                    </summary>
                    {autonomous && (
                      <div class="row wrap spread agent-options">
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
                    )}
                    <div class="grid3">
                      {env?.builtin && (
                        <label>
                          Test data
                          <select
                            disabled={!env.fixtures.length}
                            value={typeof fixture === "string" ? fixture : ""}
                            onChange={(e) => setFixture(e.currentTarget.value)}
                          >
                            <option value="">
                              {env.defaultFixture ? env.defaultFixture + " (default)" : "None"}
                            </option>
                            {env.fixtures.map((a) => (
                              <option key={a} value={a}>
                                {a}
                              </option>
                            ))}
                          </select>
                        </label>
                      )}
                      <label>
                        Widths in px
                        <input
                          value={widths}
                          placeholder="From plan"
                          onInput={(e) => setWidths(e.currentTarget.value)}
                        />
                      </label>
                    </div>
                    {env?.builtin && dataFields?.length ? (
                      <p class="helper">Test data fields · {dataFields.join(", ")}</p>
                    ) : null}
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
                )}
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
        {data.collections.length > 0 && (
          <details class="choose-group">
            <summary>
              {collectionIds.length
                ? "Collection · " +
                  data.collections
                    .filter((g) => collectionIds.includes(g.id))
                    .map((g) => g.title)
                    .join(", ")
                : "Add to a collection"}
            </summary>
            {data.collections.map((g) => (
              <label key={g.id} class="checkbox">
                <input
                  type="checkbox"
                  disabled={busy}
                  checked={collectionIds.includes(g.id)}
                  onChange={(e) =>
                    setChosen(
                      e.currentTarget.checked
                        ? [...collectionIds, g.id]
                        : collectionIds.filter((id) => id !== g.id),
                    )
                  }
                />
                {g.title}
              </label>
            ))}
          </details>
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
              {!following &&
                !saving &&
                !saved &&
                !p.inputKeys?.length &&
                !p.coverageGaps.length &&
                !p.pendingSimulation && (
                  <button class="btn" onClick={() => setSaving(true)} disabled={busy}>
                    <Icon name="save" size={15} />
                    Save as test
                  </button>
                )}
              <button
                class="btn primary"
                disabled={
                  busy ||
                  !!data.active ||
                  ((p.effect === "commit" || !!p.pendingSimulation) && !allow) ||
                  (following && p.coverageGaps.length > 0)
                }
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
              <button
                class={autonomous || quick ? "btn" : "btn primary"}
                disabled={busy || (!advanced && !current)}
                onClick={() => load()}
              >
                {busy && !planning ? "Preparing…" : "Preview plan"}
                <Icon name="arrow" size={15} />
              </button>
              {(autonomous || quick) && (
                <button
                  class="btn primary"
                  disabled={
                    busy ||
                    !!data.active ||
                    !chosenSite ||
                    (autonomous && !!data.planning && data.planning.stage !== "review")
                  }
                  onClick={() => load(undefined, true)}
                >
                  <Icon name="play" size={15} />
                  {planning
                    ? "Planning…"
                    : quick
                      ? responseOnly
                        ? "Check response"
                        : "Run smoke test"
                      : submissionEnv && submission
                        ? "Inspect and plan"
                        : "Plan and run"}
                </button>
              )}
            </>
          )}
        </div>
      </div>
    </Modal>
  )
  return (
    <>
      {form}
      {setupOpen && env && (
        <TestSetup
          env={env}
          dataOnly={responseOnly}
          initial={{ fixture: fixture || undefined, account, environmentData, allowSimulation }}
          refresh={refresh}
          close={() => setSetupOpen(false)}
          removed={({ kind, name }) => {
            if (kind === "account" && account === name) setAccount("")
            if (kind === "data" && fixture && selectedNames(fixture).includes(name))
              setFixture(selection(selectedNames(fixture).filter((id) => id !== name)))
            clean()
          }}
          use={(selected) => {
            setFixture(selected.fixture ?? "")
            setEnvironmentData(selected.environmentData)
            setAllowSimulation(selected.allowSimulation)
            setAccount(selected.account ?? "")
            setSubmission(false)
            setAllow(false)
            setSetupOpen(false)
            setErr("")
          }}
        />
      )}
    </>
  )
}
