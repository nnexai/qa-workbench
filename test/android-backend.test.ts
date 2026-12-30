import "./support.ts"
import assert from "node:assert/strict"
import { randomUUID } from "node:crypto"
import { once } from "node:events"
import { createServer, type IncomingMessage, type RequestListener } from "node:http"
import { test, type TestContext } from "node:test"
import { bindGuest, guestReader } from "../src/android/backend.ts"
import { editorApps, editorStart } from "../src/android/editor.ts"
import { registerAndroid } from "../src/android/registry.ts"
import { init, saveConfig } from "../src/local.ts"
import { configSchema } from "../src/model.ts"
import { makeBundle, verifyPackage } from "../src/verify/bundle.ts"
import { execute, open } from "../src/verify/jobs.ts"
import { previewVerification } from "../src/verify/plan.ts"
import { checkedResult } from "../src/verify/result.ts"

init()
const pin = { environment: "androidtest", source: "phone" }
const endpoint = { kind: "http", path: "/message.json", title: "Phone", format: "json" }

function select(url: string, source = endpoint) {
  saveConfig(configSchema.parse({ environments: { androidtest: { url, sources: { phone: source } } } }))
}

async function serve(t: TestContext, handle: RequestListener) {
  const calls: IncomingMessage[] = []
  const site = createServer((req, res) => {
    calls.push(req)
    handle(req, res)
  })
  site.listen(0, "127.0.0.1")
  await once(site, "listening")
  t.after(() => {
    site.closeAllConnections()
    site.close()
  })
  const address = site.address()
  assert(address && typeof address !== "string")
  const url = "http://127.0.0.1:" + address.port
  select(url)
  return { calls, url }
}

test("Android backend registration pins one guest GET and rejects changed or unsuitable sources", async (t) => {
  const { calls, url } = await serve(t, (_req, res) => {
    res.setHeader("Content-Type", "application/vnd.test+json; charset=UTF-8")
    res.setHeader("Set-Cookie", "status=private")
    res.end('{"message":"ok"}')
  })
  const target = bindGuest(pin)
  const read = guestReader(target)
  assert.equal(calls.length, 0)
  assert.equal(target.host, new URL(url).host)
  assert(!JSON.stringify(target).includes("message.json"))
  for (let n = 0; n < 2; n++) {
    assert.equal((await read(new AbortController().signal)).toString(), '{"message":"ok"}')
    assert.equal(calls[n]?.url, "/message.json")
    assert.equal(calls[n]?.method, "GET")
    assert.equal(calls[n]?.headers.authorization, undefined)
    assert.equal(calls[n]?.headers.cookie, undefined)
  }
  await assert.rejects(read(AbortSignal.abort()))
  select(url, { ...endpoint, path: "/other" })
  await assert.rejects(read(new AbortController().signal), /changed/)
  select(url, { ...endpoint, format: "text" })
  assert.throws(() => bindGuest(pin))
  select(url + "/page?q=private")
  assert.throws(() => bindGuest({ ...pin, source: "entry" }))
  assert.equal(calls.length, 2)
})

test("The phone receives no redirect, malformed document or unexpected status or media type", async (t) => {
  const cases: [number, string, string][] = [
    [302, "application/json", "{}"],
    [503, "application/json", "{}"],
    [200, "text/html", "{}"],
    [200, "application/json", '{"k":"first","k":"second"}'],
    [200, "application/json", "null invalid"],
    [200, "application/json", JSON.stringify("a".repeat(256 * 1024))],
  ]
  let current = cases[0]!
  const { calls } = await serve(t, (_req, res) => {
    const [status, type, body] = current
    res.writeHead(status, { "Content-Type": type, Location: "/should-not-follow" })
    res.end(body)
  })
  const read = guestReader(bindGuest(pin))
  for (current of cases) await assert.rejects(read(new AbortController().signal))
  assert.equal(calls.length, cases.length)
  assert(calls.every((call) => call.url === "/message.json"))
})

const apk = process.env.QA_TEST_ANDROID_BRIDGE_APK
if (apk)
  test("A real registered Android client shows two freshly read values and exports verified evidence", async (t) => {
    const nonce = randomUUID().slice(0, 7)
    const messages = ["First " + nonce, "Second " + nonce]
    const payloads = messages.map((message) => JSON.stringify({ message, omitted: "UnshownField" }))
    let n = 0
    const { calls, url } = await serve(t, (_req, res) => {
      res.setHeader("Content-Type", "application/json")
      res.end(payloads[n++])
    })
    const app = await registerAndroid(
      "bridge",
      apk,
      {
        title: "Verify fresh backend messages",
        package: "org.qa.bridge",
        steps: [
          { action: "visible", label: messages[0], timeoutMs: 30000 },
          { action: "tap", id: "refresh" },
          { action: "visible", label: messages[1], timeoutMs: 30000 },
        ],
      },
      false,
      pin,
    )
    assert.deepEqual(app.guest, bindGuest(pin))
    assert.equal(editorApps().apps.length, 0)
    assert.throws(() => editorStart("bridge"), /offline/)
    const input = { format: "qa.verify/v1", android: "bridge" }
    const plan = await previewVerification(input)
    assert.equal(calls.length, 0)
    const { result } = await execute({ input, expect: plan.stamp })
    assert.equal(result.verdict, "pass", JSON.stringify(result.items))
    assert.equal(calls.length, 2)
    assert.equal(result.items[0]?.proof?.verified, 3)
    assert.deepEqual(result.items[0]?.android?.guest, {
      ...app.guest,
      requests: 2,
      delivered: 2,
      bytes: payloads.join("").length,
    })
    assert(!JSON.stringify(result).includes("UnshownField"))
    const verified = (await open(result.id, true)).verified!
    assert.equal(verified.result.verdict, "pass")
    assert(verifyPackage(makeBundle(verified, "evidence")).intact)
    for (const mismatch of [{ delivered: 0 }, { requests: 3 }, { bytes: 0 }, { bytes: 524289 }]) {
      const altered = structuredClone(result)
      Object.assign(altered.items[0]!.android!.guest!, mismatch)
      assert.throws(() => checkedResult(altered))
    }
    select(url, { ...endpoint, path: "/second" })
    assert("blocked" in (await previewVerification(input)).subjects[0]!)
    await assert.rejects(registerAndroid("bridge", apk, undefined, true), /changed/)
    const offline = await registerAndroid("bridge", apk, undefined, true, null)
    assert.equal(offline.guest, undefined)
    assert.notEqual(app.identity, offline.identity)
    assert.equal((await open(result.id)).verified!.result.verdict, "pass")
  })
