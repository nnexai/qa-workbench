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
  const [advanced, setAdvanced] = useState(!!req)
  const [widths, setWidths] = useState(req?.widths?.join(", ") || "")
  const [fixture, setFixture] = useState(req?.fixture || "")
  const [account, setAccount] = useState(req?.account || "")
  const [pi, setPi] = useState(!!req?.usePi)
  const [ids, setIds] = useState<string[]>(req?.checks || [])
  const [preview, setPreview] = useState<Preview>()
  const [busy, setBusy] = useState(false)
  const [allow, setAllow] = useState(false)
  const [err, setErr] = useState("")
  const [saveName, setSaveName] = useState("")
  const [saved, setSaved] = useState("")
  const [saving, setSaving] = useState(opts.name === "")
  const current = prefill(text)
  const env = data.environments.find((e) => e.name === current)
  const textBox = useRef<HTMLTextAreaElement>(null)
  const head = useRef<HTMLDivElement>(null)
  function clean() {
    setErr("")
    setAllow(false)
    setSaved("")
    setSaving(false)
  }
  function setTarget(t: string) {
    if (prefill(t) !== current) {
      setIds([])
      setAccount("")
      setFixture("")
      setPi(false)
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
      usePi: pi,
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
        if (value.assertions?.length)
          throw new Error("Page assertions are available in JSON mode. Remove them before switching.")
        if (!value.target || !value.goal) throw new Error("Enter a target and goal first.")
        setText(describe(value))
        setIds(value.checks || [])
        setWidths(value.widths?.join(", ") || "")
        setAccount(value.account || "")
        setFixture(value.fixture || "")
        setPi(!!value.usePi)
      }
      setAdvanced(jsonMode)
      clean()
    } catch (e) {
      setErr(message(e))
    }
  }
  async function load(source?: unknown) {
    setBusy(true)
    setErr("")
    setAllow(false)
    try {
      const result = await api<Preview>("plan", source ?? { input: input() })
      setPreview(result)
      setSaveName(toName(result.plan.goal))
    } catch (e) {
      setErr(message(e))
    } finally {
      setBusy(false)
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
    setAdvanced(!!p.request.assertions?.length)
    setPi(p.request.usePi)
    clean()
    setPreview(undefined)
  }
  async function action(kind: "start" | "save") {
    setBusy(true)
    setErr("")
    try {
      const result = await api(kind, {
        token: preview!.token,
        allowCommit: allow,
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
  const piAvailable = env?.allowModels && data.pi && Object.keys(data.models).length > 0
  return (
    <Modal title={p ? "Review test plan" : "New test"} onClose={close}>
      <div class="modal-body" ref={head}>
        {p ? (
          <>
            <h3 class="plan-goal">{p.goal}</h3>
            <PlanInfo p={p} />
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
                Saved as <strong>{saved}</strong>. Future runs use these checks without a model.
              </Notice>
            )}
          </>
        ) : (
          <>
            <div class="row spread">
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
                  setTarget(data.exampleRequest)
                  setIds([])
                  setWidths("")
                  textBox.current?.focus()
                }}
              >
                Use offline example
              </button>
            </div>
            {advanced ? (
              <label>
                Structured request
                <textarea
                  class="code"
                  rows={10}
                  value={json}
                  onInput={(e) => setJson(e.currentTarget.value)}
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
                <div class="helper">
                  Paste a URL or start with an environment. Add the behavior you want to check.
                </div>
                <div class="row wrap targets">
                  {data.environments.map((t) => (
                    <button
                      key={t.name}
                      class={"tiny " + (env?.name === t.name ? "selected" : "")}
                      onClick={() => {
                        setTarget("test " + t.name + " for ")
                        textBox.current?.focus()
                      }}
                    >
                      <Icon name={t.builtin ? "screen" : "globe"} size={14} />
                      {t.name}
                    </button>
                  ))}
                </div>
                {env &&
                  !env.builtin &&
                  env.checks.some((c) => c.instructions.length > 1 || c.effect !== "inspect") && (
                    <div class="recipes">
                      <small>Configured journeys</small>
                      {env.checks
                        .filter((c) => c.instructions.length > 1 || c.effect !== "inspect")
                        .map((c) => (
                          <button
                            class="recipe"
                            key={c.id}
                            onClick={() => {
                              setText(`test ${env.name} for ${c.title}`)
                              setIds([c.id])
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
                <details class="advanced" open={!!(account || fixture || widths)}>
                  <summary>Fixtures, account and viewport</summary>
                  <div class="grid3">
                    <label>
                      Fixture
                      <select
                        disabled={!env?.fixtures.length}
                        value={fixture}
                        onChange={(e) => setFixture(e.currentTarget.value)}
                      >
                        <option value="">{env?.defaultFixture || "Default"}</option>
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
                  {env && (
                    <fieldset>
                      <legend>
                        Checks <small>Leave blank to infer from the request</small>
                      </legend>
                      <div class="checks-grid">
                        {env.checks.map((c) => (
                          <label key={c.id} class="checkbox">
                            <input
                              type="checkbox"
                              checked={ids.includes(c.id)}
                              onChange={(e) =>
                                setIds(
                                  e.currentTarget.checked ? [...ids, c.id] : ids.filter((k) => k !== c.id),
                                )
                              }
                            />
                            {c.title}
                          </label>
                        ))}
                      </div>
                    </fieldset>
                  )}
                </details>
                {piAvailable && (
                  <>
                    <label class="checkbox">
                      <input type="checkbox" checked={pi} onChange={(e) => setPi(e.currentTarget.checked)} />
                      Use configured Pi roles
                    </label>
                    {pi && (
                      <Notice kind="warn">
                        Your goal and check descriptions may be sent to a configured model provider. Keep
                        secrets out of the request.
                      </Notice>
                    )}
                  </>
                )}
              </>
            )}
          </>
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
              {!saving && !saved && !p.coverageGaps.length && (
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
              <button class="btn primary" disabled={busy} onClick={() => load()}>
                {busy ? "Preparing…" : "Preview plan"}
                <Icon name="arrow" size={15} />
              </button>
            </>
          )}
        </div>
      </div>
    </Modal>
  )
}
