import { readFileSync } from "node:fs"
import { beforeEach, afterEach } from "node:test"
import { checked, identify } from "./worlds.mjs"

const input = process.env.QA_REPLAY_INPUT
if (input !== undefined) {
  const worlds = checked(JSON.parse(readFileSync(input, "utf8")))
  let active
  beforeEach(async (t) => {
    if (active || process.env.ONLINK_WORLD !== undefined)
      throw Error("Onlink replay requires one world at a time in each file.")
    active = t
    const name = identify(t.filePath, t.fullName ?? t.name)
    const world = worlds[name]
    // ONLINK_WORLD skips Onlink's native precondition. Recheck it using
    // this revision before giving the normal test its recorded world.
    const { loadWorld } = await import("/work/eastport-adapter.mjs")
    const { rehearse } = await import("/work/test/eastport-lab.mjs")
    const { postsAreUp } = await import("/work/test/eastport-worlds.mjs")
    const time = 1_700_001_120_000
    if (!postsAreUp(rehearse(loadWorld(world), { time, world }), world))
      throw Error("The recorded world no longer meets the opening conditions for " + name)
    process.env.ONLINK_WORLD = world
  })
  afterEach((t) => {
    if (active !== t) return
    delete process.env.ONLINK_WORLD
    active = undefined
  })
}
