import { fork } from "node:child_process"
import { join, resolve } from "node:path"
import { setTimeout as delay } from "node:timers/promises"
import { init, root } from "../local.ts"
import { InputError, explain } from "../model.ts"
import { workerEnvironment } from "../work/dispatch.ts"
import { followup } from "../work/followup.ts"
import { work } from "../work/store.ts"
import { previewVerification, type Change } from "./plan.ts"
import { finishRecord, startRecord, record, reportAvailable, updateRecord, wasStopped, type Place } from "./records.ts"
import { capture, repeatRequest } from "./repeat.ts"
import { reopen } from "./reopen.ts"
import { verify, type Options, type Progress } from "./run.ts"

export type Start =
  | { input: unknown; expect?: string; change?: Change; allowCommit?: boolean }
  | { repeat: string; expect?: string; addControls?: boolean; release?: string; allowCommit?: boolean }

function request(job: Start) {
  if ("input" in job) return { input: job.input, change: job.change, history: undefined }
  const task = repeatRequest(job.repeat, job.addControls)
  if (job.release !== undefined) {
    // One value cannot stand in for several sites without guessing.
    if (task.input.deployments)
      throw new InputError("A suite repeat keeps each release ID. Update the selection file to check another release.")
    if (!task.input.release)
      throw new InputError("Only a deployment with a release check can be repeated against another release.")
    task.input.release.expected = job.release
  }
  return { ...task, change: undefined }
}
export async function prepareJob(job: Start) {
  const { input, change, history } = request(job)
  const preview = await previewVerification(input, change, history)
  if (history) {
    // Informational only. The approval stamp binds what will actually run.
    const excluded = preview.subjects.flatMap((s) => {
      if (s.kind !== "project" || !("previous" in s) || !s.previous) return []
      const current = followup(work(s.previous))
      const patch = current?.candidate ?? current?.earlierCandidate
      return patch ? [{ project: s.id, work: patch.work, commit: patch.commit }] : []
    })
    if (excluded.length) preview.excludedTrials = excluded
  }
  return preview
}

export async function execute(
  job: Start,
  // Only the code that runs a series can name one. A job never carries it.
  options: Pick<Options, "signal"> & { admitted?: (p: Progress) => void; series?: Place } = {},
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
    const { input, change, history } = request(job)
    const measured = await verify(input, {
      expect: job.expect,
      allowCommit: job.allowCommit,
      change,
      history,
      signal,
      progress: (p, preview) => {
        if (!id) {
          startRecord(p, change ? undefined : capture(p.id, input, preview!, history), options.series)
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
    env: {
      ...workerEnvironment(),
      // Private staging roots are read at Node startup. The worker starts
      // from the checkout, which may differ from the operator's directory.
      NODE_EXTRA_CA_CERTS: process.env.NODE_EXTRA_CA_CERTS && resolve(process.env.NODE_EXTRA_CA_CERTS),
      ANDROID_HOME: process.env.ANDROID_HOME && resolve(process.env.ANDROID_HOME),
      ANDROID_SDK_ROOT: process.env.ANDROID_SDK_ROOT && resolve(process.env.ANDROID_SDK_ROOT),
      JAVA_HOME: process.env.JAVA_HOME,
      JAVA_HOME_21_X64: process.env.JAVA_HOME_21_X64,
      JAVA_HOME_21_ARM64: process.env.JAVA_HOME_21_ARM64,
      QA_ANDROID_BACKEND: process.env.QA_ANDROID_BACKEND,
      QA_ANDROID_PYTHON: process.env.QA_ANDROID_PYTHON,
    },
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
  const previous = stored.result?.previous
  return {
    progress: stored.progress,
    verified: stored.result ? reopen(stored.result) : undefined,
    previousAvailable: previous ? reportAvailable(previous.id) : undefined,
  }
}
