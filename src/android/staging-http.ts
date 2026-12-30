import { request as http, type IncomingMessage } from "node:http"
import { request as https } from "node:https"
import { parseJson } from "../request-json.ts"
import { checkCleanup, checkStaging } from "./staging.ts"
import { deviceOrigin, type StageAssertion, type StageRule, type StagingBinding } from "./staging-spec.ts"

type Headers = Record<string, string>
export type Outbound = { method: "GET" | "POST"; url: URL; headers: Headers; body?: Buffer }
const bad = () => new Error("Unapproved Android staging request.")

async function content(message: IncomingMessage, max: number) {
  const buffers: Buffer[] = []
  let bytes = 0
  for await (const chunk of message) {
    bytes += chunk.length
    if (bytes > max) throw bad()
    buffers.push(chunk)
  }
  if (!message.complete) throw bad()
  return Buffer.concat(buffers)
}

// Re-encode keys and values exactly once. Ambiguous or additional
// parameters are never passed through to the staging endpoint.
function form(text: string, names: string[], exact: boolean) {
  const values = new URLSearchParams(text)
  const keys = [...values.keys()]
  if (new Set(keys).size !== keys.length || keys.some((k) => !names.includes(k)) ||
      (exact && keys.length !== names.length)) throw bad()
  return values.toString()
}

export function routeAt(pin: StagingBinding, index: number, method: string, path: string) {
  const origin = pin.origins[index]
  return pin.policy.routes.findIndex((r) =>
    (r.origin ?? pin.origins[0]) === origin && r.method === method && r.path === path)
}

function address(origin: string, rule: StageRule, query: string) {
  const url = new URL(origin + rule.path)
  if (url.origin !== origin || url.pathname !== rule.path) throw bad()
  url.search = form(query, rule.query, false)
  return url
}

export function routeRequest(pin: StagingBinding, index: number, req: IncomingMessage) {
  const local = deviceOrigin(index)
  const raw = req.url ?? ""
  if (req.headers.host !== new URL(local).host || !raw.startsWith("/") || raw.includes("#") ||
      raw.length > 8192 || req.httpVersion !== "1.1" || req.headers["transfer-encoding"] ||
      req.headers["content-encoding"] || req.headers.upgrade || req.headers.expect) throw bad()
  const at = raw.indexOf("?")
  const path = at < 0 ? raw : raw.slice(0, at)
  const n = routeAt(pin, index, req.method ?? "", path)
  const rule = pin.policy.routes[n]
  if (!rule) throw bad()
  const url = address(pin.origins[index]!, rule, at < 0 ? "" : raw.slice(at + 1))
  return { n, rule, url }
}

export async function outbound(req: IncomingMessage, rule: StageRule, url: URL): Promise<Outbound> {
  const headers: Headers = {}
  if (req.headers.authorization !== undefined) {
    const value = req.headers.authorization
    if (!rule.bearer || !/^Bearer [A-Za-z0-9._~+/-]{1,8192}=*$/.test(value)) throw bad()
    headers.Authorization = value
  }
  const bytes = await content(req, 65536)
  if (rule.body === "none") {
    if (bytes.length) throw bad()
    return { method: rule.method, url, headers }
  }
  const type = rule.body === "json" ? "application/json" : "application/x-www-form-urlencoded"
  if (req.headers["content-type"]?.split(";")[0]?.toLowerCase().trim() !== type) throw bad()
  const text = new TextDecoder("utf-8", { fatal: true }).decode(bytes)
  let body: string
  if (rule.body === "json") {
    const value = parseJson(text)
    if (!value || Array.isArray(value) || typeof value !== "object" ||
        Object.keys(value).length !== rule.fields.length ||
        rule.fields.some((k) => !Object.hasOwn(value, k) ||
          !["string", "boolean", "number"].includes(typeof value[k]) ||
          (typeof value[k] === "number" && !Number.isFinite(value[k])))) throw bad()
    body = JSON.stringify(value)
  } else body = form(text, rule.fields, true)
  headers["Content-Type"] = type
  return { method: "POST", url, headers, body: Buffer.from(body) }
}

// The phone supplies neither a destination nor connection options. Use
// standard TLS verification, no ambient proxy/cookie jar and no auto-follow.
async function sendRequest(pin: StagingBinding, run: string, call: Outbound, signal?: AbortSignal) {
  const { url, method, headers, body } = call
  if (!pin.origins.includes(url.origin) || url.username || url.password) throw bad()
  const timeout = AbortSignal.timeout(12_000)
  const response = await new Promise<IncomingMessage>((resolve, reject) => {
    const send = url.protocol === "https:" ? https : http
    const request = send(url, {
      method, agent: false, signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
      maxHeaderSize: 16384,
      headers: {
        ...headers,
        ...(url.origin === pin.origins[0] && { "X-QA-Run-Id": run }),
        "Accept-Encoding": "identity", Connection: "close",
      },
    }, resolve)
    request.on("error", reject)
    request.on("upgrade", (_res, socket) => { socket.destroy(); reject(bad()) })
    request.end(body)
  })
  const data = await content(response, 2 * 1024 * 1024)
  if (response.headers["content-encoding"] && response.headers["content-encoding"] !== "identity") throw bad()
  return { status: response.statusCode!, headers: response.headers, data }
}

export async function exchange(pin: StagingBinding, run: string, call: Outbound, signal?: AbortSignal) {
  checkStaging(pin)
  return sendRequest(pin, run, call, signal)
}

// A redirect goes back to the app through another registered device port.
// The follow-up has to satisfy the same policy and its own request budget.
export function reply(pin: StagingBinding, call: Outbound, res: Awaited<ReturnType<typeof exchange>>) {
  const headers: Headers = { "Cache-Control": "no-store", Connection: "close" }
  if (res.status >= 200 && res.status <= 299) {
    headers["Content-Type"] = res.headers["content-type"] || "application/octet-stream"
    for (const name of ["content-security-policy", "x-content-type-options", "x-frame-options"]) {
      const field = res.headers[name]
      if (typeof field === "string") headers[name] = field
    }
    return { status: res.status, headers, data: res.data }
  }
  if (![301, 302, 303, 307, 308].includes(res.status) || !res.headers.location) throw bad()
  const dest = new URL(res.headers.location, call.url)
  const index = pin.origins.indexOf(dest.origin)
  const method = [307, 308].includes(res.status) ? call.method : "GET"
  const rule = pin.policy.routes[routeAt(pin, index, method, dest.pathname)]
  if (index < 0 || !rule || dest.username || dest.password || dest.hash ||
      (dest.origin !== call.url.origin && (method === "POST" || call.headers.Authorization))) throw bad()
  const local = address(deviceOrigin(index), rule, dest.search)
  headers.Location = local.href
  return { status: res.status, headers, data: Buffer.alloc(0) }
}

export async function confirmState(pin: StagingBinding, run: string, check: StageAssertion, signal?: AbortSignal) {
  checkStaging(pin)
  return readState(pin, run, check, signal)
}

// These two calls are the only traffic allowed during recovery. The
// run ID, host, paths and assertion all come from the original record.
export async function cleanAndConfirm(pin: StagingBinding, run: string) {
  const { path } = checkCleanup(pin)
  const response = await sendRequest(pin, run, {
    method: "POST", url: new URL(pin.origins[0] + path), headers: {},
  })
  if (response.status < 200 || response.status >= 300) return false
  return readState(pin, run, checkCleanup(pin).verify)
}

async function readState(pin: StagingBinding, run: string, check: StageAssertion, signal?: AbortSignal) {
  const result = await sendRequest(pin, run, {
    method: "GET", url: new URL(pin.origins[0] + check.path), headers: { Accept: "application/json" },
  }, signal)
  if (result.status !== 200 || result.headers["content-type"]?.split(";")[0]?.trim().toLowerCase() !== "application/json")
    throw bad()
  let value = parseJson(new TextDecoder("utf-8", { fatal: true }).decode(result.data))
  for (const key of check.pointer.slice(1).split("/")) {
    if (!value || typeof value !== "object" || !Object.hasOwn(value, key)) return false
    value = value[key]
  }
  return value === check.equals
}
