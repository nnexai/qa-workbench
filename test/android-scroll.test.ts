import { temp } from "./support.ts"
import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs"
import { randomUUID } from "node:crypto"
import { join } from "node:path"
import { test } from "node:test"
import { PNG } from "pngjs"
import { inspectApk, runJourney } from "../src/android/driver.ts"
import { phoneDir, phoneResult } from "../src/android/evidence.ts"
import { exactAction, reviewNotes, startingSteps } from "../src/android/journey-edit.ts"
import type { AndroidPlan } from "../src/android/registry.ts"
import { journeySchema, stepTitle, type Observation, type Step } from "../src/android/spec.ts"
import { root } from "../src/local.ts"
import { hash } from "../src/work/projects.ts"

type Scroll = Extract<Step, { action: "scroll" }>
const down = (label: string, more: Partial<Scroll> = {}): Step => ({ action: "scroll", direction: "down", label, ...more })
const up = (label: string, more: Partial<Scroll> = {}): Step => ({ ...down(label, more), direction: "up" } as Step)
const rows = (count: number, from = 1) => Array.from({ length: count }, (_, i) => "Item " + (from + i))
const parse = (steps: unknown[]) => journeySchema.safeParse({ title: "List", package: "org.example.list", steps })
const seen = { action: "visible", label: "Item 1" } as const

type Request = { act?: string; pkg?: string; tap?: string[] }
function run(phone: object, steps: Step[], png?: string) {
  const script = join(root, "test/fake-phone.py")
  const p = spawnSync("python3", ["-ISB", script, JSON.stringify({ phone, steps, png })], {
    cwd: root, encoding: "utf8", timeout: 20_000,
  })
  const json = (text: string) => text.split("\n").filter(Boolean).map((line) => JSON.parse(line))
  if (p.status !== 0 && p.status !== 9) assert.fail(p.stderr)
  const frames = json(p.stdout)
  const requests: Request[] = json(p.stderr)
  const results = frames.filter((f) => f.status)
  return {
    frames, results, requests, last: results.at(-1), code: p.status,
    scrolls: requests.filter((r) => r.act === "down" || r.act === "up").length,
  }
}
const check = (phone: object, step: Step, status: string, reason: RegExp, scrolls: number) => {
  const result = run(phone, [step])
  assert.equal(result.last.status, status, result.last.reason)
  assert.match(result.last.reason, reason)
  assert.equal(result.scrolls, scrolls, result.last.reason)
  assert(!result.requests.some((r) => r.tap), "A scroll step must never tap")
  return result
}

test("a scroll step takes one exact target, a direction and a small limit, and still needs a final check", () => {
  for (const step of [
    down("Item 24"), up("Item 1"), down("Item 24", { maxScrolls: 20, within: "items", title: "Find it" }),
    { action: "scroll", direction: "down", id: "send" },
  ])
    assert(parse([step, seen]).success, JSON.stringify(step))
  for (const change of [
    { direction: undefined }, { direction: "left" }, { maxScrolls: 0 }, { maxScrolls: 21 }, { maxScrolls: 1.5 },
    { id: "send" }, { label: undefined }, { label: "a\nb" }, { within: "app:id/items" }, { within: "" },
    { timeoutMs: 5000 }, { x: 10 }, { distance: 300 }, { duration: 5 }, { command: "input swipe" },
  ])
    assert(!parse([{ ...down("Item 24"), ...change }, seen]).success, JSON.stringify(change))
  assert(!parse([down("Item 24")]).success)
  assert(!parse([{ action: "tap", label: "Item 1", direction: "down" }, seen]).success)
  assert.equal(stepTitle(down("Item 24")), "Scroll down to “Item 24”")
  assert.equal(stepTitle({ action: "scroll", direction: "up", id: "send" }), "Scroll up to ID send")
  assert.equal(exactAction(down("Item 24", { title: "Hidden" })), "Scroll down until label “Item 24” is visible, up to 10 scrolls")
  assert.equal(exactAction(up("Item 1", { maxScrolls: 1, within: "items" })),
    "Scroll up inside resource ID items until label “Item 1” is visible, up to 1 scroll")
})

test("copied scroll steps keep their options and withhold labels that repeat typed text", () => {
  const { data } = parse([
    { action: "type", text: "Quillfern" }, down("Quillfern saved", { maxScrolls: 4, within: "items" }),
    { action: "scroll", direction: "up", id: "send" }, seen,
  ])
  const copied = JSON.parse(JSON.stringify(startingSteps(data!)))
  assert.deepEqual(copied[1], { action: "scroll", blank: ["label"], direction: "down", maxScrolls: 4, within: "items" })
  assert.deepEqual(copied[2], { action: "scroll", blank: [], direction: "up", id: "send" })
  const notes = (...steps: Step[]) => reviewNotes(parse(steps).data!).join(" ")
  assert.match(notes(down("Item 1"), seen), /only checks the opening screen/)
  assert.match(notes({ action: "tap", label: "Item 1" }, down("Item 1"), seen), /tapped in step 1/)
  assert.equal(notes({ action: "tap", label: "Save" }, down("Item 1"), seen), "")
})

test("the device pages to an item, brings it fully into view and later steps hit that item", () => {
  // Rows are cut at the lower edge, so a page can end with a sliver of a row.
  for (const target of [3, 12, 13, 24, 40]) {
    const label = "Item " + target
    const { results, requests } = run({ rows: rows(40) }, [
      down(label), { action: "tap", label }, { action: "visible", label: "Opened " + label },
      up("Item 1"), { action: "tap", label: "Item 1" }, { action: "visible", label: "Opened Item 1" },
    ])
    assert.deepEqual(results.map((r) => r.status), Array(6).fill("pass"), JSON.stringify(results.at(-1)))
    for (const request of requests.filter((r) => r.act)) assert.equal(request.pkg, "org.example.list")
    assert.equal(requests.filter((r) => r.tap).length, 2)
  }
  check({ rows: rows(40) }, down("Item 24"), "pass", /^Found the expected label after 2 scrolls down\.$/, 2)
  check({ rows: rows(40), offset: 2600 }, up("Item 24"), "pass", /after 1 scroll up/, 1)
  check({ rows: [...rows(30), ["Send", "send"]] }, { action: "scroll", direction: "down", id: "send" }, "pass", /resource ID after/, 2)
  check({ rows: rows(40), lag: 4 }, down("Item 24"), "pass", /after 2 scrolls/, 2)
  check({ rows: rows(40), partial: 3 }, down("Item 24"), "pass", /after 2 scrolls/, 2)
  check({ rows: rows(40), load: 8 }, down("Item 24"), "pass", /after 2 scrolls/, 2)
})

test("a visible target needs no scroll and a cut one is only moved into view", () => {
  check({ rows: rows(40) }, down("Item 3"), "pass", /already on screen\. No scroll was needed/, 0)
  check({ rows: ["Item 1"] }, down("Item 1"), "pass", /already on screen/, 0)
  const { requests } = check({ rows: rows(40) }, down("Item 12"), "pass", /partly on screen/, 0)
  assert.deepEqual(requests.map((r) => r.act), ["show"])
  // An app can ignore that request. The part on screen can still be reached.
  check({ rows: rows(40), show: false }, down("Item 12"), "pass", /already on screen/, 0)
})

test("a missing target fails only at a proven end and stays inconclusive at the limit", () => {
  check({ rows: rows(40) }, down("Item 99"), "fail", /did not appear before the bottom .* Used 3 scrolls/, 3)
  check({ rows: rows(40), offset: 1500 }, up("Item 99"), "fail", /before the top/, 2)
  check({ rows: rows(40), offset: 2600 }, down("Item 1"), "fail", /nothing to scroll down/, 0)
  check({ rows: rows(4) }, down("Item 9"), "fail", /nothing to scroll down/, 0)
  // The exact label rule stays the same as for a tap.
  check({ rows: rows(40) }, down("item 24"), "fail", /before the bottom/, 3)
  check({ rows: rows(40) }, down("Item 40", { maxScrolls: 2 }), "inconclusive", /within 2 scrolls down\. There is more/, 2)
  check({ rows: rows(400) }, down("Item 399"), "inconclusive", /within 10 scrolls/, 10)
  // Reaching the end with the last allowed scroll is still a complete answer.
  check({ rows: rows(40) }, down("Item 99", { maxScrolls: 3 }), "fail", /before the bottom/, 3)
})

test("rows that load at the end are waited for, but not for long", () => {
  const phone = { rows: rows(20), more: rows(20, 21) }
  check({ ...phone, more_after: 1.5 }, down("Item 38"), "pass", /after 3 scrolls/, 3)
  check({ ...phone, more_after: 30 }, down("Item 38"), "fail", /before the bottom/, 1)
})

test("ambiguous, stuck, moving and changed screens never pass or keep scrolling", () => {
  const list = rows(40)
  check({ rows: list.with(20, "Twin").with(21, "Twin") }, down("Twin"), "inconclusive", /More than one control matched/, 1)
  check({ rows: list, stuck: true }, down("Item 24"), "inconclusive", /content did not move/, 1)
  check({ rows: list, vanish: 1 }, down("Item 24"), "inconclusive", /disappeared/, 1)
  check({ rows: list, popup: 1 }, down("Item 24"), "inconclusive", /permission prompt is blocking/, 1)
  check({ rows: list, leaves: 1 }, down("Item 24"), "fail", /did not stay in the foreground/, 1)
  check({ rows: list, popup: 0 }, down("Item 3"), "inconclusive", /permission prompt/, 0)
  check({ rows: list, partial: 1 }, down("Item 3"), "inconclusive", /could not inspect/, 0)
  // Requests refused as stale are repeated a few times, then given up.
  check({ rows: list, moves: 2 }, down("Item 24"), "pass", /after 2 scrolls/, 4)
  check({ rows: list, moves: 50 }, down("Item 24"), "inconclusive", /kept changing/, 4)
  // Movement elsewhere on the screen does not hide a settled list.
  check({ rows: list, animate: true }, down("Item 24"), "pass", /after 2 scrolls/, 2)
  check({ animate: true }, down("Item 24"), "inconclusive", /kept moving/, 0)
})

test("a match under a system bar is never accepted as reachable", () => {
  const bars = [[0, 1010, 540, 1140]]
  const steps: Step[] = [down("Item 12"), { action: "tap", label: "Item 12" }, { action: "visible", label: "Opened Item 12" }]
  // A list padded for the bar brings the row into the clear on the next page.
  const padded = run({ rows: rows(40), bars, pad: 90 }, steps)
  assert.deepEqual(padded.results.map((r) => r.status), ["pass", "pass", "pass"], padded.last.reason)
  assert.equal(padded.scrolls, 1)
  check({ rows: rows(40), bars }, down("Item 12"), "inconclusive", /stayed under a system bar/, 3)
  check({ rows: rows(12), bars, show: false }, down("Item 12"), "inconclusive", /stayed under/, 1)
  check({ rows: rows(12), bars: [[0, 500, 540, 1140]] }, down("Item 9"), "inconclusive", /the keyboard/, 1)
})

test("only one area that moves up and down is scrolled, and within settles a choice", () => {
  const phone = { rows: rows(40), side: true }
  check(phone, down("Item 24"), "pass", /after 2 scrolls/, 2)
  check({ ...phone, second: true }, down("Item 24"), "inconclusive", /More than one area can scroll/, 0)
  check({ ...phone, second: true }, down("Item 3"), "pass", /already on screen/, 0)
  check({ ...phone, second: true }, down("Item 24", { within: "items" }), "pass", /after 2 scrolls/, 2)
  check(phone, down("Item 24", { within: "absent" }), "fail", /named scrolling area did not appear/, 0)
  // The same label outside the named area is not the intended row.
  check({ rows: rows(40), header: ["Item 24"] }, down("Item 24"), "pass", /already on screen/, 0)
  check({ rows: rows(40), header: ["Item 24"] }, down("Item 24", { within: "items" }), "pass", /after 2 scrolls/, 2)
  const generic = { rows: rows(40), kind: "androidx.recyclerview.widget.RecyclerView", ways: ["down", "up"] }
  check({ ...generic, size: [40, 1] }, down("Item 24"), "pass", /after 2 scrolls/, 2)
  check(generic, down("Item 24"), "pass", /after 2 scrolls/, 2)
  check({ ...generic, size: [1, 40] }, down("Item 24"), "fail", /nothing to scroll down/, 0)
  check({ ...generic, kind: "androidx.viewpager.widget.ViewPager" }, down("Item 24"), "fail", /nothing to scroll/, 0)
  // A grid goes the way its hidden rows or columns go.
  const grid = (rows: number, columns: number) => String.raw`
import runpy
d = runpy.run_path("src/android/device/check.py")
area = dict(depth=0, ways=["down"], rows=${rows}, columns=${columns}, **{"class": "x.RecyclerView"})
cells = [dict(depth=1, bounds=[x, y, x + 200, y + 400]) for y in (0, 400) for x in (0, 200)]
print(d["vertical"](area, [area] + cells))`
  for (const [rows, columns, expected] of [[9, 2, "True"], [2, 9, "False"], [9, 9, "None"], [2, 2, "None"]] as const)
    assert.equal(spawnSync("python3", ["-ISB", "-c", grid(rows, columns)], { cwd: root, encoding: "utf8" }).stdout.trim(), expected)
  // One child gives no evidence of the direction.
  check({ ...generic, rows: ["Page 1", "Page 2"], height: 1000 }, down("Page 2"), "inconclusive", /Could not confirm/, 0)
})

function report(steps: Step[], observations: Observation[], id: string, error?: string) {
  const journey = parse(steps).data!
  const plan: AndroidPlan = {
    name: "list", title: "List", package: journey.package, version: "1.0", size: 100,
    identity: hash("journey"), sha256: hash("build"),
    steps: steps.map((step) => ({ action: step.action, title: stepTitle(step) })),
  }
  return phoneResult(id, plan, { observations, ...(error && { error }) }, "proof/01/", !!error).target
}

test("reports name the scroll, keep its screen and cannot turn a stopped scroll into a pass", () => {
  const image = new PNG({ width: 540, height: 1140 })
  image.data.fill(0x55)
  const png = PNG.sync.write(image)
  const steps = [down("Item 24", { maxScrolls: 2 }), { action: "visible", label: "Item 24" }] as Step[]
  const measure = (phone: object, error?: string) => {
    const id = randomUUID()
    mkdirSync(phoneDir(id), { recursive: true })
    const { results, frames, code } = run(phone, steps, png.toString("base64"))
    const observations = results.map((r, i): Observation => {
      const image = "0" + (i + 1) + ".png"
      writeFileSync(join(phoneDir(id), image), Buffer.from(r.png, "base64"))
      return { index: r.index, title: stepTitle(steps[i]!), status: r.status, reason: r.reason, image }
    })
    return { target: report(steps, observations, id, error), frames, code }
  }
  const pass = measure({ rows: rows(40) }).target
  assert.equal(pass.verdict, "pass")
  assert.equal(pass.rows[0]!.title, "Scroll down to “Item 24”")
  assert.match(pass.rows[0]!.reason!, /after 2 scrolls down/)
  assert(pass.rows[0]!.screen)
  const missing = measure({ rows: rows(20) }).target
  assert.deepEqual([missing.verdict, missing.rows[0]!.status, missing.rows[1]!.status], ["fail", "fail", "inconclusive"])
  // Stopping kills the device process. Only its start was ever reported.
  const stopped = measure({ rows: rows(40), kill: 2 }, "Android journey cancelled.")
  assert.equal(stopped.code, 9)
  assert.deepEqual(stopped.frames, [{ index: 0, started: true }])
  assert.equal(stopped.target.verdict, "cancelled")
  assert(stopped.target.rows.every((r) => r.status === "cancelled" && !r.screen))
})

test("the bundled list journey is valid", () => {
  const journey = journeySchema.parse(JSON.parse(readFileSync(join(root, "examples/android/list/journey.json"), "utf8")))
  assert(journey.steps.some((s) => s.action === "scroll"))
})

// Opt in with an APK built by examples/android/list/build.sh. Each journey
// starts its own private phone, so this needs the Android SDK and either KVM
// on Linux or Hypervisor.framework on an Apple Silicon Mac.
const apk = process.env.QA_TEST_ANDROID_LIST_APK
if (apk) {
  const real = async (steps: Step[], signal: AbortSignal) => {
    const output = mkdtempSync(join(temp, "list-"))
    const { sha256 } = await inspectApk(apk)
    const journey = { title: "List", package: "org.qa.list", steps }
    const result = await runJourney({ apk, sha256, journey, output, signal })
    for (const [i, o] of result.observations.entries()) {
      assert.equal(o.title, stepTitle(steps[i]!))
      assert.equal(readFileSync(join(output, o.image!)).readUInt32BE(16), 540)
    }
    return result
  }
  const timeout = 660_000
  test("A real list and a long form scroll to the intended control and act on it", { timeout }, async (t) => {
    const { steps } = journeySchema.parse(JSON.parse(readFileSync(join(root, "examples/android/list/journey.json"), "utf8")))
    const { error, observations } = await real(steps, t.signal)
    assert.equal(error, undefined, JSON.stringify(observations.at(-1)))
    assert.deepEqual(observations.map((o) => o.status), steps.map(() => "pass"), JSON.stringify(observations.at(-1)))
    observations.forEach((o, i) => {
      if (steps[i]!.action === "scroll") t.diagnostic(o.title + " · " + o.reason)
    })
    assert.match(observations[0]!.reason, /No scroll was needed/)
    assert.match(observations[1]!.reason, /after \d+ scrolls? down/)
  })
  for (const [name, step, status, reason] of [
    ["missing row", down("Parcel 99", { maxScrolls: 20 }), "fail", /before the bottom/],
    ["repeated label", down("Shared label"), "inconclusive", /More than one control/],
    ["low limit", down("Parcel 60", { maxScrolls: 1 }), "inconclusive", /There is more to scroll/],
  ] as const)
    test("A real list does not pass with a " + name, { timeout }, async (t) => {
      const { observations } = await real([step, { action: "visible", label: "Parcels" }], t.signal)
      assert.equal(observations.length, 1)
      assert.equal(observations[0]!.status, status, observations[0]!.reason)
      assert.match(observations[0]!.reason, reason)
    })
}
