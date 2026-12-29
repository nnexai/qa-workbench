import assert from "node:assert/strict"
import test from "node:test"
import { button, capture, planner, record } from "./fixture.mjs"

const title = "Bettwäsche wechseln"
const marker = "Einkauf planen"
const offer = (page) =>
  page.getByRole("region", { name: "Routinen" }).getByRole("button", { name: new RegExp(title) })
const offers = (page) =>
  offer(page).evaluateAll((buttons) =>
    buttons.map((b) => ({ label: b.innerText.replace(/\s+/g, " ").trim(), enabled: !b.disabled })),
  )
const task = (page, done = false, name = title) =>
  page.getByRole("button", {
    name: `${name}: als ${done ? "offen" : "erledigt"} markieren`,
    pressed: done,
    exact: true,
  })

async function together(t) {
  // Two adjacent future weeks avoid the server's automatic creation of due tasks
  // in the actual current week. The two browsers share a clock, not a session.
  const { db, open, origin } = await planner(t, "2035-01-02T12:00:00Z", "Woche wählen: KW 1, 01.01.–07.01.2035")
  const alex = await open(390)
  await button(alex, "Aufgaben").click()
  const events = []
  const sam = await open(1280, async (page) => {
    // Observe the planner's existing EventSource. Do not create another stream.
    const network = await page.context().newCDPSession(page)
    await network.send("Network.enable")
    network.on("Network.eventSourceMessageReceived", ({ eventName, data }) => {
      if (eventName !== "task.completed" && eventName !== "task.uncompleted") return
      const { id, actionId } = JSON.parse(data)
      events.push({ event: eventName, task: id, action: actionId })
    })
  })
  await button(sam, "Als Sam planen").click()
  await button(sam, "Sam, aktive Identität. Profil bearbeiten").waitFor()
  const next = async (week) => {
    await Promise.all([
      sam.waitForResponse(origin + "/api/week/2035/" + week),
      button(sam, "Nächste Woche").click(),
    ])
    await sam.getByRole("button", { name: new RegExp("^Woche wählen: KW " + week + ",") }).waitFor()
  }
  await next(2)
  // A separate week-2 task proves the replacement page actually rendered
  // before we count any absent offers after a reload.
  await sam.getByRole("textbox", { name: "Neue Aufgabe" }).fill(marker)
  await button(sam, "Aufgabe hinzufügen").click()
  await task(sam, false, marker).waitFor()

  await button(alex, "Routinen verwalten").click()
  const sheet = alex.getByRole("dialog", { name: "Routinen verwalten" })
  await button(sheet, "+ Routine").click()
  const editor = alex.getByRole("dialog", { name: "Neue Routine" })
  await editor.getByPlaceholder("Titel, z. B. Bad putzen").fill(title)
  await button(editor, "Alle 2 Wochen").click()
  await button(editor, "Offen").click()
  await button(editor, "Speichern").click()
  await sheet.getByText(title, { exact: true }).waitFor()
  await button(sheet, "Schließen").click()
  await offer(sam).filter({ hasText: "diese Woche" }).waitFor()
  await offer(alex).filter({ hasText: "bis nächste Woche" }).click()
  await task(alex).waitFor()
  await offer(sam).filter({ hasText: "offen aus KW 1" }).waitFor()
  assert.equal(await sam.getByRole("region", { name: "Offen aus KW 1" }).count(), 0)
  const [routine] = db.prepare(`
    SELECT id, interval_weeks AS interval, anchor_year AS year, anchor_week AS week, assign_mode AS mode
    FROM routine WHERE title = ? LIMIT 2
  `).all(title)
  assert.deepEqual(routine, { id: routine.id, interval: 2, year: 2035, week: 1, mode: "open" })
  const tasks = db.prepare(`
    SELECT id, routine_id AS routine, routine_period AS period, week_year AS year, week_number AS week,
           completed_at IS NOT NULL AS done, completed_by_user_id AS actor, carried_from_task_id AS source
    FROM task_entry WHERE title = ? ORDER BY id LIMIT 4
  `)
  const rows = () => tasks.all(title)
  const [picked] = rows()
  assert.deepEqual(rows(), [
    { id: picked.id, routine: routine.id, period: 0, year: 2035, week: 1, done: 0, actor: null, source: null },
  ])
  return { alex, sam, db, routine, rows, picked, events, next, origin }
}

test("Sam moves Alex’s open chore once and the next fortnight has its own task", async (t) => {
  const { alex, sam, db, routine, rows, picked, next } = await together(t)
  await offer(sam).click()
  await task(sam).waitFor()
  await task(alex).waitFor({ state: "hidden" })
  const duplicateOffers = await offers(sam)
  await capture(sam, "routine-moved")
  await task(sam).click()
  await task(sam, true).waitFor()
  const moved = rows()
  await next(3)
  await offer(sam).filter({ hasText: "bis nächste Woche" }).click()
  await task(sam).waitFor()
  await capture(sam, "routine-next")
  const periods = rows()
  const log = db.prepare(`
    SELECT action_type AS action, entity_id AS task, actor_user_id AS actor
    FROM action_log WHERE entity_type = 'task' AND entity_id = ? ORDER BY id LIMIT 4
  `).all(picked.id)
  record("routine-periods", { routine, picked, duplicateOffers, moved, periods, log })
  assert.deepEqual(duplicateOffers, [], "Sam is offered a routine that is already on this week’s list")
  assert.deepEqual(moved, [{ ...picked, week: 2, done: 1, actor: 2 }])
  assert.equal(periods.length, 2)
  assert.notEqual(periods[1].id, picked.id)
  assert.deepEqual(periods, [...moved, { ...picked, id: periods[1].id, period: 1, week: 3 }])
  assert.deepEqual(log, [
    { action: "task.create", task: picked.id, actor: 1 },
    { action: "task.update", task: picked.id, actor: 2 },
    { action: "task.complete", task: picked.id, actor: 2 },
  ])
})

test("Sam sees next week’s offer disappear and return while Alex completes and reopens the chore", async (t) => {
  const { alex, sam, routine, rows, picked, events, next, origin } = await together(t)
  async function observe(done) {
    await task(alex, !done).click()
    await task(alex, done).waitFor()
    if (done) await capture(alex, "alex-done")
    const label = done ? "done" : "reopened"
    await offer(sam)
      .waitFor({ state: done ? "hidden" : "visible", timeout: 3000 })
      .catch((e) => {
        if (e.name !== "TimeoutError") throw e
      })
    await task(sam, false, marker).waitFor()
    const live = await offers(sam)
    await capture(sam, "sam-" + label + "-live")
    await Promise.all([sam.waitForResponse(origin + "/api/events"), sam.reload()])
    await button(sam, "Sam, aktive Identität. Profil bearbeiten").waitFor()
    await next(2)
    await task(sam, false, marker).waitFor()
    const reloaded = await offers(sam)
    await capture(sam, "sam-" + label + "-reload")
    return { live, reloaded, stored: rows() }
  }
  const done = await observe(true)
  const reopened = await observe(false)
  record("routine-live", { routine, picked, events, done, reopened })
  assert.deepEqual(events.map((e) => [e.event, e.task]), [
    ["task.completed", picked.id],
    ["task.uncompleted", picked.id],
  ])
  assert.deepEqual(done.stored, [{ ...picked, done: 1, actor: 1 }])
  assert.deepEqual(reopened.stored, [picked])
  assert.deepEqual(done.reloaded, [])
  assert.equal(reopened.reloaded.length, 1)
  assert.match(reopened.reloaded[0].label, /offen aus KW 1/)
  assert.equal(reopened.reloaded[0].enabled, true)
  assert.deepEqual(
    [done.live, reopened.live],
    [done.reloaded, reopened.reloaded],
    "Sam’s week 2 routine offer disagrees with a reload after Alex changes completion in week 1",
  )
})
