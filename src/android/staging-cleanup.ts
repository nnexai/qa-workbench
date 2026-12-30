import { createHash } from "node:crypto"
import { existsSync, readdirSync, rmSync } from "node:fs"
import { join } from "node:path"
import { z } from "zod"
import { dataDir, read, withLocalEdit, write } from "../local.ts"
import { InputError } from "../model.ts"
import { checkStaging } from "./staging.ts"
import { confirmState, exchange } from "./staging-http.ts"
import { stagingBinding, type StagingBinding } from "./staging-spec.ts"

const dir = join(dataDir, "android", "cleanup")
const pending = z.strictObject({ run: z.uuidv4(), pin: stagingBinding, pid: z.int().nonnegative() })
const file = (id: string) => join(dir, z.uuidv4().parse(id) + ".json")

// Record the obligation before the first request. A hard shutdown may
// prevent finally from running. Recovery is explicit and never replays the
// journey or the state-changing step.
export function oweCleanup(pin: StagingBinding, run: string) {
  write(file(run), { run, pin, pid: process.pid })
}

export async function release(pin: StagingBinding, run: string) {
  const cleanup = pin.policy.cleanup!
  try {
    // Cancellation stops the phone, not this bounded finalizer. The
    // endpoint must be idempotent and scope its work to this run ID.
    const response = await exchange(pin, run, {
      method: "POST", url: new URL(pin.origins[0] + cleanup.path), headers: {},
    })
    if (response.status < 200 || response.status >= 300 || !await confirmState(pin, run, cleanup.verify))
      throw new Error()
    rmSync(file(run))
    return true
  } catch {
    // If even this write fails the earlier record is still recoverable
    // once the owner process exits.
    try { write(file(run), { run, pin, pid: 0 }) } catch { /* keep original */ }
    return false
  }
}

function inspect(run: string) {
  const path = file(run)
  if (!existsSync(path)) throw new InputError("There is no outstanding cleanup for this Android run.")
  const data = pending.parse(read(path))
  if (data.run !== run || !data.pin.policy.cleanup) throw new InputError("Invalid pending Android cleanup.")
  let busy = !!data.pid
  if (busy) {
    try { process.kill(data.pid, 0) } catch (e) { busy = (e as NodeJS.ErrnoException).code !== "ESRCH" }
  }
  return { ...data, busy }
}

export function pendingCleanups() {
  const outstanding = []
  if (existsSync(dir)) for (const name of readdirSync(dir).sort()) {
    const id = name.slice(0, -5)
    if (!name.endsWith(".json") || !z.uuidv4().safeParse(id).success) continue
    try {
      const { pin, busy } = inspect(id)
      outstanding.push({ run: id, environment: pin.environment, busy })
    } catch { outstanding.push({ run: id, unreadable: true }) }
  }
  return { outstanding }
}

export function cleanupPlan(run: string) {
  const { pin, busy } = inspect(run)
  if (busy) throw new InputError("The Android job or its cleanup is still running.")
  checkStaging(pin)
  return {
    run, environment: pin.environment, origin: pin.origins[0], cleanup: pin.policy.cleanup!,
    stamp: createHash("sha256").update(JSON.stringify(["qa.android.cleanup/v1", run, pin])).digest("hex"),
  }
}

export async function retryCleanup(run: string, stamp: string) {
  const pin = withLocalEdit(file(run), "this Android cleanup", () => {
    const plan = cleanupPlan(run)
    if (stamp !== plan.stamp) throw new InputError("Review this cleanup again before submitting.")
    const { pin } = inspect(run)
    oweCleanup(pin, run)
    return pin
  })
  if (!await release(pin, run)) throw new InputError("Cleanup could not be confirmed. The recovery record was kept.")
  return { run, cleanup: "verified", originalReport: "unchanged" }
}
