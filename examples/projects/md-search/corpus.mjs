import assert from "node:assert/strict"
import { execFile } from "node:child_process"
import { once } from "node:events"
import { mkdirSync, mkdtempSync, renameSync, unlinkSync, writeFileSync } from "node:fs"
import { createServer } from "node:http"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { DatabaseSync } from "node:sqlite"
import test from "node:test"
import { promisify } from "node:util"

const run = promisify(execFile)
const words = ["Ravenstone", "Brookhaven", "Thistledown"]
const model = "offline-word-fixture"
const key = (row) => row.source + ":" + row.file

test("Index edits, moves and deletions without losing a same-name note", async (t) => {
  const root = mkdtempSync(join(tmpdir(), "corpus-"))
  const db = join(root, "qa.db")
  const evidence = { model, steps: [] }
  t.after(() =>
    writeFileSync(join(process.env.QA_ARTIFACTS, "corpus.json"), JSON.stringify(evidence, null, 2)),
  )

  // Each test word is a different axis. Similarity is predictable without a trained model.
  let embedded = 0
  const server = createServer(async (req, res) => {
    if (req.method !== "POST" || req.url !== "/v1/embeddings") return res.writeHead(404).end()
    let body = ""
    for await (const chunk of req) body += chunk
    const request = JSON.parse(body)
    const inputs = [request.input].flat()
    if (request.model !== model || !inputs.every((item) => typeof item === "string"))
      return res.writeHead(400).end()
    const data = inputs.map((text, index) => {
      const embedding = words.map((word) => Number(text.includes(word)))
      return { object: "embedding", index, embedding }
    })
    embedded += inputs.length
    res.setHeader("Content-Type", "application/json")
    res.end(JSON.stringify({ object: "list", data, model }))
  })
  server.listen(0, "127.0.0.1")
  await once(server, "listening")
  t.after(() => server.close())
  const config = {
    api: {
      provider: "openai",
      api_key: "offline",
      model,
      dimensions: words.length,
      base_url: "http://127.0.0.1:" + server.address().port + "/v1",
      local: { allow_download: false },
    },
    db_path: db,
    sources: { docs: "./docs", notes: "./notes" },
    chunking: { tokenizer: "estimate" },
    ignore_patterns: ["archive/**"],
  }
  writeFileSync(join(root, ".md-search.yaml"), JSON.stringify(config))

  async function cli(...args) {
    const { stdout } = await run("/tools/bun", ["run", "--no-install", "/work/src/index.ts", ...args], {
      cwd: root,
      timeout: 15000,
    })
    return stdout
  }
  async function index(step, expected) {
    const before = embedded
    await cli("index")
    const conn = new DatabaseSync(db, { readOnly: true })
    try {
      const paths = (table) =>
        conn
          .prepare("SELECT source_name AS source, file_path AS file FROM " + table)
          .all()
          .map(key)
          .sort()
      const documents = paths("documents")
      const chunks = paths("chunks")
      evidence.steps.push({ step, documents, chunks, inputs: embedded - before })
      for (const [table, actual] of Object.entries({ documents, chunks }))
        assert.deepEqual(actual, expected, `${step} ${table} expected [${expected}], got [${actual}]`)
    } finally {
      conn.close()
    }
  }
  async function search(word, expected, ...filters) {
    const result = JSON.parse(await cli("search", word, "-o", "json", ...filters))
    const hits = result.results
    evidence.steps.push({ word, filters, hits })
    const paths = hits.map(key).sort()
    const query = [word, ...filters].join(" ")
    assert.deepEqual(paths, expected, `${query} expected [${expected}], got [${paths}]`)
    assert.equal(result.count, hits.length)
    for (const hit of hits) {
      assert.equal(hit.lineStart, 6, key(hit) + " passage start")
      assert.equal(hit.lineEnd, 6, key(hit) + " passage end")
    }
  }

  mkdirSync(join(root, "docs/archive"), { recursive: true })
  mkdirSync(join(root, "notes"))
  const doc = join(root, "docs/handoff.md")
  const moved = join(root, "docs/dispatch.md")
  const body = (tag, word) => `---\ntags: [${tag}]\n---\n# Handoff\n\nMeet the new crew at ${word} station.\n`
  writeFileSync(doc, body("public", "Ravenstone"))
  writeFileSync(join(root, "notes/handoff.md"), body("draft", "Ravenstone"))
  writeFileSync(join(root, "docs/archive/duplicate.md"), body("public", "Ravenstone"))
  writeFileSync(join(root, "docs/other.md"), "# Diversion\n\nChange at Thistledown for Ravenstone.\n")

  const initial = ["docs:handoff.md", "docs:other.md", "notes:handoff.md"]
  await index("initial", initial)
  const exact = ["--threshold", "0.95"]
  await search("Ravenstone", ["docs:handoff.md", "notes:handoff.md"], ...exact)
  await search("Ravenstone", ["docs:handoff.md"], ...exact, "--source", "docs")
  await search("Ravenstone", ["notes:handoff.md"], ...exact, "--tag", "draft")
  const before = embedded
  await index("unchanged", initial)
  assert.equal(embedded, before, "Unchanged files should not need new embeddings")

  writeFileSync(doc, body("revised", "Brookhaven"))
  await index("edited", initial)
  await search("Ravenstone", ["notes:handoff.md"], ...exact)
  await search("Ravenstone", ["notes:handoff.md"], "--limit", "1")
  await search("Brookhaven", ["docs:handoff.md"], ...exact, "--tag", "revised")
  await search("Brookhaven", [], ...exact, "--tag", "public")
  renameSync(doc, moved)
  await index("moved", ["docs:dispatch.md", "docs:other.md", "notes:handoff.md"])
  await search("Brookhaven", ["docs:dispatch.md"], ...exact)
  unlinkSync(moved)
  await index("removed", ["docs:other.md", "notes:handoff.md"])
  await search("Brookhaven", [], ...exact)
  await search("Ravenstone", ["notes:handoff.md"], ...exact)
})
