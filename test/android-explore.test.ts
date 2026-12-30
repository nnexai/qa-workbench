import { temp } from "./support.ts"
import { addJourney, apk, simulatedPhone } from "./phone-suite-fixture.ts"
import assert from "node:assert/strict"
import { readFileSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { test } from "node:test"
import { androidCommand } from "../src/android/cli.ts"
import { exploration, selector } from "../src/android/explore-agent.ts"
import { androidList, configured } from "../src/android/registry.ts"
import { journeySchema } from "../src/android/spec.ts"
import { open } from "../src/verify/jobs.ts"

const choices = [{ action: "tap", label: "Notes" }, { action: "tap", id: "open_folder" }]
const offer = { choices }
const found = { found: true }
const flush = () => new Promise((resolve) => setImmediate(resolve))

test("only acknowledged actions enter a route, regardless of what the agent picked", async () => {
  const agent = exploration(2, selector("Open the folder"))
  const answers: string[] = []
  const receive = (msg: unknown) => agent.receive(msg, (s) => answers.push(s), assert.fail)
  receive(offer)
  assert.throws(() => receive(found))
  await flush()
  assert.deepEqual(answers, ["1\n"])
  assert.throws(() => receive({ acted: 0 }))
  assert.throws(() => receive(offer))
  receive({ acted: 1 })
  assert.equal(agent.path, undefined)
  receive({ choices: [{ action: "back" }] })
  await flush()
  // The target appeared while choosing, so the device did not go back.
  receive(found)
  assert.deepEqual(agent.path, [choices[1]])
  assert.throws(() => receive(found))
  assert.throws(() => receive({ acted: 0 }))
})

test("only one index can come back, the agent has no tool or unbounded fallback", async () => {
  const errors: string[] = []
  const agent = exploration(1, async () => 2)
  const receive = (msg: unknown) => agent.receive(msg, assert.fail, (e) => errors.push(e))
  for (const bad of [[], [choices[0], choices[0]], [{ action: "back" }], [{ action: "type", text: "private" }],
    [{ action: "tap", label: "Okay", path: "/" }], [{ action: "tap", id: "a b" }], Array(19).fill(choices[0])])
    assert.throws(() => receive({ choices: bad }))
  receive(offer)
  await flush()
  assert.equal(errors.length, 1)
  assert.equal(agent.path, undefined)

  const declined = exploration(1, async () => -1)
  declined.receive(offer, (r) => assert.equal(r, "-1\n"), assert.fail)
  await flush()
  assert.throws(() => declined.receive(found, assert.fail, assert.fail))
  declined.receive({ stopped: "declined" }, assert.fail, assert.fail)
  assert.equal(declined.path, undefined)
  assert.match(declined.error!, /stopped/)

  const limited = exploration(1, async () => 0)
  limited.receive(offer, (r) => assert.equal(r, "0\n"), assert.fail)
  await flush()
  limited.receive({ acted: 0 }, assert.fail, assert.fail)
  assert.throws(() => limited.receive(offer, assert.fail, assert.fail))
})

test("offline exploration requires a goal and rejects incomplete staging or write approvals", async () => {
  for (const args of [["--visible", "Desk"], ["--agent"], ["--agent", "--visible", "Desk", "--max-steps", "13"],
    ["--agent", "--visible", "Desk", "--visible-id", "booking"], ["--agent", "--visible", "Desk", "--allow-commit"],
    ["--agent", "--visible", "Desk", "--staging", "routes.json"], ["--agent", "--visible", "Desk", "--replace"]])
    await assert.rejects(androidCommand(["explore", "desk", ...args]), (e) =>
      e instanceof Error && !/Register an Android journey/.test(e.message))
})

test("an offline proposal becomes a new saved test and an independently measured replay", { timeout: 60000 }, async (t) => {
  const prev = process.exitCode
  t.after(() => { process.exitCode = prev })
  simulatedPhone(undefined, t)
  const path = join(temp, "sdk/emulator/phone.py")
  // The simulated SDK answers the discovery prompt, then uses its normal
  // scripted checks on a second disposable phone. A replay can still fail.
  const source = readFileSync(path, "utf8")
  writeFileSync(path, source.replace("for index, step in enumerate", String.raw`
if plan.get("explore"):
    assert not plan.get("guest") and "staging" not in plan
    assert len(plan["steps"]) == 1 and plan["steps"][0]["action"] == "visible"
    if plan["steps"][0]["label"] == "Absent":
        out(stopped="no-route")
    else:
        out(choices=[dict(action="tap",label="Library"),dict(action="tap",label="Open folder")])
        assert input()=="1"
        out(acted=1)
        out(found=True)
    out(done=True)
    raise SystemExit(0)
for index, step in enumerate`))
  await addJourney("notes", apk("1", "Archive"), ["Home"])
  const sourceApp = configured("notes")
  const raw = apk("2")
  const fresh = ["explore", "--agent", "--apk", raw, "--hint", "folder", "--visible", "Folders"]
  await assert.rejects(androidCommand([...fresh, "notes"]), /NAME or --apk/)
  const proposed = await androidCommand(fresh)
  assert(proposed && "journey" in proposed)
  assert.equal(journeySchema.parse(proposed.journey).package, "org.qa.notes")
  const discover = (goal: string, ...args: string[]) => androidCommand(
    ["explore", "notes", "--agent", "--visible", goal, "--hint", "folder", ...args]) as Promise<any>
  const draft = await discover("Books")
  assert.equal(draft.status, "proposed")
  assert.equal(androidList().journeys.length, 1)
  assert.equal(draft.verdict, undefined)
  const missed = await discover("Absent", "--save-as", "unreachable")
  assert.equal(missed.status, "inconclusive")
  assert.equal(missed.saved, false)
  assert.equal(androidList().journeys.length, 1)
  for (const [goal, name, verdict] of [["Books", "books", "pass"], ["Archive", "archive", "fail"]] as const) {
    const saved = await discover(goal, "--save-as", name)
    assert.equal(saved.status, "replayed")
    assert.equal(saved.verdict, verdict)
    assert.equal(saved.view, "#runs/report/" + saved.id)
    const { verified } = await open(saved.id, true)
    assert.equal(verified?.result.verdict, verdict)
    assert.equal(verified?.result.items[0]?.proof?.verified, 2)
    assert.equal(configured(name).info.sha256, sourceApp.info.sha256)
    assert.deepEqual(configured(name).journey.steps, [
      { action: "tap", label: "Open folder" }, { action: "visible", label: goal },
    ])
    await assert.rejects(discover(goal, "--save-as", name), /already exists/)
  }
  assert.deepEqual(configured("notes"), sourceApp)
  const replay = await androidCommand([...fresh, "--save-as", "fresh"])
  assert(replay && "status" in replay && replay.status === "replayed")
  assert.equal(configured("fresh").info.version, "2")
  assert.equal(configured("fresh").journey.title, "Find Folders")
})
