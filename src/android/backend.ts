import { z } from "zod"
import { guestJsonSource } from "../guest-json.ts"
import { InputError, key } from "../model.ts"
import { readGuestJson } from "../source-registry.ts"
import type { GuestReader } from "./driver.ts"

export type GuestSelection = { environment: string; source: string }
export const guestBinding = z.strictObject({
  environment: key,
  source: key,
  host: z.string().min(1).max(512),
  binding: z.string().regex(/^[0-9a-f]{64}$/),
})
export type GuestBinding = z.infer<typeof guestBinding>
export function bindGuest({ environment, source }: GuestSelection): GuestBinding {
  const { url, binding } = guestJsonSource(environment, source)
  return guestBinding.parse({ environment, source, host: url.host, binding })
}

export function endpoint(pin: GuestBinding) {
  const site = guestJsonSource(pin.environment, pin.source)
  if (site.binding !== pin.binding || site.url.host !== pin.host)
    throw new InputError("The Android test endpoint changed. Review it and register the build again.")
  return site
}

// Only the CLI can opt in. Re-read the pinned source on every request. The
// guest provides no part of the outbound request, including its address.
export function guestReader(pin: GuestBinding): GuestReader {
  return async (signal) => {
    const { profile, source } = endpoint(pin)
    return readGuestJson(profile, source, signal)
  }
}
