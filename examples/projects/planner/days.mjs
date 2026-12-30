import assert from "node:assert/strict"
import { button, planner } from "./fixture.mjs"

export const december = {
  day: "Montag, 28. Dezember",
  date: "2026-12-28",
  year: 2026,
  week: 53,
  label: "Woche wählen: KW 53, 28.12.–03.01.2027",
  cook: "Alex",
  cookId: 1,
  dish: "Erbsensuppe",
  calories: 390,
  note: "Mit Brot",
}
export const january = {
  day: "Montag, 4. Januar",
  date: "2027-01-04",
  year: 2027,
  week: 1,
  label: "Woche wählen: KW 1, 04.01.–10.01.2027",
  cook: "Sam",
  cookId: 2,
  dish: "Ofengemüse",
  calories: 470,
  note: "Mit Hummus",
}

export const meal = (page) => page.getByRole("button", { name: /^Montag, .*\. Bearbeiten\.$/ })
export const mealLabel = (plan, status = "Geplant") =>
  `${plan.day}: ${status}, ${plan.cook}, ${plan.dish}, ${plan.calories} Kilokalorien, Notiz: ${plan.note}. Bearbeiten.`
export const blank = (plan) => plan.day + ": Offen. Bearbeiten."

export async function editMeal(page, plan, status = "Geplant") {
  await meal(page).click()
  const editor = page.getByRole("dialog", { name: plan.day })
  await editor.getByRole("radio", { name: status, exact: true }).click()
  const cook = button(editor, plan.cook)
  if ((await cook.getAttribute("aria-pressed")) !== "true") await cook.click()
  await editor.getByLabel("Gericht").fill(plan.dish)
  await editor.getByLabel("Kalorien (kcal)").fill(String(plan.calories))
  await editor.getByLabel("Notiz").fill(plan.note)
  await button(editor, "Speichern").click()
  await editor.waitFor({ state: "hidden" })
  await button(page, mealLabel(plan, status)).waitFor()
}

export async function days(t) {
  const { db, open, origin } = await planner(t, "2027-01-05T12:00:00Z", january.label)
  const alex = await open(390)
  await button(alex, "Alex bearbeiten").waitFor()
  await button(alex, "Kochen").click()
  await button(alex, blank(january)).waitFor()
  async function desktop(observe) {
    const sam = await open(1280, observe)
    await button(sam, "Als Sam planen").click()
    await button(sam, "Sam, aktive Identität. Profil bearbeiten").waitFor()
    return sam
  }
  async function switchWeek(page, target) {
    const [response] = await Promise.all([
      page.waitForResponse(`${origin}/api/week/${target.year}/${target.week}`),
      button(page, target.year === 2026 ? "Vorherige Woche" : "Nächste Woche").click(),
    ])
    assert(response.ok())
    await button(page, target.label).waitFor()
  }
  return { alex, desktop, switchWeek, db, origin }
}
