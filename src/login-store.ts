import { createRequire } from "node:module"
import { z } from "zod"
import { InputError, type Config } from "./model.ts"

const require = createRequire(import.meta.url)

export const loginFields = z.strictObject({
  username: z.string().trim().min(1).max(320),
  password: z.string().min(1).max(4096),
})
export type Credentials = z.infer<typeof loginFields>
export type LoginBinding = { url: string; account: string; helper: string; version: string }

export function trustedSite(url: string) {
  const site = new URL(url)
  return site.protocol === "https:" || ["localhost", "127.0.0.1", "[::1]"].includes(site.hostname)
}

// Optional native binding. Opening the workbench, browsing the catalog and
// running guest or manual sessions never loads it. Disable in-memory fallback.
function access<T>(
  id: string,
  operation: (entry: {
    getPassword(): string | null
    setPassword(value: string): void
    deleteCredential(): boolean
  }) => T,
): T {
  try {
    const { Entry } = require("@napi-rs/keyring")
    return operation(new Entry("QA Workbench", id, { linux: { store: "secret-service" } }))
  } catch {
    throw new InputError(
      "Cannot access this computer’s credential store. Check the keyring installation and unlock your login keychain.",
    )
  }
}

export const loginStore = {
  read: (id: string) => access(id, (e) => e.getPassword()),
  write: (id: string, value: string) => access(id, (e) => e.setPassword(value)),
  forget: (id: string) => access(id, (e) => e.deleteCredential()),
}

export function inUse(cfg: Config, id: string) {
  return Object.values(cfg.environments).some((env) =>
    Object.values(env.accountInfo ?? {}).some((info) => info.credential === id),
  )
}

export function savedLogin(id: string, binding: LoginBinding): Credentials {
  const value = loginStore.read(id)
  if (!value)
    throw new InputError("The test login is missing on this computer. Replace the credentials in Test setup.")
  try {
    const entry = JSON.parse(value)
    if (trustedSite(binding.url) && Object.entries(binding).every(([key, val]) => entry[key] === val))
      return loginFields.parse(entry.credentials)
  } catch {
    // Never return the value or include native, JSON or validation errors.
  }
  throw new InputError(
    "The site, account or sign-in helper changed. Review it and replace the saved credentials.",
  )
}
