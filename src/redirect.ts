import { randomUUID } from "node:crypto"
import { existsSync, rmSync } from "node:fs"
import { join } from "node:path"
import { setTimeout as delay } from "node:timers/promises"
import { getRun, read, runPath, write } from "./local.ts"
import { InputError } from "./model.ts"

export function pendingOrigin(id: string): { origin: string; nonce: string; until: number } | undefined {
  const path = join(runPath(id), "pending.json")
  if (!existsSync(path)) return
  const item = read(path)
  return item.until > Date.now() ? item : undefined
}
export function allowOrigin(id: string, origin: string) {
  const pending = pendingOrigin(id)
  if (!pending || pending.origin !== origin || getRun(id).verdict !== "running")
    throw new InputError("There is no matching pending redirect.")
  write(join(runPath(id), "approval.json"), pending)
}
export async function waitForOrigin(
  id: string,
  origin: string,
  signal: AbortSignal,
  notify: (message: string) => void,
) {
  const dir = runPath(id),
    pending = join(dir, "pending.json"),
    reply = join(dir, "approval.json")
  if (existsSync(pending)) return false
  const nonce = randomUUID(),
    until = Date.now() + 60000
  write(pending, { origin, nonce, until })
  notify(
    `Paused for a redirect to ${origin}. Verify the host, then use qa allow-origin ${id} ${origin} within 60 seconds.`,
  )
  try {
    while (!signal.aborted && Date.now() < until) {
      if (existsSync(reply) && read(reply).nonce === nonce) {
        notify(`Allowed ${origin} for this run only.`)
        return true
      }
      await delay(250)
    }
    notify("Redirect was not approved. The browser request was blocked.")
    return false
  } finally {
    rmSync(pending, { force: true })
    rmSync(reply, { force: true })
  }
}
