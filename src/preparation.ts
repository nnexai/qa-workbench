import { randomUUID } from "node:crypto"
import { z } from "zod"
import { selection, getCollection } from "./collections.ts"
import { config } from "./local.ts"
import { usageTotals, type Span } from "./metrics.ts"
import { InputError, explain, key, requestSchema, type Request, type Plan, type Activity } from "./model.ts"
import { fixtureValues, plan } from "./plan.ts"
import { active } from "./run.ts"
import { SkillSetupRequest } from "./skills.ts"
import { checkPlan, checkRequest } from "./verify-as.ts"

export type Preparation = {
  id: string
  started: number
  ended?: number
  request: Request
  inputKeys?: string[]
  collections?: string[]
  /** Save the finished run under this name and replay it once. */
  verifyAs?: string
  activity: Activity[]
  usage?: ReturnType<typeof usageTotals>
  stage: "inspecting" | "planning" | "review" | "setup" | "started" | "failed" | "cancelled"
  preview?: { plan: Plan; token: string; verifyAs?: string }
  run?: string
  error?: string
  setup?: SkillSetupRequest["setup"]
}
const launchSchema = z.strictObject({
  input: requestSchema,
  values: fixtureValues.optional(),
  collections: selection.optional(),
  verifyAs: key.optional(),
})
const duration = 15 * 60 * 1000
type Handle = (p: Plan, ids?: string[], verifyAs?: string) => string

// Direct agent launches belong to the local server. Polling, navigating away
// and refreshing a tab never repeat the survey, model call or test.
export class Preparations {
  private states = new Map<string, Preparation>()
  private current?: { state: Preparation; controller: AbortController; done: Promise<void> }
  private remember: Handle
  private start: Handle
  constructor(remember: Handle, start: Handle) {
    this.remember = remember
    this.start = start
  }
  private expire() {
    for (const [id, p] of this.states) if (p.ended && p.ended + duration < Date.now()) this.states.delete(id)
  }
  get(id: string) {
    this.expire()
    const value = this.states.get(id)
    if (!value) throw new InputError("This planning session is no longer available. Check recent runs.")
    return value
  }
  get sessions() {
    this.expire()
    return Array.from(this.states.values(), ({ id, stage, started, ended, run }) => ({
      id,
      stage,
      started,
      ended,
      run,
    }))
  }
  get planning() {
    this.expire()
    const value =
      this.current?.state ?? Array.from(this.states.values()).findLast((p) => p.stage === "review")
    return value ? { id: value.id, stage: value.stage } : undefined
  }
  private async prepare(
    state: Preparation,
    request: Request,
    controller: AbortController,
    values?: Record<string, string>,
  ) {
    const trace: Span[] = []
    const { signal } = controller
    const { collections, verifyAs } = state
    try {
      const p = await plan(request, config(), signal, {
        survey: true,
        values,
        progress: {
          activity: (a) => {
            state.activity.push(a)
            if (a.tool === "survey") state.stage = "planning"
          },
          span: (s) => {
            if (s.kind !== "model") return
            trace.push(s)
            state.usage = usageTotals(trace)
          },
        },
      })
      signal.throwIfAborted()
      if (!p.agent || p.effect === "commit") throw new InputError("Preview this request before running it.")
      if (p.pendingSimulation || p.coverageGaps.length || active()) {
        state.preview = { plan: p, token: this.remember(p, collections, verifyAs), verifyAs }
        state.stage = "review"
      } else {
        if (verifyAs) checkPlan(p, verifyAs)
        state.run = this.start(p, collections, verifyAs)
        state.stage = "started"
      }
    } catch (e) {
      state.stage = signal.aborted ? "cancelled" : e instanceof SkillSetupRequest ? "setup" : "failed"
      if (!signal.aborted) {
        state.error = explain(e)
        if (e instanceof SkillSetupRequest) state.setup = e.setup
      }
    } finally {
      state.ended = Date.now()
      if (this.current?.state.id === state.id) this.current = undefined
    }
  }
  launch(raw: unknown) {
    this.expire()
    if (this.current || active()) throw new InputError("Another test is in progress.")
    const { input, values, collections, verifyAs } = launchSchema.parse(raw)
    if (
      !input.usePi ||
      input.agentPlan ||
      input.recording ||
      input.checks ||
      input.assertions ||
      input.probes
    )
      throw new InputError("Start a new agent requirement or preview the supplied checks.")
    const request = verifyAs ? checkRequest(input, verifyAs, values) : input
    for (const id of collections ?? []) getCollection(id)
    while (this.states.size >= 64) this.states.delete(this.states.keys().next().value!)
    const state: Preparation = {
      id: randomUUID(),
      stage:
        input.responseOnly || config().environments[input.target]?.url === "" ? "planning" : "inspecting",
      started: Date.now(),
      request: input,
      activity: [],
      collections,
      verifyAs,
      inputKeys: values ? Object.keys(values) : undefined,
    }
    const controller = new AbortController()
    this.states.set(state.id, state)
    const done = Promise.resolve().then(() => this.prepare(state, request, controller, values))
    this.current = { state, controller, done }
    return { id: state.id }
  }
  consumed(token: string, run?: string) {
    for (const state of this.states.values()) {
      if (state.preview?.token !== token) continue
      state.stage = run ? "started" : "cancelled"
      state.run = run
      state.preview = undefined
      state.ended = Date.now()
    }
  }
  async cancel(id: string) {
    const state = this.get(id)
    if (state.stage === "review" && state.preview) {
      const token = state.preview.token
      this.consumed(token)
      return token
    }
    const current = this.current
    if (!current || current.state.id !== id)
      throw new InputError("Planning already ended. Refresh the result before stopping it.")
    current.controller.abort()
    await current.done
  }
  async close() {
    if (this.current) await this.cancel(this.current.state.id)
    this.states.clear()
  }
}
