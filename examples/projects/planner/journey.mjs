import assert from "node:assert/strict"
import test from "node:test"
import { button, capture, planner, record } from "./fixture.mjs"

const title = "Bücher zurückbringen"
const carry = (page) => button(page.getByRole("region", { name: "Offen aus KW 53" }), title)
const toggle = (page, done) =>
  page.getByRole("button", {
    name: `${title}: als ${done ? "offen" : "erledigt"} markieren`,
    pressed: done,
    exact: true,
  })

async function carryAcrossNewYear(t) {
  const { db, open, origin } = await planner(t, "2027-01-05T12:00:00Z", "Woche wählen: KW 1, 04.01.–10.01.2027")
  // Both clients see the offer before Sam accepts it. Alex stays on the page
  // throughout the copy so the test observes the live update.
  const alex = await open(390)
  await button(alex, "Aufgaben").click()
  await Promise.all([
    alex.waitForResponse(origin + "/api/week/2026/53"),
    button(alex, "Vorherige Woche").click(),
  ])
  await button(alex, "Woche wählen: KW 53, 28.12.–03.01.2027").waitFor()
  await alex.getByRole("textbox", { name: "Neue Aufgabe" }).fill(title)
  await button(alex, "Aufgabe hinzufügen").click()
  await toggle(alex, false).waitFor()
  await button(alex, "Nächste Woche").click()
  await carry(alex).waitFor()
  assert.equal(await toggle(alex, false).count(), 0)
  const sam = await open(1280)
  await button(sam, "Als Sam planen").click()
  await button(sam, "Sam, aktive Identität. Profil bearbeiten").waitFor()
  await carry(sam).click()
  await toggle(sam.getByRole("region", { name: "Alex", exact: true }), false).waitFor()
  await toggle(alex.getByRole("region", { name: "Meine Aufgaben" }), false).waitFor()
  return { db, alex, sam }
}

test("Week 53 → week 1 preserves the assignee, completion and reopening across two clients", async (t) => {
  const { db, alex, sam } = await carryAcrossNewYear(t)
  const tasks = db.prepare(`
    SELECT id, week_year, week_number, assigned_user_id, carried_from_task_id,
           completed_at IS NOT NULL AS done, completed_by_user_id
    FROM task_entry WHERE title = ? ORDER BY id LIMIT 3
  `)
  await toggle(sam, false).click()
  await toggle(alex, true).waitFor()
  await toggle(sam, true).waitFor()
  await capture(sam, "01-sam-completed-desktop")
  const completed = tasks.all(title)
  assert.equal(completed.length, 2, "Expected exactly the original task and one copy")
  const [source, copy] = completed
  assert.deepEqual(source, {
    id: source.id,
    week_year: 2026,
    week_number: 53,
    assigned_user_id: 1,
    carried_from_task_id: null,
    done: 0,
    completed_by_user_id: null,
  })
  assert.deepEqual(copy, {
    id: copy.id,
    week_year: 2027,
    week_number: 1,
    assigned_user_id: 1,
    carried_from_task_id: source.id,
    done: 1,
    completed_by_user_id: 2,
  })

  await alex.reload()
  await toggle(alex, true).click()
  await toggle(sam, false).waitFor()
  await alex.reload()
  await toggle(alex, false).waitFor()
  await capture(alex, "02-alex-reopened-mobile")
  const reopened = tasks.all(title)
  const history = db
    .prepare(
      `
    SELECT action_type AS action, actor_user_id AS actor, entity_id AS task
    FROM action_log WHERE entity_type = 'task' ORDER BY id LIMIT 5
  `,
    )
    .all()
  record("task-history", { completed, reopened, history })
  assert.deepEqual(reopened, [source, { ...copy, done: 0, completed_by_user_id: null }])
  assert.deepEqual(history, [
    { action: "task.create", actor: 1, task: source.id },
    { action: "task.copy", actor: 2, task: copy.id },
    { action: "task.complete", actor: 2, task: copy.id },
    { action: "task.uncomplete", actor: 1, task: copy.id },
  ])
})

test("A task carried over by Sam stops being offered to Alex without a reload", async (t) => {
  const { alex, db } = await carryAcrossNewYear(t)
  await carry(alex)
    .waitFor({ state: "hidden", timeout: 3000 })
    .catch((error) => {
      if (error.name !== "TimeoutError") throw error
    })
  const liveOffers = await carry(alex).count()
  await capture(alex, "03-alex-live-offers")
  await alex.reload()
  await button(alex, "Aufgaben").click()
  await toggle(alex, false).waitFor()
  const reloadedOffers = await carry(alex).count()
  await capture(alex, "04-alex-reloaded-offers")
  const copies = db
    .prepare("SELECT count(*) FROM task_entry WHERE carried_from_task_id IS NOT NULL")
    .pluck()
    .get()
  record("carry-over", { liveOffers, reloadedOffers, copies })
  assert.equal(copies, 1)
  assert.equal(reloadedOffers, 0, "A carried task is still offered after reload")
  assert.equal(liveOffers, 0, "Alex still sees the carry-over button alongside the copied task until reload")
})
