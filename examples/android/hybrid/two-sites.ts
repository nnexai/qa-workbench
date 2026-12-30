// The same synthetic service on two origins, for one journey. The issuer uses
// HTTPS and never sees a run ID. The pair shares one run in memory, so releasing
// it on the primary site also ends the sign-in. See two-sites.md.
import { readFileSync } from "node:fs"
import type { IncomingMessage } from "node:http"
import { deskRoutes, issuer as primary, issuerRoutes, Refused, runId, serve, type Run } from "./server.ts"

// What a --two-sites build of the app sees. The gateway gives the first
// additional origin in the policy the second port.
export const deviceIssuer = "http://127.0.0.1:18767"
const signInPaths = ["/authorize", "/token", "/jwks"]

export async function startPair(tls: { key: string; cert: string }) {
  const run: Run = { released: false }
  let owner: string | undefined
  // Methods and paths only. Queries and forms hold codes.
  const seen = { primary: [] as string[], issuer: [] as string[] }
  const desk = await serve(deskRoutes(), (req, key) => {
    if ((owner ??= runId(req)) !== runId(req)) throw new Refused(409)
    seen.primary.push(key)
    return run
  })
  const alone = (req: IncomingMessage, key: string) => {
    // Nothing from the primary site belongs here, and it has to come first.
    if (["x-qa-run-id", "cookie", "authorization"].some((name) => name in req.headers)) throw new Refused()
    if (!owner) throw new Refused(409)
    seen.issuer.push(key)
    return run
  }
  const signIn = await serve(issuerRoutes(deviceIssuer, { here: desk.origin, app: primary }), alone, 0, tls)
    .catch(async (e: unknown) => { await desk.close(); throw e })
  return {
    primary: desk.origin, issuer: signIn.origin, seen,
    close: async () => { await Promise.all([desk.close(), signIn.close()]) },
  }
}

const file = (name: string) => JSON.parse(readFileSync(new URL(name, import.meta.url), "utf8"))
type Place = { path?: string }

/** The one-site policy and journey, with the sign-in moved to this issuer. */
export function twoSites(issuer: string) {
  const policy = file("policy.json"), journey = file("journey.json")
  const move = (extra: object) => (item: Place) => signInPaths.includes(item.path ?? "") ? { ...item, ...extra } : item
  policy.routes = policy.routes.map(move({ origin: issuer }))
  journey.steps = journey.steps.map(move({ origin: 1 }))
  return { policy, journey }
}

/** The whole grant. The primary site has no permission for sign-in requests. */
export const environment = (pair: { primary: string; issuer: string }) => ({
  url: pair.primary, screenshots: true, agentCommitPaths: ["/reserve", "/release"], commitOrigins: [pair.issuer],
})
