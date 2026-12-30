import "./support.ts"
import { directory, git, linux } from "./work-fixture.ts"
import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { join } from "node:path"
import { unlinkSync, writeFileSync } from "node:fs"
import { test } from "node:test"
import axe from "axe-core"
import { unzipSync } from "fflate"
import { PNG } from "pngjs"
import { launch } from "../src/browser.ts"
import { init, root } from "../src/local.ts"
import { serve } from "../src/server.ts"
import { evidenceDir } from "../src/work/artifacts.ts"
import { submit } from "../src/work/dispatch.ts"
import { compareEvidence } from "../src/work/compare.ts"
import { exportBundle, verifyBundle } from "../src/work/export.ts"
import { workPost } from "../src/work/http.ts"
import { jsonDelta, jsonLimit } from "../src/work/json-delta.ts"
import { comparisons, pairFiles, sides } from "../src/work/pairs.ts"
import { inspectProject, installProject } from "../src/work/projects.ts"
import { accessible, fits } from "./web-checks.ts"

init()
test("relative names, check and attempt identify matches, including one-sided files", () => {
  const artifact = (name: string, sha256 = "a") => ({ name, size: 7, sha256 })
  const files = pairFiles("bill", [
    { kind: "candidate", artifacts: [artifact("x/a.png"), artifact("b.png"), artifact("stdout.log")] },
    { kind: "confirmation", artifacts: [artifact("b.png", "c"), artifact("x/a.png")] },
    { kind: "reference", artifacts: [artifact("y/a.png"), artifact("b.png"), artifact("setup.log")] },
  ])
  assert.deepEqual(
    files.map((f) => [f.against, f.name, f.status]),
    [
      ["reference", "x/a.png", "right-only"],
      ["reference", "b.png", "same"],
      ["reference", "y/a.png", "left-only"],
      ["confirmation", "x/a.png", "same"],
      ["confirmation", "b.png", "changed"],
    ],
  )
  assert.equal(files[4]?.right?.sha256, "c")
  assert.equal(files[4]?.left?.sha256, "a")
  assert.deepEqual(sides("reference", true, true), ["Clean copy", "Deliberate fault"])
  assert.deepEqual(sides("reference", true, false), ["Original commit", "With patch"])
  assert.deepEqual(sides("confirmation", true, false), ["First run", "Confirmation"])
  assert.deepEqual(
    pairFiles("bill", [
      { kind: "candidate", artifacts: [] },
      { kind: "reference", artifacts: [artifact("b"), artifact("b")] },
    ]),
    [],
  )
})

test("bounded JSON previews show changed fields, retain null vs absent, and refuse ambiguous keys", () => {
  const a = '{"items":[{"x/y":"before","same":true}],"~":null,"__proto__":9}'
  const b = '{"items":[{"x/y":"after","same":true}],"new":null,"__proto__":false}'
  assert.deepEqual(jsonDelta(a, b).rows, [
    { path: "/items/0/x~1y", left: '"before"', right: '"after"' },
    { path: "/~0", left: "null", right: undefined },
    { path: "/__proto__", left: "9", right: "false" },
    { path: "/new", left: undefined, right: "null" },
  ])
  assert.match(jsonDelta('{"a":1,"a":2}', "{}").notice!, /unique field/)
  assert.match(jsonDelta('{"b":2,"a":1}', '{"a":1,"b":2}').notice!, /Different bytes/)
  assert.match(jsonDelta(" ".repeat(jsonLimit) + "1", "1").notice!, /too large/)
  assert.match(jsonDelta("1e400", "null").rows[0]!.left!, /safe range/)
  assert.equal(jsonDelta("-0", "0").rows[0]!.left, "-0")
  const nest = (s: string) => "[".repeat(1000) + s + "]".repeat(1000)
  assert.match(jsonDelta(nest("0"), nest("1")).notice!, /Partial/)
  const many = jsonDelta("[]", JSON.stringify(Array(500).fill(null)))
  assert.equal(many.rows.length, 50)
  assert.match(many.notice!, /Partial/)
})

function setup(id: string) {
  const dir = directory()
  git(dir, "init", "-q")
  writeFileSync(
    join(dir, "check.mjs"),
    [
      'import {test} from "node:test"',
      'import assert from "node:assert/strict"',
      'import {readFileSync,writeFileSync,copyFileSync} from "node:fs"',
      'test("Offer displayed once",()=>{',
      '  const visible=readFileSync("visible","utf8")==="yes"',
      '  writeFileSync("/proofs/state.json", JSON.stringify({visible,note:"private field "+visible}))',
      '  if(visible)writeFileSync("/proofs/extra.txt","Only on the original")',
      '  copyFileSync("shot.png","/proofs/shot.png")',
      "  assert.equal(visible,false)",
      "})",
    ].join("\n"),
  )
  function commit(value: string, width = 24) {
    const png = new PNG({ width, height: 16 })
    png.data.fill(255)
    if (value === "yes") for (let i = 0; i < 5; i++) png.data.fill(0, i * 4, i * 4 + 3)
    writeFileSync(join(dir, "shot.png"), PNG.sync.write(png))
    writeFileSync(join(dir, "visible"), value)
    git(dir, "add", ".")
    git(dir, "commit", "-qm", value)
    return git(dir, "rev-parse", "HEAD")
  }
  const base = commit("yes")
  const head = commit("no")
  const profile = {
    format: "qa.project/v1",
    name: "Shared offer",
    defaults: ["sync"],
    checks: [
      {
        id: "sync",
        title: "A live offer",
        report: "tap",
        artifacts: ["shot.png", "state.json"],
        cases: [
          {
            id: "visible",
            title: "Remove the offer",
            test: "Offer displayed once",
            artifacts: ["shot.png", "state.json"],
          },
        ],
        command: ["node", "--test", "--test-reporter=tap", "check.mjs"],
      },
    ],
  }
  installProject(inspectProject(dir, { profile, id }).project)
  return { dir, base, head, commit, order: { project: id, against: base } }
}

const opts = { ...linux, timeout: 60000 }
test(
  "compare intact files from a real test, limit field disclosure to a chosen file, and preserve the original ZIP proof",
  opts,
  async () => {
    const { order, base, head, commit } = setup("matched")
    const w = await submit(order, undefined, true)
    assert.equal(w.verdict, "pass")
    const summary = compareEvidence(w, {})
    assert.equal(summary.changed, 2)
    assert.equal(summary.unpaired, 1)
    assert.equal(JSON.stringify(summary).includes("private field"), false)
    const input = { id: w.id, check: "sync", attempt: "reference", name: "shot.png" }
    const pixels = compareEvidence(w, input).pairs[0]!.image!
    assert.equal(pixels.width, 24)
    assert.equal(pixels.height, 16)
    assert.equal(pixels.changedPixels, 5)
    assert.equal(pixels.mask, undefined)
    const overlay = (await workPost("/api/work/compare", input)) as ReturnType<
      typeof compareEvidence
    >["pairs"][number]
    assert.match(overlay.image?.mask!, /^data:image\/png;base64,/)
    assert.equal(PNG.sync.read(Buffer.from(overlay.image!.mask!.split(",")[1]!, "base64")).width, 24)
    await assert.rejects(
      workPost("/api/work/compare", { ...input, name: "../shot.png" }),
      /No matching evidence/,
    )
    await assert.rejects(workPost("/api/work/compare", { ...input, command: "run" }))
    const cli = spawnSync(
      process.execPath,
      [join(root, "src/cli.ts"), "work", "compare", w.id, "--check", "sync", "--name", "state.json"],
      { encoding: "utf8", timeout: 20000 },
    )
    assert.equal(cli.status, 0, cli.stderr)
    const decoded = JSON.parse(cli.stdout)
    assert.deepEqual(decoded.pairs[0].fields.rows[0], { path: "/visible", left: "true", right: "false" })
    assert.equal(decoded.pairs[0].labels[0], "Reference")
    assert.throws(() => compareEvidence(w, { name: "shot.png" }), /--check/)
    assert.throws(() => compareEvidence(w, { attempt: "candidate" }), /--attempt/)
    assert.throws(() => compareEvidence(w, { name: "stdout.log", check: "sync" }), /No matching/)
    const bytes = exportBundle(w, "evidence")
    assert.equal(verifyBundle(bytes).intact, true)
    const html = Buffer.from(unzipSync(bytes)["index.html"]!).toString()
    assert.match(html, /Compare evidence · 3 of 3 different or unpaired/)
    assert.match(html, /Reference<img .*?sync-reference.*?Candidate<img .*?sync-candidate/)
    assert.doesNotMatch(html, /private field|<script/)
    assert.equal(exportBundle(w).includes("Compare evidence"), false)
    const rev = await submit({ ...order, ref: base, against: head }, undefined, true)
    assert.equal(rev.verdict, "fail")
    assert.equal(compareEvidence(rev, { attempt: "confirmation" }).same, 3)
    assert.equal(compareEvidence(rev, { attempt: "reference" }).changed, 2)
    commit("no", 30)
    const resized = await submit(order, undefined, true)
    assert.match(
      compareEvidence(resized, { check: "sync", name: "shot.png" }).pairs[0]?.image?.notice!,
      /Different image dimensions/,
    )
    const one = comparisons(w).find((p) => p.name === "shot.png")!
    unlinkSync(join(evidenceDir(w.id), "sync", "candidate", String(one.right!.index)))
    assert.throws(() => compareEvidence(w, {}), /intact evidence/)
    await assert.rejects(workPost("/api/work/compare", input), /intact evidence/)
  },
)

test(
  "Chrome shows the two actual screenshots, pixel overlay and JSON changes at narrow and wide widths",
  opts,
  async (t) => {
    const { order } = setup("picture")
    const w = await submit(order, undefined, true)
    const server = await serve(0)
    t.after(() => server.close())
    const browser = await launch()
    t.after(() => browser.close())
    const page = await browser.newPage({ viewport: { width: 320, height: 845 } })
    page.setDefaultTimeout(9000)
    await page.goto(server.url + "/#projects/" + w.id)
    await page.getByRole("button", { name: "Compare evidence" }).click()
    const modal = page.getByRole("dialog", { name: "Compare evidence" })
    const btn = (name: string) => modal.getByRole("button", { name, exact: true })
    await modal.getByText(/5 pixels changed/).waitFor()
    await page.evaluate(axe.source)
    assert.equal(await modal.locator("figure img").count(), 2)
    await fits(page)
    await accessible(page)
    await btn("Changes").click()
    await modal.getByAltText("Changed pixels").waitFor()
    await btn("Full size").click()
    await fits(page)
    await btn("Next comparison").click()
    await modal.getByText("/visible", { exact: true }).waitFor()
    const delta = modal.getByRole("region", { name: "Changed JSON fields" })
    assert.match(await delta.innerText(), /true.*false/s)
    await fits(page)
    await accessible(page)
    await btn("Next comparison").click()
    await modal.getByText(/Candidate · No file/).waitFor()
    await btn("Close").click()
  },
)
