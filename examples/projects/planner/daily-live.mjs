import assert from "node:assert/strict"
import test from "node:test"
import { button, capture, record } from "./fixture.mjs"
import { blank, days, december, editMeal, january, meal, mealLabel } from "./days.mjs"

const walk = (page) => page.getByRole("button", { name: /^Gassi am Montag,/ })
const walkLabel = (plan, who) => `Gassi am ${plan.day}: ${who}. Zuständigkeit auswählen.`
async function assign(page, plan, who) {
  await walk(page).click()
  await button(page.getByRole("dialog", { name: "Gassi am Montag" }), who).click()
  await button(page, walkLabel(plan, who)).waitFor()
}

async function firstSave(t, kind) {
  const { alex, desktop, switchWeek, db, origin } = await days(t)
  const cooking = kind === "meal"
  const row = cooking ? meal : walk
  const event = cooking ? "cooking.updated" : "dog.updated"
  const empty = cooking ? blank(january) : walkLabel(january, "Nicht zugewiesen")
  const planned = cooking ? mealLabel(january) : walkLabel(january, "Sam")
  const edited = cooking ? mealLabel(january, "Gekocht") : walkLabel(january, "Alex")
  const table = cooking ? "cooking_day" : "dog_duty_day"
  const rows = () =>
    db.prepare(`SELECT * FROM ${table} WHERE assigned_user_id IS NOT NULL ORDER BY date LIMIT 3`).all()
  const events = []
  let firstWeek
  const sam = await desktop(async (page) => {
    firstWeek = page.waitForResponse(`${origin}/api/week/${january.year}/${january.week}`)
    // Listen to the second browser's actual stream, without opening another.
    const network = await page.context().newCDPSession(page)
    await network.send("Network.enable")
    network.on("Network.eventSourceMessageReceived", ({ eventName, data }) => {
      if (eventName === event) events.push(JSON.parse(data)[cooking ? "cookingDay" : "dogDutyDay"])
    })
  })
  const week = await (await firstWeek).json()
  const placeholder = (cooking ? week.cooking : week.dogDuty).find((day) => day.date === january.date)
  assert.equal(placeholder.assigned_user_id, null)
  if (cooking) assert.equal(placeholder.status, "unassigned")
  await button(sam, empty).waitFor()

  // A change on the same weekday of the previous week must stay out of Sam's view.
  await switchWeek(alex, december)
  await button(alex, blank(december)).waitFor()
  if (cooking) await editMeal(alex, december)
  else await assign(alex, december, "Alex")
  await switchWeek(alex, january)
  await button(alex, empty).waitFor()
  const afterDecember = await row(sam).getAttribute("aria-label")

  if (cooking) await editMeal(alex, january)
  else await assign(alex, january, "Sam")
  const created = rows()
  let timedOut = false
  try {
    await button(sam, planned).waitFor({ timeout: 3000 })
  } catch (error) {
    if (error.name !== "TimeoutError") throw error
    timedOut = true
  }
  const live = await row(sam).getAttribute("aria-label")
  const received = events.slice()
  await capture(sam, kind + "-live")

  await Promise.all([sam.waitForResponse(origin + "/api/events"), sam.reload()])
  await button(sam, "Sam, aktive Identität. Profil bearbeiten").waitFor()
  await button(sam, planned).waitFor()
  const reloaded = await row(sam).getAttribute("aria-label")
  await capture(sam, kind + "-reload")

  // After reload Sam has a persistent ID. Exercise a second edit as a
  // positive comparison for the same event path and the same two clients.
  if (cooking) await editMeal(alex, january, "Gekocht")
  else await assign(alex, january, "Alex")
  await button(sam, edited).waitFor()
  const secondEdit = await row(sam).getAttribute("aria-label")
  const updated = rows()
  record(kind + "-live", { placeholder, afterDecember, created, received, live, timedOut, reloaded, updated, secondEdit })
  assert.equal(afterDecember, empty, "The previous Monday changed the current week")
  assert.equal(created.length, 2)
  assert.equal(created[0].date, december.date)
  assert.equal(created[0].assigned_user_id, 1)
  assert.equal(created[1].date, january.date)
  assert.equal(created[1].assigned_user_id, 2)
  assert.deepEqual(received.find((day) => day.date === january.date), created[1], "First event missing or wrong")
  assert.equal(updated.length, 2)
  assert.deepEqual(updated[0], created[0])
  assert.equal(updated[1].id, created[1].id)
  if (cooking) assert.equal(updated[1].status, "cooked")
  else assert.equal(updated[1].assigned_user_id, 1)
  assert.equal(secondEdit, edited)
  assert.equal(reloaded, planned)
  assert.equal(live, reloaded, "Sam received the first save but the row stayed stale until reload")
  assert.equal(timedOut, false, "The first save took longer than three seconds to appear")
}

test("Sam sees Alex’s first meal plan on an untouched Monday without reloading", (t) => firstSave(t, "meal"))
test("Sam sees the first dog-walking assignment on an untouched Monday without reloading", (t) => firstSave(t, "walk"))
