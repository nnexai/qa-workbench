import { fork } from "node:child_process"
import { join } from "node:path"
import { setTimeout as delay } from "node:timers/promises"
import { init, root } from "../local.ts"
import { InputError, explain } from "../model.ts"
import { workerEnvironment } from "../work/dispatch.ts"
import type { Change } from "./plan.ts"
import { finishRecord, startRecord, record, updateRecord, wasStopped } from "./records.ts"
import { reopen } from "./reopen.ts"
import { verify, type Options, type Progress } from "./run.ts"

export type Start = { input: unknown; expect?: string; change?: Change }

export async function execute(
  job: Start,
  options: Pick<Options, "signal"> & { admitted?: (p: Progress) => void } = {},
) {
  init()
  const controller = new AbortController()
  const signal = options.signal ? AbortSignal.any([controller.signal, options.signal]) : controller.signal
  let id: string | undefined
  let timer: ReturnType<typeof setInterval> | undefined
  let failure: string | undefined
  function check() {
    try {
      if (id && wasStopped(id)) controller.abort()
    } catch (e) {
      failure = explain(e)
      controller.abort()
    }
  }
  try {
    const measured = await verify(job.input, {
      expect: job.expect,
      change: job.change,
      signal,
      progress: (p) => {
        if (!id) {
          startRecord(p)
          id = p.id
          timer = setInterval(check, 200)
          options.admitted?.(p)
        } else {
          updateRecord(p)
          check()
        }
      },
    })
    if (failure) throw new InputError(failure)
    finishRecord(measured.result.id, measured.result)
    return measured
  } catch (e) {
    if (id) finishRecord(id, undefined, explain(e))
    throw e
  } finally {
    clearInterval(timer)
  }
}

// A detached coordinator stops accepting messages after the one submission.
// Wait for a durable record before returning an ID. The project FIFO and the
// saved browser run lock still mediate each actual execution.
export async function background(job: Start) {
  const child = fork(join(root, "src/verify/worker.ts"), [], {
    cwd: root,
    detached: true,
    execArgv: [],
    serialization: "advanced",
    stdio: ["ignore", "ignore", "ignore", "ipc"],
    env: workerEnvironment(),
  })
  return new Promise<Progress>((resolve, reject) => {
    const failed = () =>
      reject(new InputError("The verification worker did not start. Check qa verify --list before retrying."))
    child.once("error", failed)
    child.once("exit", failed)
    child.once("message", (reply: { progress?: Progress; error?: string }) => {
      if (reply?.progress) resolve(reply.progress)
      else reject(new InputError(reply?.error ?? "The verification worker could not accept this request."))
    })
    child.send(job, (e) => {
      if (e) failed()
    })
  }).finally(() => {
    if (child.connected) child.disconnect()
    child.unref()
  })
}

export async function open(id: string, wait = false) {
  let stored = record(id)
  while (wait && !stored.progress.ended) {
    await delay(350)
    stored = record(stored.progress.id)
  }
  return { progress: stored.progress, verified: stored.result ? reopen(stored.result) : undefined }
}
