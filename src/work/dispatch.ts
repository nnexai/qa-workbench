import { fork } from "node:child_process"
import { join, resolve } from "node:path"
import { setTimeout as delay } from "node:timers/promises"
import { configDir, dataDir, root } from "../local.ts"
import { InputError } from "../model.ts"
import type { PatchInput } from "./git.ts"
import { pinnedBase } from "./change-types.ts"
import { prepareWork } from "./projects.ts"
import { enqueue, patchFor, readyToRun, redelivery, stopWork, work } from "./store.ts"
import { prepareTrial, type Edit } from "./trial.ts"
import { orderSchema, type Work } from "./types.ts"

export function workerEnvironment() {
  return {
    HOME: process.env.HOME,
    PATH: process.env.PATH,
    CHROME: process.env.CHROME,
    QA_WORKBENCH_HOME: process.env.QA_WORKBENCH_HOME && resolve(process.env.QA_WORKBENCH_HOME),
    XDG_DATA_HOME: process.env.XDG_DATA_HOME && resolve(process.env.XDG_DATA_HOME),
    XDG_CONFIG_HOME: process.env.XDG_CONFIG_HOME && resolve(process.env.XDG_CONFIG_HOME),
    QA_PARENT_DATA: dataDir,
    QA_PARENT_CONFIG: configDir,
  }
}

// Starts on demand and drains outstanding items in order. Concurrent wakeups
// are harmless. The database, not the spawning UI, assigns ownership.
export async function wake() {
  if (!readyToRun()) return
  const child = fork(join(root, "src/work/worker.ts"), [], {
    cwd: root,
    detached: true,
    execArgv: [],
    stdio: ["ignore", "ignore", "ignore", "ipc"],
    env: workerEnvironment(),
  })
  await new Promise<void>((resolve, reject) => {
    const fail = () => {
      clearTimeout(timeout)
      reject(new InputError("Could not start the worker. Check qa work list before retrying."))
    }
    const timeout = setTimeout(fail, 15000)
    child.once("error", fail)
    child.once("exit", () => {
      clearTimeout(timeout)
      fail()
    })
    child.once("message", (message) => {
      clearTimeout(timeout)
      if (message === "ready") resolve()
      else fail()
    })
  }).finally(() => {
    if (child.connected) child.disconnect()
    child.unref()
  })
}

// An open server can pick up existing deliveries after another CLI worker
// exits unexpectedly. A completed or interrupted item is never repeated.
export function supervise() {
  let closed = false,
    errors = 0
  let timer: ReturnType<typeof setTimeout> | undefined
  async function check() {
    try {
      await wake()
      errors = 0
    } catch {
      if (!errors) console.error("Could not resume queued project work. See qa work board.")
      errors++
    } finally {
      if (!closed) timer = setTimeout(check, Math.min(60000, 3000 * (1 + errors))).unref()
    }
  }
  void check()
  return () => {
    closed = true
    clearTimeout(timer)
  }
}

export async function submit(
  raw: unknown,
  previous?: string,
  foreground = false,
  change?: PatchInput | "tracked",
  expected?: string | { profile?: string; stamp?: string; challenge?: Work["challenge"] },
  signal?: AbortSignal,
) {
  if (signal?.aborted) throw new InputError("Stopped before work was submitted.")
  const order = orderSchema.parse(raw)
  const guard = typeof expected === "string" ? { stamp: expected } : expected
  if (order.key && (guard?.challenge || guard?.profile))
    throw new InputError("A retry or challenge requires fresh measurements.")
  let item = !change ? redelivery(order, previous) : undefined
  if (!item) {
    const { plan, input } = prepareWork(order, change)
    // An implicit retry is allowed to advance to a new revision. Bind the
    // actual plan being queued to the earlier commands and fixtures.
    if (guard?.profile && guard.profile !== plan.profile)
      throw new InputError(
        "The installed project profile changed. Inspect the new checks and submit fresh assignments before testing again.",
      )
    if (guard?.stamp !== undefined && guard.stamp !== plan.stamp)
      throw new InputError(
        "The reviewed request, project or revision changed. Preview it again before submitting.",
      )
    item = enqueue(plan, previous, false, input?.bytes, guard?.challenge)
  }
  // A concurrent sender may have won the delivery key with an older ref.
  // Idempotence must never substitute its result for a different preview.
  if (guard?.stamp !== undefined && item.plan.stamp !== guard.stamp)
    throw new InputError(
      "The delivery key belongs to a different preview. Choose a new key for this revision.",
    )
  return deliver(item, foreground, signal)
}

async function deliver(item: Work, foreground: boolean, signal?: AbortSignal) {
  if (foreground) return wait(item.id, { stopOnSignal: !signal, signal })
  if (item.verdict === "queued") await wake()
  return item.ended || item.verdict === "running" ? work(item.id) : item
}

export async function submitTrial(
  id: string,
  change: Edit,
  options: {
    budget?: number
    expect?: string
    background?: boolean
    replay?: { id: string; stamp: string }
  } = {},
) {
  const { plan, bytes } = prepareTrial(id, change, options.budget, options.replay?.stamp)
  if (options.expect !== undefined && options.expect !== plan.stamp)
    throw new InputError("The original work, test selection or patch changed. Review the trial again.")
  const item = enqueue(plan, options.replay?.id ?? plan.trial!.id, false, bytes)
  return deliver(item, !options.background)
}

export function retry(id: string, ref?: string, against?: string, foreground = false) {
  const prior = work(id)
  if (!prior.ended) throw new InputError("The original work is still in progress.")
  const { plan } = prior
  if (plan.isolation)
    throw new InputError(
      "Repeat a regression investigation with qa work isolate " +
        plan.isolation.id +
        " --check " +
        plan.isolation.check +
        ".",
    )
  if (plan.control)
    throw new InputError(
      "Repeat a known fault with qa work calibrate " +
        plan.order.project +
        " --controls " +
        plan.control.id +
        " --again.",
    )
  const change = plan.source.patch ? patchFor(prior) : undefined
  if (plan.trial) {
    if (prior.trialRemoved) throw new InputError("The original work was removed. Submit a fresh request.")
    if (ref || against) throw new InputError("A linked private trial keeps the exact original commit.")
    return submitTrial(plan.trial.id, change!, {
      budget: plan.order.budget,
      background: !foreground,
      replay: { id: prior.id, stamp: plan.stamp! },
    })
  }
  return submit(
    {
      ...plan.order,
      key: undefined,
      ref: ref ?? plan.source.commit,
      since: pinnedBase(plan.changes),
      checks: plan.checks.map((c) => c.id),
      against: against ?? (change ? undefined : plan.reference?.commit),
    },
    prior.id,
    foreground,
    change,
    { profile: plan.profile },
  )
}

export async function wait(
  id: string,
  opts: { stopOnSignal?: boolean; timeout?: number; signal?: AbortSignal } = {},
) {
  const started = Date.now()
  let check = started,
    wakes = 0
  let item: Work = work(id)
  let stopFailed = false
  function saveStop() {
    try {
      stopWork(item.id)
      return true
    } catch {
      return false
    }
  }
  function stop() {
    // A worker can start and finish before the next poll. Give a busy writer
    // one more SQLite timeout immediately, even while wake() is pending.
    if (!saveStop())
      queueMicrotask(() => {
        stopFailed = !saveStop()
      })
  }
  if (opts.stopOnSignal) {
    process.once("SIGTERM", stop)
    process.once("SIGINT", stop)
  }
  if (opts.signal?.aborted) stop()
  else opts.signal?.addEventListener("abort", stop, { once: true })
  try {
    if (item.verdict === "queued") await wake()
    while (!item.ended && (!opts.timeout || Date.now() - started < opts.timeout * 1000)) {
      if (item.verdict === "queued" && Date.now() - check >= 3000) {
        check = Date.now()
        if (readyToRun()) {
          if (++wakes > 2) throw new InputError("Could not claim the pending item. Inspect qa work list.")
          await wake()
        }
      }
      await delay(250)
      item = work(item.id)
      if (stopFailed && !item.ended && !item.stopped)
        throw new InputError("Cancellation could not be saved. Check qa work show " + item.id + " and retry.")
    }
    return item
  } finally {
    process.off("SIGTERM", stop)
    process.off("SIGINT", stop)
    opts.signal?.removeEventListener("abort", stop)
  }
}
