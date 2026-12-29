import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { writeFileSync } from "node:fs"
import { join } from "node:path"
import test from "node:test"

const artifact = (name) => join(process.env.QA_ARTIFACTS, name)
const save = (name, value) => writeFileSync(artifact(name), JSON.stringify(value, null, 2) + "\n")

function play(args, commands) {
  const input = commands?.map((c) => JSON.stringify(c)).join("\n") ?? ""
  const output = execFileSync(
    process.execPath,
    ["scripts/run-playtest.mjs", ...args, ...(commands ? ["--stdin"] : [])],
    { encoding: "utf8", input, maxBuffer: 16 * 1024 * 1024, timeout: 45_000 },
  )
  const rows = output
    .trim()
    .split("\n")
    .map((line) => JSON.parse(line))
  assert.equal(rows.length, commands?.length ?? 1, "one reply per command")
  return rows
}

function score(row) {
  return {
    tick: row.tick,
    ms: row.elapsedMs,
    winner: row.result,
    reason: row.reason,
    hp: [row.p1.hp, row.p2.hp],
    points: [row.p1.points, row.p2.points],
  }
}

test("Foundry duel destroys buildings with blasts and replays every tick from inputs alone", () => {
  const options = ["--seed", "7", "--p1", "aggressive_attacker", "--p2", "fortress_engineer", "--dt", "50"]
  const [live] = play([...options, "--trace", "--full"])
  const { setup, tick, trace } = live
  // Strip every reported event, score and outcome. The second process must reconstruct them.
  const inputs = { setup, tick, trace: trace.map(({ tick, intents }) => ({ tick, intents })) }
  const path = artifact("duel-inputs.json")
  writeFileSync(path, JSON.stringify(inputs) + "\n")
  const [replay] = play(["--replay", path, "--trace", "--full"])
  const destroyed = trace.flatMap((f) =>
    f.events.filter((e) => e.type === "building_destroyed").map((e) => ({ tick: f.tick, ...e })),
  )
  save("duel.json", {
    setup,
    live: score(live),
    replay: score(replay),
    counts: live.counts,
    replayRemaining: replay.replayRemaining,
    destroyed,
  })

  assert.deepEqual(setup, {
    scenario: "arena",
    seed: 7,
    dtMs: 50,
    p1: "aggressive_attacker",
    p2: "fortress_engineer",
  })
  assert.equal(live.elapsedMs, tick * setup.dtMs)
  assert.ok(live.elapsedMs < 300_000, "a full duel must resolve before the five-minute limit")
  assert.equal(live.reason, "defeat", "this pairing exercises the knockout path")
  assert.ok(["p1", "p2"].includes(live.result))
  assert.ok(live[live.result].hp > 0 && live[live.result === "p1" ? "p2" : "p1"].hp <= 0)
  assert.ok(live.counts.player_redeployed > 0, "exercise a home respawn before knockout")
  assert.ok(destroyed.length > 0 && destroyed.length === live.counts.building_destroyed)
  for (const e of destroyed) {
    assert.equal(e.source, "explosion", e.buildingId)
    const blasts = trace[e.tick - 1].events.filter((event) => event.type === "explosion_started")
    assert.ok(
      blasts.some((b) => b.reachedCells.some((c) => c.col === e.cell.col && c.row === e.cell.row)),
      `No blast reached ${e.buildingId} on tick ${e.tick}`,
    )
  }
  assert.equal(trace.length, tick)
  assert.equal(replay.replayRemaining, 0)
  assert.equal(replay.trace.length, tick)
  for (let i = 0; i < tick; i++) {
    assert.equal(trace[i].tick, i + 1)
    assert.deepEqual(replay.trace[i], trace[i], `Replay diverged on tick ${i + 1}`)
  }
  assert.deepEqual(score(replay), score(live))
  assert.deepEqual(replay.snapshot, live.snapshot, "final world including bases, fire and loadouts")
})

test("One build press decides the north relay, swapping seats flips the winner and a counterbuild blocks scoring", () => {
  const [start, built, pending, ended, stopped] = play(
    ["--scenario", "relay", "--dt", "50", "--trace"],
    [{ ticks: 0 }, { p1: { build: true } }, { ticks: 38 }, { ticks: 1 }, { ticks: 10 }],
  )
  const trace = [built, pending, ended].flatMap((row) => row.trace)
  const recording = { setup: start.setup, tick: ended.tick, trace }
  // Leave the original events in place. Correct playback must recompute them from the new inputs.
  writeFileSync("/tmp/relay.json", JSON.stringify(recording))
  const [blocked] = play(["--replay", "/tmp/relay.json"], [{ p2: { build: true }, ticks: 40 }])
  const mirrored = trace.map((f) => ({ ...f, intents: { p1: f.intents.p2, p2: f.intents.p1 } }))
  writeFileSync("/tmp/mirror.json", JSON.stringify({ ...recording, trace: mirrored }))
  const [flipped] = play(["--replay", "/tmp/mirror.json"])
  const rows = { start, built, pending, ended, stopped, flipped, blocked }
  save(
    "relay.json",
    Object.fromEntries(
      Object.entries(rows).map(([label, row]) => [
        label,
        {
          ...score(row),
          north: row.relays.NORTH,
          energy: [row.p1.energy, row.p2.energy],
          events: row.events,
        },
      ]),
    ),
  )

  assert.equal(start.relays.NORTH, "contested")
  assert.equal(built.relays.NORTH, "p1")
  assert.equal(start.p1.energy - built.p1.energy, 6)
  assert.equal(built.p2.energy, start.p2.energy)
  assert.deepEqual([pending.tick, pending.result, pending.p1.points, pending.p2.points], [39, null, 3, 3])
  assert.deepEqual(score(stopped), score(ended), "additional inputs must not modify a finished match")
  const result = (row) => [row.tick, row.result, row.reason, row.p1.points, row.p2.points, row.relays.NORTH]
  assert.deepEqual(result(ended), [40, "p1", "relay", 4, 3, "p1"])
  assert.deepEqual(result(flipped), [40, "p2", "relay", 3, 4, "p2"])
  assert.deepEqual(result(blocked), [40, null, null, 3, 3, "contested"])
  assert.equal(blocked.counts.relay_scored ?? 0, 0)
})
