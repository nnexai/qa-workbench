import { z } from "zod"
import { InputError } from "../model.ts"
import { doctor } from "./driver.ts"
import { smoke } from "./smoke.ts"

// The browser can ask for a check or the bundled sample. It can never name a
// tool, path, APK or host.
const request = z.strictObject({ smoke: z.literal(true).optional() })

export type SetupResult = Awaited<ReturnType<typeof doctor>>
export type SampleResult = Awaited<ReturnType<typeof smoke>>
type Checks = {
  doctor: (signal: AbortSignal) => Promise<SetupResult>
  smoke: (signal: AbortSignal, progress?: (message: string) => void) => Promise<SampleResult>
}

/** One sample at a time on this server. A disconnect stops it, and close waits for its cleanup. */
export function doctorApi(checks: Checks = { doctor, smoke }) {
  let sample: { stop: AbortSignal; done: Promise<SampleResult> } | undefined
  const closing = new AbortController()
  return {
    async post(raw: unknown, signal: AbortSignal, progress?: (message: string) => void): Promise<SetupResult | SampleResult> {
      const input = request.parse(raw)
      const stop = AbortSignal.any([signal, closing.signal])
      if (!input.smoke) return checks.doctor(stop)
      // A cancelled sample may still be removing its phone. A retry waits for that.
      while (sample) {
        if (!sample.stop.aborted) throw new InputError("The sample is already running on this server. Wait for it to finish.")
        await sample.done.catch(() => {})
      }
      stop.throwIfAborted()
      const current = (sample = { stop, done: checks.smoke(stop, progress) })
      try {
        return await current.done
      } finally {
        if (sample === current) sample = undefined
      }
    },
    async close() {
      closing.abort()
      await sample?.done.catch(() => {})
    },
  }
}
