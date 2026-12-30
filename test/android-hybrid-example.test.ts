import "./support.ts"
import assert from "node:assert/strict"
import { createHash, createPublicKey, randomBytes, randomUUID, verify as verifySignature } from "node:crypto"
import { readFileSync } from "node:fs"
import { request } from "node:http"
import { join } from "node:path"
import { test, type TestContext } from "node:test"
import { bindStaging } from "../src/android/staging.ts"
import { pendingCleanups } from "../src/android/staging-cleanup.ts"
import { stagedJourney, type DeviceGateway } from "../src/android/staging-run.ts"
import { completeTraffic } from "../src/android/staging-spec.ts"
import { journeySchema } from "../src/android/spec.ts"
import { launch } from "../src/browser.ts"
import { init, saveConfig } from "../src/local.ts"
import { configSchema } from "../src/model.ts"
import { client, issuer, start } from "../examples/android/hybrid/server.ts"

init()
const folder = new URL("../examples/android/hybrid/", import.meta.url)
const text = (name: string) => readFileSync(new URL(name, folder), "utf8")
const journey = JSON.parse(text("journey.json"))
const policy = JSON.parse(text("policy.json"))
const secret = () => randomBytes(32).toString("base64url")
const s256 = (value: string) => createHash("sha256").update(value).digest("base64url")
const passed = { observations: [{ index: 0, title: "Complete", status: "pass" as const, reason: "Done." }] }

async function sandbox(t: TestContext) {
  const service = await start(0)
  t.after(() => service.close())
  saveConfig(configSchema.parse({ environments: { hybrid: {
    url: service.origin, screenshots: true, agentCommitPaths: ["/authorize", "/token", "/reserve", "/release"],
  } } }))
  return { ...service, pin: bindStaging({ environment: "hybrid", staging: policy }) }
}

type Send = (method: string, path: string, options?: { form?: Record<string, string>; json?: unknown; token?: string }) =>
  Promise<{ status: number; location?: string; body: string }>
function sender(target: { socketPath: string } | { port: string }, headers: Record<string, string>): Send {
  return (method, path, { form, json, token } = {}) => new Promise((resolve, reject) => {
    const body = form ? new URLSearchParams(form).toString() : json === undefined ? undefined : JSON.stringify(json)
    const call = request({ ...target, host: "127.0.0.1", method, path, agent: false, headers: {
      ...headers,
      ...(token && { Authorization: "Bearer " + token }),
      ...(body !== undefined && {
        "Content-Type": form ? "application/x-www-form-urlencoded" : "application/json",
        "Content-Length": Buffer.byteLength(body),
      }),
    } }, (res) => {
      let data = ""
      res.on("data", (chunk) => { data += chunk })
      res.on("end", () => resolve({ status: res.statusCode!, location: res.headers.location, body: data }))
    })
    call.on("error", reject)
    call.end(body)
  })
}
const phone = (gate: DeviceGateway) =>
  sender({ socketPath: join(gate.directory, "0") }, { Host: "127.0.0.1:18766" })
const direct = (origin: string, run = randomUUID() as string) =>
  sender({ port: new URL(origin).port }, { "X-QA-Run-Id": run })

// The same requests as SignIn.java, in the same order.
async function signIn(send: Send, { verifier, decision = "allow" }: { verifier?: string; decision?: string } = {}) {
  const state = secret(), nonce = secret(), own = secret()
  const query = new URLSearchParams({
    response_type: "code", client_id: client, redirect_uri: issuer + "/callback", scope: "openid reserve",
    state, nonce, code_challenge: s256(own), code_challenge_method: "S256",
  })
  assert.equal((await send("GET", "/authorize?" + query)).status, 200)
  const consent = await send("POST", "/authorize", { form: { decision } })
  assert.equal(consent.status, 303)
  const answer = new URL(consent.location!, issuer)
  assert.equal(answer.origin + answer.pathname, issuer + "/callback")
  assert.equal(answer.searchParams.get("state"), state)
  assert.equal((await send("GET", answer.pathname + answer.search)).status, 200)
  const form = {
    grant_type: "authorization_code", client_id: client, redirect_uri: issuer + "/callback",
    code: answer.searchParams.get("code") ?? "", code_verifier: verifier ?? own,
  }
  return { answer, form, nonce, exchange: () => send("POST", "/token", { form }) }
}

test("the hybrid sample signs in, reserves and is cleaned up through its reviewed policy", async (t) => {
  const { pin } = await sandbox(t)
  assert.equal(pin.requiresCommit, true)
  const secrets: string[] = []
  const result = await stagedJourney(pin, true, async (gate) => {
    const send = phone(gate)
    assert.equal((await send("GET", "/catalog")).status, 200)
    const { form, nonce, exchange } = await signIn(send)
    const tokens = JSON.parse((await exchange()).body)
    const [head, claims, signature] = tokens.id_token.split(".")
    const { keys: [jwk] } = JSON.parse((await send("GET", "/jwks")).body)
    const read = (part: string) => JSON.parse(Buffer.from(part, "base64url").toString())
    assert.deepEqual([read(head).alg, read(head).kid], ["RS256", jwk.kid])
    assert.ok(verifySignature("sha256", Buffer.from(head + "." + claims), createPublicKey({ key: jwk, format: "jwk" }),
      Buffer.from(signature, "base64url")))
    const { iss, aud, nonce: returned, name, exp, iat } = read(claims)
    assert.deepEqual([iss, aud, returned, name, exp - iat], [issuer, client, nonce, "Sam Sample", 300])
    assert.equal((await send("GET", "/catalog")).status, 200)
    const token = tokens.access_token
    const { reservation } = JSON.parse((await send("POST", "/reserve", { json: { item: "window-desk" }, token })).body)
    const confirmed = JSON.parse((await send("GET", "/reservation", { token })).body)
    assert.equal(confirmed.reservation, reservation)
    assert.equal(confirmed.name, "Window desk")
    secrets.push(form.code, form.code_verifier, token, reservation)
    return passed
  }, () => {})
  const proof = result.staging!
  assert.equal(completeTraffic(proof), true)
  assert.deepEqual([proof.verification, proof.cleanup], ["matched", "verified"])
  for (const value of secrets) assert.equal(JSON.stringify(result).includes(value), false)
})

test("a journey that fails after reserving still releases its own run only", async (t) => {
  const { origin, pin } = await sandbox(t)
  const other = direct(origin)
  const { exchange } = await signIn(other)
  const token = JSON.parse((await exchange()).body).access_token
  await other("POST", "/reserve", { json: { item: "window-desk" }, token })
  const result = await stagedJourney(pin, true, async (gate) => {
    const send = phone(gate)
    const mine = JSON.parse((await (await signIn(send)).exchange()).body).access_token
    assert.equal((await send("POST", "/reserve", { json: { item: "window-desk" }, token: mine })).status, 200)
    // The app has no way to read the state or release anything itself.
    assert.equal((await send("GET", "/state")).status, 403)
    assert.equal((await send("POST", "/release")).status, 403)
    return { observations: [{ index: 0, title: "Stopped", status: "fail" as const, reason: "Missing." }] }
  }, () => {})
  assert.deepEqual([result.staging!.verification, result.staging!.cleanup], ["not run", "verified"])
  assert.deepEqual(pendingCleanups().outstanding, [])
  assert.deepEqual(JSON.parse((await other("GET", "/state")).body), { reservations: 1, clean: false })
})

test("the sandbox refuses reused codes, a wrong verifier, foreign tokens and work after cleanup", async (t) => {
  const { origin } = await sandbox(t)
  const one = direct(origin)
  const wrong = await signIn(one, { verifier: secret() })
  assert.equal((await wrong.exchange()).status, 400)
  const right = await signIn(one)
  const token = JSON.parse((await right.exchange()).body).access_token
  assert.equal((await right.exchange()).status, 400)
  const item = { json: { item: "window-desk" } }
  assert.equal((await one("POST", "/reserve", item)).status, 401)
  assert.equal((await direct(origin)("POST", "/reserve", { ...item, token })).status, 401)
  assert.equal((await one("POST", "/reserve", { json: { item: "window-desk", extra: 1 }, token })).status, 400)
  const first = await one("POST", "/reserve", { ...item, token })
  assert.equal((await one("POST", "/reserve", { ...item, token })).body, first.body)
  for (let i = 0; i < 2; i++) assert.equal((await one("POST", "/release")).status, 200)
  assert.deepEqual(JSON.parse((await one("GET", "/state")).body), { reservations: 0, clean: true })
  assert.equal((await one("POST", "/reserve", { ...item, token })).status, 409)

  const declined = await signIn(direct(origin), { decision: "deny" })
  assert.deepEqual([...declined.answer.searchParams.keys()].sort(), ["error", "state"])
  assert.equal((await sender({ port: new URL(origin).port }, {})("GET", "/catalog")).status, 400)
  assert.equal((await one("GET", "/catalog?extra=1")).status, 400)
  assert.equal((await one("GET", "/web/catalog.js")).status, 404)
})

test("the hybrid journey uses labels and IDs that the app and its pages have", () => {
  const web = journey.steps.filter((s: { action: string }) => s.action.startsWith("web"))
  const native = journey.steps.filter((s: { action: string }) => !s.action.startsWith("web"))
  assert.ok(journeySchema.safeParse({ ...journey, steps: native }).success)
  assert.equal(journey.steps.at(-1).label, "Reservation confirmed")
  const ids = text("res/values/ids.xml")
  for (const { id } of native) if (id) assert.ok(ids.includes('"' + id + '"'), id)
  const pages: Record<string, string> = { "/catalog": text("web/catalog.html"), "/authorize": text("web/authorize.html") }
  for (const { id, path } of web) assert.ok(pages[path]!.includes('id="' + id + '"'), id)
})

test("the pages work in a browser with only the app's message channel", async (t) => {
  const { origin } = await sandbox(t)
  const browser = await launch()
  t.after(() => browser.close())
  const context = await browser.newContext({
    viewport: { width: 360, height: 620 }, extraHTTPHeaders: { "X-QA-Run-Id": randomUUID() },
  })
  const page = await context.newPage()
  const problems: string[] = [], seen: string[] = []
  page.on("console", (message) => { if (message.type() === "error") problems.push(message.text()) })
  page.on("pageerror", (error) => problems.push(error.message))
  page.on("request", (call) => seen.push(call.method() + " " + new URL(call.url()).pathname))
  // Stands in for Bridge.java. A native message has no source window.
  const connect = (data: string) => page.evaluate((data) => {
    const { port1, port2 } = new MessageChannel()
    const got: string[] = []
    Object.assign(window, { native: port1, got })
    port1.onmessage = (event) => got.push(event.data)
    window.dispatchEvent(new MessageEvent("message", { data, ports: [port2] }))
  }, data)
  const heard = async (type: string) => {
    const message = await page.waitForFunction((type) =>
      (window as unknown as { got: string[] }).got.find((s) => JSON.parse(s).type === type), type)
    return JSON.parse(String(await message.jsonValue()))
  }
  const check = async (id: string) => {
    for (const step of journey.steps) if (step.id === id && step.path)
      assert.equal((await page.locator("#" + id).innerText()).trim(), step.label)
  }

  await page.goto(origin + "/catalog")
  await page.evaluate(() => window.postMessage("member", "*", [new MessageChannel().port2]))
  assert.equal(await page.locator("#reserve").isVisible(), false)
  await connect("guest")
  await check("space-name")
  await check("sign-in")
  if (process.env.QA_HYBRID_SHOTS) await page.screenshot({ path: join(process.env.QA_HYBRID_SHOTS, "catalog.png") })
  await page.click("#sign-in")
  await heard("sign-in")

  const verifier = secret(), state = secret()
  await page.goto(origin + "/authorize?" + new URLSearchParams({
    response_type: "code", client_id: client, redirect_uri: issuer + "/callback", scope: "openid reserve",
    state, nonce: secret(), code_challenge: s256(verifier), code_challenge_method: "S256",
  }))
  await check("consent-title")
  await check("allow")
  if (process.env.QA_HYBRID_SHOTS) await page.screenshot({ path: join(process.env.QA_HYBRID_SHOTS, "authorize.png") })
  await page.click("#allow")
  await page.waitForURL("**/callback?*")
  const answer = new URL(page.url()).searchParams
  assert.equal(answer.get("state"), state)
  const reply = await context.request.post(origin + "/token", { form: {
    grant_type: "authorization_code", client_id: client, redirect_uri: issuer + "/callback",
    code: answer.get("code")!, code_verifier: verifier,
  } })
  const { access_token: token } = await reply.json()

  await page.goto(origin + "/catalog")
  await connect("member")
  await check("status")
  await check("reserve")
  await page.click("#reserve")
  await heard("reserve")
  await page.evaluate((token) => (window as unknown as { native: MessagePort }).native.postMessage(token), token)
  const { reservation } = await heard("reserved")
  const html = await page.content()
  for (const value of [token, reservation, answer.get("code")!, state]) assert.equal(html.includes(value), false)
  // The policy's request limits only hold if the pages load nothing else.
  assert.deepEqual(seen, ["GET /catalog", "GET /authorize", "POST /authorize", "GET /callback", "GET /catalog", "POST /reserve"])
  assert.deepEqual(problems, [])
})
