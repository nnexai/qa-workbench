import assert from "node:assert/strict"
import test from "node:test"
import { button, capture, record } from "./fixture.mjs"
import { days, editMeal, january, meal, mealLabel } from "./days.mjs"

const monday = january.day
const tuesday = "Dienstag, 5. Januar"
const status = (page, day, value) => button(page, `${day}: Status ${value}. Antippen zum Weiterschalten`)

async function start(t, otherDay) {
  const { alex, db, desktop, origin } = await days(t)
  await editMeal(alex, january)
  if (otherDay) {
    await status(alex, tuesday, "Offen").click()
    await status(alex, tuesday, "Geplant").waitFor()
  }
  const sam = await desktop()
  await button(sam, mealLabel(january)).waitFor()
  const started = performance.now()
  await status(alex, monday, "Geplant").click()
  const undo = button(alex, "Rückgängig")
  await undo.waitFor()
  await status(sam, monday, "Gekocht").waitFor()
  const elapsed = () => Math.round(performance.now() - started)
  return { alex, sam, db, origin, undo, elapsed }
}

async function changeMonday(sam) {
  await status(sam, monday, "Gekocht").click()
  await status(sam, monday, "Auswärts").waitFor()
  return meal(sam).getAttribute("aria-label")
}

// Hold just this real request at the sender. Both edits go to the
// same local server, and the browser receives its actual response.
async function holdUndo(alex, undo, origin, whilePending) {
  let release
  const gate = new Promise((resolve) => {
    release = resolve
  })
  const route = origin + "/api/cooking/**"
  await alex.route(route, async (intercepted) => {
    await gate
    await intercepted.continue()
  }, { times: 1 })
  let request
  try {
    const [post] = await Promise.all([alex.waitForRequest(route), undo.click()])
    request = post
    assert(["POST", "PATCH"].includes(request.method()))
    await whilePending()
  } finally {
    release()
  }
  const response = await request.response()
  assert(response)
  assert.equal(await response.finished(), null)
  return response.status()
}

async function conflict(t, kind) {
  const otherDay = kind === "independent"
  const { alex, sam, db, origin, undo, elapsed } = await start(t, otherDay)
  const name = "conflict-" + kind
  const history = () => db.prepare(`
    SELECT m.weekday, a.actor_user_id AS actor, json_extract(a.payload_json, '$.after.status') AS status
    FROM action_log a JOIN cooking_day m ON m.id = a.entity_id
    WHERE a.action_type = 'cooking.update' ORDER BY a.id LIMIT 6
  `).all()
  const rows = () => db.prepare(`
    SELECT date, status, assigned_user_id AS cook, dish_name AS dish, calories, note
    FROM cooking_day WHERE status != 'unassigned' ORDER BY date LIMIT 3
  `).all()

  let before, expectedLabel, offered, elapsedMs, httpStatus
  if (kind === "pending") {
    elapsedMs = elapsed()
    httpStatus = await holdUndo(alex, undo, origin, async () => {
      expectedLabel = await changeMonday(sam)
      before = rows()
      await capture(sam, name)
    })
  } else {
    if (otherDay) {
      await status(sam, tuesday, "Geplant").click()
      await status(alex, tuesday, "Gekocht").waitFor()
      expectedLabel = mealLabel(january)
    } else {
      expectedLabel = await changeMonday(sam)
      await status(alex, monday, "Auswärts").waitFor()
    }
    await capture(alex, name)
    before = rows()
    elapsedMs = elapsed()
    offered = await undo.isVisible()
    if (offered) {
      await undo.click()
      await undo.waitFor({ state: "hidden" })
    }
  }

  await sam.reload()
  await button(sam, "Sam, aktive Identität. Profil bearbeiten").waitFor()
  const reloaded = await meal(sam).getAttribute("aria-label")
  await capture(sam, name + "-reload")
  const after = rows()
  const actions = history()
  const edits = actions.map((a) => [a.weekday, a.actor, a.status])
  record(name, { elapsedMs, offered, httpStatus, expectedLabel, reloaded, before, after, actions })
  assert(elapsedMs < 4500, "Too close to the five-second expiry to measure undo")
  if (otherDay) {
    assert.equal(offered, true, "Tuesday’s edit removed Monday’s undo")
    assert.deepEqual(before.map((r) => r.status), ["cooked", "cooked"])
    assert.deepEqual(after, [{ ...before[0], status: "assigned" }, before[1]])
    assert.deepEqual(edits, [
      [0, 1, "assigned"], [1, 1, "assigned"], [0, 1, "cooked"], [1, 2, "cooked"], [0, 1, "assigned"],
    ])
  } else {
    assert.equal(before[0].status, "eating_out")
    assert.deepEqual(after, before, "Alex’s stale undo replaced Sam’s newer meal status")
    assert.deepEqual(edits, [
      [0, 1, "assigned"], [0, 1, "cooked"], [0, 2, "eating_out"],
    ])
    if (kind === "visible") assert.equal(offered, false, "Undo still offered after Sam’s status appeared")
    if (kind === "pending") assert([200, 204, 409, 412].includes(httpStatus), "Unexpected undo response")
  }
  assert.equal(reloaded, expectedLabel)
}

test("Alex’s undo disappears after Sam’s newer meal status arrives", (t) => conflict(t, "visible"))
test("An undo in transit cannot overwrite Sam’s newer meal status", (t) => conflict(t, "pending"))
test("Sam’s Tuesday edit leaves Monday’s undo available and Tuesday intact", (t) => conflict(t, "independent"))
