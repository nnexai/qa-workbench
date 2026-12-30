import { randomUUID } from "node:crypto"
import { mkdtempSync, rmSync } from "node:fs"
import { createServer, type IncomingMessage, type ServerResponse } from "node:http"
import { join } from "node:path"
import { InputError } from "../model.ts"
import type { JourneyResult } from "./driver.ts"
import { checkStaging } from "./staging.ts"
import { confirmState, exchange, outbound, reply, routeRequest } from "./staging-http.ts"
import { oweCleanup, release } from "./staging-cleanup.ts"
import { completeTraffic, type StageProof, type StagingBinding } from "./staging-spec.ts"

export type DeviceGateway = { directory: string; ports: number; screenshots: boolean }

// One UNIX socket per reviewed origin. No listener on a host TCP port,
// host ADB, general-purpose proxy, external DNS or route from the emulator.
export async function stagedJourney(
  pin: StagingBinding,
  allowCommit: boolean,
  launch: (gateway: DeviceGateway) => Promise<JourneyResult>,
  progress: (text: string) => void,
  signal?: AbortSignal,
): Promise<JourneyResult> {
  checkStaging(pin)
  if (pin.requiresCommit && !allowCommit) throw new InputError("Review and approve the Android staging changes.")
  const { policy } = pin
  const run = randomUUID()
  const staging: StageProof = {
    ...pin, run, blocked: 0, errors: 0,
    traffic: policy.routes.map(() => ({ received: 0, delivered: 0 })),
    verification: policy.verify ? "not run" : "not requested",
    cleanup: policy.cleanup ? "not needed" : "not requested",
  }
  const inFlight = new Set<Promise<void>>()
  let started = false, closed = false, requests = 0, bytes = 0
  async function handle(index: number, req: IncomingMessage, res: ServerResponse) {
    let sending = false
    try {
      if (closed || signal?.aborted || ++requests > 128 || inFlight.size >= 8) throw new Error()
      const { n, rule, url } = routeRequest(pin, index, req)
      const call = await outbound(req, rule, url)
      const row = staging.traffic[n]!
      if (closed || signal?.aborted || row.received >= rule.limit) throw new Error()
      sending = true
      if (!started && policy.cleanup) {
        oweCleanup(pin, run)
        staging.cleanup = "pending"
      }
      started = true
      row.received++
      const result = reply(pin, call, await exchange(pin, run, call))
      bytes += result.data.length
      if (bytes > 16 * 1024 * 1024) throw new Error()
      if (res.destroyed) throw new Error()
      res.writeHead(result.status, result.headers)
      await new Promise<void>((resolve, reject) => {
        res.once("finish", resolve)
        res.once("close", () => { if (!res.writableFinished) reject(new Error()) })
        res.end(result.data)
      })
      row.delivered++
    } catch {
      if (sending) staging.errors++
      else staging.blocked++
      if (!res.headersSent && !res.destroyed) {
        res.writeHead(sending ? 502 : 403, { Connection: "close" })
        res.end()
      } else res.destroy()
    }
  }

  const servers = pin.origins.map((_origin, index) => {
    const server = createServer({ maxHeaderSize: 16384, requestTimeout: 10000, headersTimeout: 8000 }, (req, res) => {
      const flight = handle(index, req, res)
      inFlight.add(flight)
      void flight.finally(() => inFlight.delete(flight))
    })
    server.maxConnections = 12
    server.maxRequestsPerSocket = 1
    server.setTimeout(15000, (socket) => socket.destroy())
    server.on("clientError", (_error, socket) => { staging.blocked++; socket.destroy() })
    server.on("connect", (_req, socket) => { staging.blocked++; socket.destroy() })
    server.on("upgrade", (_req, socket) => { staging.blocked++; socket.destroy() })
    return server
  })

  // Keep the socket paths short even on a workstation with a deep TMPDIR.
  const directory = mkdtempSync("/tmp/qa-stage-")
  let result: JourneyResult = { observations: [], error: "Could not start the private Android staging gateway." }
  try {
    for (const [i, server] of servers.entries()) {
      await new Promise<void>((resolve, reject) => {
        server.once("error", reject)
        server.listen(join(directory, String(i)), () => resolve())
      })
    }
    signal?.throwIfAborted()
    result = await launch({ directory, ports: servers.length, screenshots: policy.screenshots })
  } catch {
    if (signal?.aborted) result.error = "Android journey cancelled."
  } finally {
    closed = true
    try {
      for (const server of servers) {
        server.close()
        server.closeAllConnections()
      }
      // Drain bounded upstream calls before cleanup. An aborted client
      // does not mean that the staging server stopped processing a POST.
      await Promise.allSettled(inFlight)
      if (!signal?.aborted && !result.error && result.observations.length &&
          result.observations.every((o) => o.status === "pass") && completeTraffic(staging) && policy.verify) {
        try {
          progress("Checking the staging result on the backend")
          staging.verification = await confirmState(pin, run, policy.verify, signal) ? "matched" : "mismatch"
        } catch { staging.verification = "unavailable" }
      }
    } finally {
      if (staging.cleanup === "pending") {
        try { progress("Releasing this run’s test data and checking the result") } catch { /* still release */ }
        staging.cleanup = await release(pin, run) ? "verified" : "unconfirmed"
      }
      rmSync(directory, { recursive: true, force: true })
    }
  }
  return { ...result, staging }
}
