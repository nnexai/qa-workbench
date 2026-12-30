// A synthetic sign-in and reservation service for the hybrid Android sample.
// It keeps everything in memory, one state per X-QA-Run-Id, and logs nothing.
import { createHash, generateKeyPairSync, randomBytes, sign, timingSafeEqual } from "node:crypto"
import { once } from "node:events"
import { readFileSync } from "node:fs"
import { createServer, type IncomingMessage, type RequestListener } from "node:http"
import { createServer as createSecureServer } from "node:https"
import { parseArgs } from "node:util"

// What the app sees through the Workbench gateway, whatever port this runs on.
export const issuer = "http://127.0.0.1:18766"
export const client = "quiet-hours-android"
const callback = issuer + "/callback"
const scope = "openid reserve"
const space = { item: "window-desk", name: "Window desk", when: "Friday, 09:00 to 11:00" }
const maxRuns = 200
const codeLife = 60_000
const tokenLife = 300_000

type Pending = { state: string; nonce: string; challenge: string }
export type Run = {
  released: boolean
  pending?: Pending
  code?: Pending & { value: string; until: number }
  token?: { value: string; until: number }
  reservation?: string
}
type Reply = { status?: number; type?: string; body?: string; headers?: Record<string, string> }
type Call = { run: Run; query: Map<string, string>; body: Map<string, unknown>; bearer?: string }
export type Route = { query?: string[]; form?: string[]; json?: string[]; bearer?: true; handle: (call: Call) => Reply }

export class Refused extends Error {
  status: number
  constructor(status = 400) {
    super("Refused.")
    this.status = status
  }
}
const secret = () => randomBytes(32).toString("base64url")
const sha256 = (text: string, as: "base64" | "base64url") => createHash("sha256").update(text).digest(as)
const same = (a: string, b: string) => timingSafeEqual(createHash("sha256").update(a).digest(), createHash("sha256").update(b).digest())
const json = (value: unknown): Reply => ({ type: "application/json", body: JSON.stringify(value) })

// Each page is one self-contained document. Its policy names the exact inline
// style and script, so nothing else can run there and nothing else is loaded.
const asset = (name: string) => readFileSync(new URL("web/" + name, import.meta.url), "utf8")
const style = asset("style.css")
function page(name: string, script = "", forms = "'self'"): Reply {
  const allow = ["default-src 'none'", "img-src data:", "connect-src 'self'", "form-action " + forms, "base-uri 'none'",
    "frame-ancestors 'none'", "style-src 'sha256-" + sha256(style, "base64") + "'",
    "script-src " + (script ? "'sha256-" + sha256(script, "base64") + "'" : "'none'")]
  return {
    type: "text/html; charset=utf-8",
    body: asset(name).replace("{{style}}", () => style).replace("{{script}}", () => script),
    headers: { "Content-Security-Policy": allow.join("; ") },
  }
}

/**
 * The sign-in half. A separate issuer passes its own name as the app sees it,
 * and the primary site's address here and in the app. The answer goes nowhere else.
 */
export function issuerRoutes(name = issuer, primary?: { here: string; app: string }): Record<string, Route> {
  const { privateKey, publicKey } = generateKeyPairSync("rsa", { modulusLength: 2048 })
  const kid = randomBytes(8).toString("hex")
  const { n, e } = publicKey.export({ format: "jwk" })
  const jwks = json({ keys: [{ kty: "RSA", use: "sig", alg: "RS256", kid, n, e }] })
  // Browsers apply form-action to the redirect after the form as well.
  const consent = page("authorize.html", "", primary && "'self' " + primary.app)

  function identity(nonce: string) {
    const now = Math.floor(Date.now() / 1000)
    const part = (value: unknown) => Buffer.from(JSON.stringify(value)).toString("base64url")
    const signed = part({ alg: "RS256", typ: "JWT", kid }) + "." +
      part({ iss: name, aud: client, sub: "sample-user", name: "Sam Sample", iat: now, exp: now + tokenLife / 1000, nonce })
    return signed + "." + sign("sha256", Buffer.from(signed), privateKey).toString("base64url")
  }

  return {
    "GET /authorize": {
      query: ["response_type", "client_id", "redirect_uri", "scope", "state", "nonce", "code_challenge", "code_challenge_method"],
      handle({ run, query }) {
        const at = (name: string) => query.get(name) ?? ""
        const token = /^[A-Za-z0-9_-]{43}$/
        if (at("response_type") !== "code" || at("client_id") !== client || at("redirect_uri") !== callback ||
            at("scope") !== scope || at("code_challenge_method") !== "S256" ||
            ![at("state"), at("nonce"), at("code_challenge")].every((v) => token.test(v))) throw new Refused()
        run.pending = { state: at("state"), nonce: at("nonce"), challenge: at("code_challenge") }
        return consent
      },
    },
    "POST /authorize": {
      form: ["decision"],
      handle({ run, body }) {
        const { pending } = run
        const decision = body.get("decision")
        if (!pending || (decision !== "allow" && decision !== "deny")) throw new Refused()
        delete run.pending
        const answer = new URLSearchParams({ state: pending.state })
        if (decision === "allow") {
          run.code = { ...pending, value: secret(), until: Date.now() + codeLife }
          answer.set("code", run.code.value)
        } else answer.set("error", "access_denied")
        return { status: 303, headers: { Location: (primary?.here ?? "") + "/callback?" + answer } }
      },
    },
    "GET /jwks": { handle: () => jwks },
    "POST /token": {
      form: ["grant_type", "client_id", "redirect_uri", "code", "code_verifier"],
      handle({ run, body }) {
        const at = (name: string) => String(body.get(name))
        const { code } = run
        // One attempt per code, including a failed one.
        delete run.code
        if (!code || code.until < Date.now() || !same(code.value, at("code")) || at("grant_type") !== "authorization_code" ||
            at("client_id") !== client || at("redirect_uri") !== callback ||
            !/^[A-Za-z0-9._~-]{43,128}$/.test(at("code_verifier")) ||
            !same(code.challenge, sha256(at("code_verifier"), "base64url"))) throw new Refused()
        run.token = { value: secret(), until: Date.now() + tokenLife }
        return json({ access_token: run.token.value, token_type: "Bearer", expires_in: tokenLife / 1000, scope, id_token: identity(code.nonce) })
      },
    },
  }
}

export function deskRoutes(deskTaken = false): Record<string, Route> {
  const catalog = page("catalog.html", asset("catalog.js"))
  const finishing = page("callback.html")
  return {
    "GET /catalog": { handle: () => catalog },
    "GET /callback": { query: ["code", "state", "error"], handle: () => finishing },
    "POST /reserve": {
      json: ["item"], bearer: true,
      handle({ run, body }) {
        if (body.get("item") !== space.item) throw new Refused()
        if (deskTaken) return { ...json({ error: "desk_taken" }), status: 409 }
        run.reservation ??= secret()
        return json({ reservation: run.reservation })
      },
    },
    "GET /reservation": {
      bearer: true,
      handle({ run }) {
        if (!run.reservation) throw new Refused(404)
        return json({ reservation: run.reservation, ...space })
      },
    },
    // Only Workbench calls these two. They are not in the app's policy.
    "GET /state": {
      handle: ({ run }) => json({
        reservations: run.reservation ? 1 : 0,
        clean: !run.pending && !run.code && !run.token && !run.reservation,
      }),
    },
    "POST /release": {
      handle({ run }) {
        for (const name of ["pending", "code", "token", "reservation"] as const) delete run[name]
        run.released = true
        return json({ released: true })
      },
    },
  }
}

function exact<T>(entries: [string, T][], names: string[]) {
  const values = new Map(entries)
  if (values.size !== entries.length || entries.some(([name]) => !names.includes(name))) throw new Refused()
  return values
}

async function payload(req: IncomingMessage, route: Route) {
  const chunks: Buffer[] = []
  let size = 0
  for await (const chunk of req) {
    if ((size += chunk.length) > 8192) throw new Refused(413)
    chunks.push(chunk)
  }
  const text = Buffer.concat(chunks).toString("utf8")
  const names = route.form ?? route.json
  if (!names) {
    if (text) throw new Refused()
    return new Map<string, unknown>()
  }
  const type = req.headers["content-type"]?.split(";")[0]?.trim().toLowerCase()
  if (type !== (route.form ? "application/x-www-form-urlencoded" : "application/json")) throw new Refused(415)
  let values: [string, unknown][]
  if (route.form) values = [...new URLSearchParams(text)]
  else {
    try {
      values = Object.entries(JSON.parse(text) ?? {})
    } catch { throw new Refused() }
  }
  const body = exact(values, names)
  if (body.size !== names.length) throw new Refused()
  return body
}

export function runId(req: IncomingMessage) {
  const id = req.headers["x-qa-run-id"]
  if (typeof id !== "string" || !/^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(id)) throw new Refused()
  return id
}

/** Start on 127.0.0.1. Port 0 picks a free one. */
export async function start(port = 0, { deskTaken = false } = {}) {
  const runs = new Map<string, Run>()
  return serve({ ...issuerRoutes(), ...deskRoutes(deskTaken) }, (req, key) => {
    const id = runId(req)
    let run = runs.get(id)
    if (!run) {
      run = { released: false }
      // Reading the state of an unknown run remembers nothing.
      if (key !== "GET /state") {
        if (runs.size >= maxRuns) runs.delete(runs.keys().next().value!)
        runs.set(id, run)
      }
    }
    return run
  }, port)
}

/** Serve these routes only. `find` picks the run a request belongs to, or refuses it. */
export async function serve(
  table: Record<string, Route>, find: (req: IncomingMessage, key: string) => Run,
  port = 0, tls?: { key: string; cert: string },
) {
  let hosts: string[] = []

  async function answer(req: IncomingMessage): Promise<Reply> {
    if (!hosts.includes(req.headers.host ?? "")) throw new Refused(421)
    const url = new URL(req.url ?? "", issuer)
    const key = req.method + " " + url.pathname
    const route = Object.hasOwn(table, key) ? table[key]! : undefined
    if (!route) throw new Refused(404)
    const query = exact([...url.searchParams], route.query ?? [])
    const body = await payload(req, route)
    const run = find(req, key)
    // A late request cannot bring back what cleanup released.
    if (run.released && key !== "GET /state" && key !== "POST /release") throw new Refused(409)
    if (route.bearer) {
      const sent = /^Bearer (.+)$/.exec(req.headers.authorization ?? "")?.[1]
      if (!sent || !run.token || run.token.until < Date.now() || !same(run.token.value, sent)) throw new Refused(401)
    }
    return route.handle({ run, query, body })
  }

  const listener: RequestListener = (req, res) => {
    answer(req).catch((e: unknown): Reply => ({ ...json({ error: "refused" }), status: e instanceof Refused ? e.status : 500 }))
      .then(({ status = 200, type, body = "", headers }) => {
        res.writeHead(status, {
          "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff", "Referrer-Policy": "no-referrer",
          ...(type && { "Content-Type": type }), ...headers,
        })
        res.end(body)
      })
  }
  const server = tls ? createSecureServer(tls, listener) : createServer(listener)
  server.listen(port, "127.0.0.1")
  await once(server, "listening")
  const address = server.address()
  if (!address || typeof address === "string") throw new Error("No local port.")
  hosts = ["127.0.0.1:" + address.port, "localhost:" + address.port]
  return {
    origin: (tls ? "https" : "http") + "://127.0.0.1:" + address.port,
    async close() {
      server.close()
      server.closeAllConnections()
      if (server.listening) await once(server, "close")
    },
  }
}

if (import.meta.main) {
  const { values } = parseArgs({ options: { port: { type: "string", default: "0" }, "desk-taken": { type: "boolean" } } })
  const port = Number(values.port)
  if (!/^\d+$/.test(values.port) || port > 65535) throw new Error("Use --port with a number from 0 to 65535.")
  const service = await start(port, { deskTaken: values["desk-taken"] })
  console.log(service.origin)
  for (const signal of ["SIGINT", "SIGTERM"] as const) process.once(signal, () => void service.close())
}
