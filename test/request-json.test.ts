import "./support.ts"
import { cli, register } from "./verify-fixture.ts"
import { gitOnly } from "./work-fixture.ts"
import assert from "node:assert/strict"
import { test } from "node:test"
import { root } from "../src/local.ts"
import { DuplicateField, parseJson } from "../src/request-json.ts"
import { serve } from "../src/server.ts"
import { pack, unpack } from "../src/proof-zip.ts"
import { latestRecords } from "../src/verify/records.ts"
import { recent } from "../src/work/store.ts"

test("duplicate object names are checked within their own scope after JSON string decoding", () => {
  for (const key of [
    '{"id":0,"id":2}',
    '[{"id":1,"\\u0069d":2}]',
    '{"a":{"\\u26A1":1, "⚡"\\t :2}}'.replace("\\t", "\t"),
    '{"a":1,"other":[{"a":1}],"a":2}',
    '{"":1,"":2}',
    '{"__proto__":1,"__proto__":2}',
  ])
    assert.throws(() => parseJson(key), DuplicateField, key)
  for (const good of [
    '{"id":1,"items":[{"id":2},{"id":3}]}',
    '{"a":{"id":"b"},"b":{"id":"a"}}',
    JSON.stringify({ text: '{"wrong":1,"wrong":2}', note: '} "text":', nested: [{ a: '"\\' }] }),
    '{"key\\\"":1,"\\\\":2}',
    "[[]]",
    "true",
    '"plain"',
    "null",
  ])
    assert.deepEqual(parseJson(good), JSON.parse(good))
  assert.throws(() => parseJson('{"bad":1,}'), SyntaxError)
})

test("ambiguous request files never start work in the CLI or local API", gitOnly, async (t) => {
  register("duplicate")
  const text =
    '{"format":"qa.verify/v1","projects":[{"project":"duplicate","checks":["invalid"],"ch\\u0065cks":["file"]}]}'
  for (const input of [
    text,
    '{"format":"qa.verify/v1","projects":[{"project":"missing"}],"projects":[{"project":"duplicate"}]}',
  ]) {
    assert.match(cli(["--file", "-", "--background"], 2, root, input).error, /repeated/)
  }
  const ui = await serve(0)
  t.after(() => ui.close())
  const token = (await (await fetch(ui.url)).text()).match(/name="qa-key" content="([^"]+)"/)?.[1]
  assert(token)
  const post = async (path: string, body: string) =>
    fetch(ui.url + "/api/verify/" + path, {
      method: "POST",
      headers: { origin: ui.url, "Content-Type": "application/json", "X-QA-Key": token },
      body,
    })
  const { stamp } = await (await post("plan", JSON.stringify(JSON.parse(text)))).json()
  assert(stamp)
  const rejected = await post("start", '{"input":' + text + ',"expect":"' + stamp + '"}')
  assert.equal(rejected.status, 400)
  assert.match((await rejected.json()).error, /repeated/)
  assert.equal(latestRecords().length, 0)
  assert.equal(recent("duplicate").length, 0)
})

test("a stored handoff cannot use a later verdict field to hide the original result", () => {
  const data = pack({ "receipt.json": Buffer.from('{"verdict":"fail","verdict":"pass"}') })
  const { json } = unpack(data, () => true)
  assert.throws(() => json("receipt.json"), DuplicateField)
})
