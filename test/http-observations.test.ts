import "./support.ts"
import { test } from "node:test"
import assert from "node:assert/strict"
import { EventEmitter } from "node:events"
import type { Page } from "playwright-core"
import { newTraffic } from "../src/browser.ts"
import { trackResponses, httpDetail, httpEvidence, networkSchema } from "../src/http-observations.ts"

const entry = "https://app.invalid/"
function page(traffic = newTraffic()) {
  const events = new EventEmitter()
  trackResponses(events as unknown as Page, entry, traffic)
  function request(path = "private?name=canary", method = "POST", host = entry) {
    const req = { url: () => host + path, method: () => method, resourceType: () => "xhr" }
    events.emit("request", req)
    return (status: number) => events.emit("response", { status: () => status, request: () => req })
  }
  return { request, traffic }
}

test("HTTP evidence separates failures at entry from later actions without keeping URLs or inputs", () => {
  const { request, traffic } = page()
  const early = request()
  request()(409)
  early(200)
  request("private?name=other")(201)
  request(undefined, "GET")(200)
  request(undefined, "POST", "https://other.invalid/")(200)
  request()(302)
  assert.equal(httpEvidence(traffic)?.[0]?.laterStatus, undefined)
  request()(204)
  traffic.interaction = { step: 2 }
  const late = request("different")
  traffic.interaction = { step: 3 }
  late(500)
  const detail = httpDetail(traffic, ["Fill field with private input", "Click Submit", "Click elsewhere"])
  assert.match(detail, /409 before the first interaction.*later POST.*204.*500 at step 2 .*Click Submit/)
  assert.deepEqual(networkSchema.parse(httpEvidence(traffic)), [
    {
      method: "POST",
      resource: "data",
      origin: "entry",
      status: 409,
      beforeInteraction: true,
      laterStatus: 204,
    },
    { method: "POST", resource: "data", origin: "entry", status: 500, step: 2 },
  ])
  assert(!/private|invalid|canary|different|other/.test(JSON.stringify([traffic, detail])))
  const next = page(traffic)
  next.request("different")(200)
  assert.equal(httpEvidence(traffic)?.[1]?.laterStatus, undefined)
  assert.doesNotMatch(httpDetail(traffic, ["", "Type into private field"]), /private/)
})

test("HTTP diagnostics stay bounded without losing totals or the final failure", () => {
  const { traffic, request } = page()
  for (let n = 0; n < 40; n++) request("resource/" + n, "GET")(404)
  request("last", "POST", "https://other.invalid/")(503)
  const facts = networkSchema.parse(httpEvidence(traffic))
  assert.equal(facts.length, 12)
  assert.equal(traffic.failures, 41)
  assert.deepEqual(traffic.httpErrors, { "404": 40, "503": 1 })
  assert.equal(facts.at(-1)?.origin, "external")
  assert.equal(facts.at(-1)?.status, 503)
  assert.match(
    httpDetail(traffic),
    /3 GET requests returned HTTP 404.*29 more unsuccessful responses omitted.*8 GET requests returned HTTP 404/,
  )
})
