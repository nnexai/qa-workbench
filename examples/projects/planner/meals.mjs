import assert from "node:assert/strict"
import test from "node:test"
import { button, capture, record } from "./fixture.mjs"
import { blank, days, december, editMeal, january, meal, mealLabel } from "./days.mjs"

function meals(db) {
  return db.prepare(`
    SELECT id, date, week_year AS year, week_number AS week, weekday, status,
           assigned_user_id AS cook, dish_name AS dish, calories, note
    FROM cooking_day WHERE status != 'unassigned' ORDER BY date LIMIT 3
  `).all()
}

function history(db) {
  return db.prepare(`
    SELECT actor_user_id AS actor, entity_id AS meal, json_extract(payload_json, '$.after.status') AS status
    FROM action_log WHERE action_type = 'cooking.update' ORDER BY id LIMIT 4
  `).all()
}

const expected = (id, { date, year, week, cookId, dish, calories, note }, status) => ({
  id, date, year, week, weekday: 0, status, cook: cookId, dish, calories, note,
})

test("Sam edits the new Monday meal without changing Alex’s plan in week 53", async (t) => {
  const { alex, desktop, switchWeek, db } = await days(t)
  await switchWeek(alex, december)
  await button(alex, blank(december)).waitFor()
  await editMeal(alex, december)
  await switchWeek(alex, january)
  await button(alex, blank(january)).waitFor()
  await editMeal(alex, january)
  const planned = meals(db)
  const [old, current] = planned
  assert.equal(planned.length, 2)
  assert.notEqual(old.id, current.id)

  // Sam loads an existing entry here. First saves into an already open
  // week are measured separately so they cannot mask an edit regression.
  const sam = await desktop()
  await button(sam, mealLabel(january)).waitFor()
  const revised = { ...january, calories: 495, note: "Mit Sesam" }
  await editMeal(sam, revised, "Gekocht")
  await button(alex, mealLabel(revised, "Gekocht")).waitFor()
  await switchWeek(sam, december)
  await button(sam, mealLabel(december)).waitFor()
  await capture(sam, "meal-december")
  await alex.reload()
  await button(alex, "Kochen").click()
  await button(alex, mealLabel(revised, "Gekocht")).waitFor()
  await capture(alex, "meal-january")
  const edited = meals(db)
  const actions = history(db)
  record("meal-weeks", { planned, edited, actions })
  assert.deepEqual(planned, [expected(old.id, december, "assigned"), expected(current.id, january, "assigned")])
  assert.deepEqual(edited, [old, expected(current.id, revised, "cooked")])
  assert.deepEqual(actions, [
    { actor: 1, meal: old.id, status: "assigned" },
    { actor: 1, meal: current.id, status: "assigned" },
    { actor: 2, meal: current.id, status: "cooked" },
  ])
})

test("A quick status change and undo preserve the cook, dish, calories and note", async (t) => {
  const { alex, db } = await days(t)
  await editMeal(alex, january)
  const planned = meals(db)
  const status = (label) => button(alex, `${january.day}: Status ${label}. Antippen zum Weiterschalten`)
  await status("Geplant").click()
  await button(alex, "Rückgängig").waitFor()
  await status("Gekocht").waitFor()
  const cooked = meals(db)
  await button(alex, "Rückgängig").click()
  await status("Geplant").waitFor()
  await alex.reload()
  await button(alex, "Kochen").click()
  await status("Geplant").waitFor()
  const restored = meals(db)
  const actions = history(db)
  const label = await meal(alex).getAttribute("aria-label")
  await capture(alex, "meal-undo")
  record("meal-undo", { planned, cooked, restored, actions, label })
  const id = planned[0].id
  assert.deepEqual(planned, [expected(id, january, "assigned")])
  assert.deepEqual(cooked, [{ ...planned[0], status: "cooked" }])
  assert.deepEqual(restored, planned)
  assert.equal(label, mealLabel(january))
  assert.deepEqual(actions, ["assigned", "cooked", "assigned"].map((status) => ({ actor: 1, meal: id, status })))
})
