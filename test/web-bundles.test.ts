import "./support.ts"
import assert from "node:assert/strict"
import { get } from "node:http"
import { once } from "node:events"
import { test } from "node:test"
import { gunzipSync } from "node:zlib"
import { serve } from "../src/server.ts"

test("the browser can fetch smaller, byte-identical bundles without caching private pages", async (t) => {
  const ui = await serve(0)
  t.after(() => ui.close())
  async function asset(path: string, encoding?: string) {
    const headers = encoding ? { "Accept-Encoding": encoding } : {}
    const [res] = await once(get(ui.url + path, { headers }), "response")
    assert.equal(res.statusCode, 200)
    assert.equal(res.headers["cache-control"], "no-store")
    const chunks: Buffer[] = []
    for await (const chunk of res) chunks.push(chunk)
    return { headers: res.headers, body: Buffer.concat(chunks) }
  }
  for (const path of ["/app.js", "/app.css"]) {
    const plain = await asset(path)
    assert.equal(plain.headers["content-encoding"], undefined)
    assert.equal(plain.headers.vary, "Accept-Encoding")
    for (const value of ["gzip, deflate, br", "br;q=1, GZip; q=0.25"]) {
      const zipped = await asset(path, value)
      assert.equal(zipped.headers["content-encoding"], "gzip")
      assert.equal(zipped.headers["content-type"], plain.headers["content-type"])
      assert(zipped.body.length < plain.body.length / 2)
      assert.deepEqual(gunzipSync(zipped.body), plain.body)
    }
    for (const value of ["gzip;q=0, *", "gzip;q=0.000", "br", "nogzip"]) {
      const original = await asset(path, value)
      assert.equal(original.headers["content-encoding"], undefined)
      assert.deepEqual(original.body, plain.body)
    }
  }
  const html = await asset("/", "gzip")
  assert.equal(html.headers["content-encoding"], undefined)
  assert.equal(html.headers.vary, undefined)
})
