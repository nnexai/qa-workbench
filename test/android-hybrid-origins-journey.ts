// Run by android-hybrid-origins.test.ts in a process that trusts the issuer's
// throwaway certificate through NODE_EXTRA_CA_CERTS. Not a test file by itself.
import "./support.ts"
import assert from "node:assert/strict"
import { createHash, createPublicKey, randomBytes, verify as verifySignature } from "node:crypto"
import { once } from "node:events"
import { readFileSync } from "node:fs"
import { request } from "node:http"
import { connect, createServer, type AddressInfo } from "node:net"
import { join } from "node:path"
import { test, type TestContext } from "node:test"
import { chromium } from "playwright-core"
import { client } from "../examples/android/hybrid/server.ts"
import { deviceIssuer, environment, startPair, twoSites } from "../examples/android/hybrid/two-sites.ts"
import type { JourneyResult } from "../src/android/driver.ts"
import { registerAndroid } from "../src/android/registry.ts"
import { pendingCleanups } from "../src/android/staging-cleanup.ts"
import { stagedJourney, type DeviceGateway } from "../src/android/staging-run.ts"
import { completeTraffic, deviceOrigin, type StageProof } from "../src/android/staging-spec.ts"
import { bindStaging } from "../src/android/staging.ts"
import { chrome } from "../src/browser.ts"
import { init, saveConfig } from "../src/local.ts"
import { configSchema } from "../src/model.ts"
import { makeBundle, verifyPackage } from "../src/verify/bundle.ts"
import { execute, open, prepareJob } from "../src/verify/jobs.ts"

const apk = process.env.QA_TEST_TWO_SITES_APK
const folder = process.env.QA_TEST_TWO_SITES_TLS
if (!folder) throw new Error("Run test/android-hybrid-origins.test.ts instead.")
const pem = (name: string) => readFileSync(join(folder, name + ".pem"), "utf8")
const secret = () => randomBytes(32).toString("base64url")
init()

async function setup(t: TestContext) {
  const pair = await startPair({ key: pem("key"), cert: pem("cert") })
  t.after(() => pair.close())
  assert.equal(new URL(pair.issuer).protocol, "https:")
  saveConfig(configSchema.parse({ environments: { two: environment(pair) } }))
  return { pair, ...twoSites(pair.issuer) }
}

// The same proof for the loopback journey and the real app. The issuer refuses
// a run ID, cookie or bearer token, so a complete journey also shows none came.
function checkProof(stage: StageProof, pair: Awaited<ReturnType<typeof startPair>>) {
  assert.deepEqual(stage.origins, [pair.primary, pair.issuer])
  assert.ok(completeTraffic(stage))
  assert.equal(stage.traffic.reduce((count, row) => count + row.delivered, 0), 9)
  assert.deepEqual([stage.verification, stage.cleanup], ["matched", "verified"])
  assert.deepEqual(pair.seen.issuer, ["GET /authorize", "POST /authorize", "POST /token", "GET /jwks"])
  assert.deepEqual(pair.seen.primary, ["GET /catalog", "GET /callback", "GET /catalog", "POST /reserve", "GET /reservation",
    "GET /state", "POST /release", "GET /state"])
  assert.deepEqual(pendingCleanups().outstanding, [])
}

/** Requests by the app's own code, as in Sandbox.java. */
async function native(gate: DeviceGateway, port: number, path: string, { form, token }: { form?: Record<string, string>; token?: string } = {}) {
  const body = form && new URLSearchParams(form).toString()
  const call = request({ socketPath: join(gate.directory, String(port)), method: form ? "POST" : "GET", path, agent: false, headers: {
    Host: new URL(deviceOrigin(port)).host,
    ...(token && { Authorization: "Bearer " + token }),
    ...(body && { "Content-Type": "application/x-www-form-urlencoded", "Content-Length": Buffer.byteLength(body) }),
  } })
  call.end(body)
  const [res] = await once(call, "response")
  let data = ""
  for await (const chunk of res) data += chunk
  assert.equal(res.statusCode, 200, path)
  return JSON.parse(data)
}

/** A browser that reaches the gateway at the app's addresses, like the phone's port forwarding. */
async function browse(t: TestContext, gate: DeviceGateway) {
  const rules = await Promise.all(Array.from({ length: gate.ports }, async (_, port) => {
    const relay = createServer((phone) => {
      phone.on("error", () => phone.destroy())
      // Browsers open spare connections. The gateway should see only used ones.
      phone.once("data", (first) => {
        const up = connect(join(gate.directory, String(port)))
        up.on("error", () => phone.destroy())
        up.write(first)
        phone.pipe(up).pipe(phone)
      })
    }).listen(0, "127.0.0.1")
    await once(relay, "listening")
    t.after(() => { relay.close() })
    return "MAP " + new URL(deviceOrigin(port)).host + " 127.0.0.1:" + (relay.address() as AddressInfo).port
  }))
  const browser = await chromium.launch({
    executablePath: chrome(), chromiumSandbox: true, timeout: 15_000, args: ["--host-resolver-rules=" + rules.join(",")],
  })
  t.after(() => browser.close())
  const page = await browser.newPage({ viewport: { width: 360, height: 620 } })
  page.setDefaultTimeout(15_000)
  return page
}

test("the two-site journey crosses origins in a browser and the real gateway", { timeout: 90_000 }, async (t) => {
  const { pair, policy, journey } = await setup(t)
  const pin = bindStaging({ environment: "two", staging: policy })
  const secrets: string[] = [], problems: string[] = []
  async function app(gate: DeviceGateway): Promise<JourneyResult> {
    const page = await browse(t, gate)
    page.on("console", (message) => { if (message.type() === "error") problems.push(message.text()) })
    // Stands in for Bridge.java. A native message has no source window.
    const bridge = (data: string) => page.evaluate((data) => {
      const { port1, port2 } = new MessageChannel()
      const got: string[] = []
      Object.assign(window, { native: port1, got })
      port1.onmessage = (event) => got.push(event.data)
      window.dispatchEvent(new MessageEvent("message", { data, ports: [port2] }))
    }, data)
    const heard = async (type: string) => JSON.parse(String(await (await page.waitForFunction((type) =>
      (window as unknown as { got: string[] }).got.find((s) => JSON.parse(s).type === type), type)).jsonValue()))
    // The page, element and label the phone's web step would require.
    const step = async (id: string) => {
      const wanted = journey.steps.find((s: { id?: string; path?: string }) => s.id === id && s.path)
      const { origin, pathname } = new URL(page.url())
      assert.equal(origin + pathname, deviceOrigin(wanted.origin ?? 0) + wanted.path)
      assert.equal((await page.locator("#" + id).innerText()).trim(), wanted.label)
      if (wanted.action === "webTap") await page.click("#" + id)
    }

    await page.goto(deviceOrigin(0) + "/catalog")
    await bridge("guest")
    await step("space-name")
    await step("sign-in")
    await heard("sign-in")

    const state = secret(), nonce = secret(), verifier = secret(), callback = deviceOrigin(0) + "/callback"
    await page.goto(deviceIssuer + "/authorize?" + new URLSearchParams({
      response_type: "code", client_id: client, redirect_uri: callback, scope: "openid reserve", state, nonce,
      code_challenge: createHash("sha256").update(verifier).digest("base64url"), code_challenge_method: "S256",
    }))
    await step("consent-title")
    await step("allow")
    await page.waitForFunction(() => location.pathname === "/callback" && document.readyState === "complete")
    const answer = new URL(page.url())
    assert.equal(answer.origin + answer.pathname, callback)
    assert.ok(answer.searchParams.get("state") === state)
    const code = answer.searchParams.get("code")!

    const tokens = await native(gate, 1, "/token", { form: {
      grant_type: "authorization_code", client_id: client, redirect_uri: callback, code, code_verifier: verifier,
    } })
    const { keys: [jwk] } = await native(gate, 1, "/jwks")
    const [head, claims, signature] = tokens.id_token.split(".")
    assert.ok(verifySignature("sha256", Buffer.from(head + "." + claims), createPublicKey({ key: jwk, format: "jwk" }),
      Buffer.from(signature, "base64url")))
    const identity = JSON.parse(Buffer.from(claims, "base64url").toString())
    assert.deepEqual([identity.iss, identity.aud, identity.nonce === nonce], [deviceIssuer, client, true])

    const token = tokens.access_token
    await page.goto(deviceOrigin(0) + "/catalog")
    await bridge("member")
    await step("status")
    await step("reserve")
    await heard("reserve")
    await page.evaluate((token) => (window as unknown as { native: MessagePort }).native.postMessage(token), token)
    const { reservation } = await heard("reserved")
    const confirmed = await native(gate, 0, "/reservation", { token })
    assert.ok(confirmed.reservation === reservation)
    secrets.push(state, nonce, verifier, code, token, reservation)
    return { observations: [{ index: 0, title: "Complete", status: "pass", reason: "Done." }] }
  }
  // The gateway replaces an error from the app with a fixed message. Keep it for this test.
  const result = await stagedJourney(pin, true, (gate) => app(gate).catch((e) => { problems.push(String(e)); throw e }), () => {})
  assert.equal(result.error, undefined, [...problems, JSON.stringify(result.staging.problem)].join("\n"))
  checkProof(result.staging, pair)
  assert.deepEqual(problems, [])
  assert.ok(secrets.every((value) => !JSON.stringify(result).includes(value)))
})

if (apk) test("the two-site build signs in, reserves and cleans up on a real emulator", { timeout: 660_000 }, async (t) => {
  const { pair, policy, journey } = await setup(t)
  await registerAndroid("quiet-two", apk, journey, false, { environment: "two", staging: policy })
  const input = { format: "qa.verify/v1", android: "quiet-two" }
  const { stamp } = await prepareJob({ input })
  const { result } = await execute({ input, expect: stamp, allowCommit: true }, { signal: t.signal })
  const item = result.items[0]!
  const stage = item.android?.staging
  assert.ok(stage, item.issues.join(", "))
  assert.equal(result.verdict, "pass", item.issues.join(", "))
  assert.equal(item.rows.length, journey.steps.length)
  assert.ok(item.rows.every((row) => row.status === "pass" && row.screen))
  checkProof(stage, pair)
  const { verified } = await open(result.id, true)
  assert.ok(verified)
  const audit = verifyPackage(makeBundle(verified, "evidence"))
  assert.ok(audit.intact, audit.reasons.join(", "))
  assert.equal(audit.verdict, "pass")
})
