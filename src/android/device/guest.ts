// Fixed control words only. Even a compromised guest cannot nominate a
// route, add request data, or choose how its response is authenticated.
export type GuestDelivery = { requests: number; delivered: number; bytes: number }
export type GuestReader = (signal: AbortSignal) => Promise<Buffer>

export function guestPipe(read: GuestReader, write: (line: string) => void, fail: (reason: string) => void) {
  const proof: GuestDelivery = { requests: 0, delivered: 0, bytes: 0 }
  let pending: { controller: AbortController; timer: NodeJS.Timeout; bytes: number } | undefined
  let closed = false

  function close() {
    closed = true
    if (pending) {
      clearTimeout(pending.timer)
      pending.controller.abort()
    }
  }

  function stop(reason: string) {
    if (closed) return
    close()
    fail(reason)
  }

  async function send() {
    const current = {
      controller: new AbortController(),
      timer: setTimeout(() => stop("The Android JSON read exceeded ten seconds."), 10_000),
      bytes: 0,
    }
    pending = current
    proof.requests++
    try {
      const body = await read(current.controller.signal)
      if (closed || pending !== current) return
      if (!Buffer.isBuffer(body) || !body.length || body.length > 256 * 1024) throw new Error()
      JSON.parse(new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(body))
      clearTimeout(current.timer)
      current.timer = setTimeout(() => stop("The Android phone did not confirm delivery."), 7000)
      current.bytes = body.length
      write(body.toString("base64") + "\n")
    } catch {
      stop("Could not read the approved Android endpoint as UTF-8 JSON of at most 256 KiB.")
    }
  }

  function event(kind: unknown) {
    if (closed) return
    if (kind === "get" && !pending) {
      if (proof.requests >= 8) stop("The Android app exceeded eight JSON reads.")
      else void send()
    } else if (kind === "sent" && pending?.bytes) {
      clearTimeout(pending.timer)
      proof.delivered++
      proof.bytes += pending.bytes
      pending = undefined
    } else {
      stop("The private Android JSON exchange did not complete.")
    }
  }

  function finish() {
    close()
    if (pending) return "The private Android JSON response was not delivered."
    if (!proof.delivered) return "The app did not read the private Android JSON endpoint. " +
      "Use http://127.0.0.1:18765/qa-data even when Android reports it is offline."
  }

  return { proof, event, close, finish }
}
