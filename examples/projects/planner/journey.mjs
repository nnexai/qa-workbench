import assert from "node:assert/strict"
import { fork } from "node:child_process"
import { once } from "node:events"
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { createRequire } from "node:module"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"
import test from "node:test"
import { chromium } from "playwright-core"

const Database = createRequire(resolve("backend/package.json"))("better-sqlite3")
const title = "Bücher zurückbringen"
const button = (page, name) => page.getByRole("button", { name, exact: true })
const carry = (page) => button(page.getByRole("region", { name: "Offen aus KW 53" }), title)
const toggle = (page, done) =>
  page.getByRole("button", {
    name: `${title}: als ${done ? "offen" : "erledigt"} markieren`,
    pressed: done,
    exact: true,
  })
const artifact = (name) => join(process.env.QA_ARTIFACTS, name)
const capture = (page, name) => page.screenshot({ path: artifact(name + ".png"), animations: "disabled" })
const record = (name, data) => writeFileSync(artifact(name + ".json"), JSON.stringify(data, null, 2) + "\n")

function seed(path) {
  const db = new Database(path)
  try {
    db.exec(readFileSync("backend/src/db/schema.sql", "utf8"))
    db.exec(`
      INSERT INTO users (id, name, color) VALUES (1, 'Alex', '#60a5fa'), (2, 'Sam', '#fbbf24');
      INSERT INTO task_group (id, name, position, created_at, updated_at)
      VALUES (1, 'Allgemein', 0, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP);
    `)
  } finally {
    db.close()
  }
}

async function carryAcrossNewYear(t) {
  for (const file of [".git", "users.json", "backend/data/app.db"]) {
    assert(!existsSync(file), "Run the planner checks only in a disposable source archive")
  }
  const dir = mkdtempSync(join(tmpdir(), "planner-"))
  const path = join(dir, "planner.db")
  let browser, server, db
  t.after(async () => {
    try {
      await browser?.close()
    } finally {
      db?.close()
      if (server?.pid && server.exitCode === null && server.signalCode === null) {
        const stopped = once(server, "exit")
        server.kill()
        await stopped
      }
      rmSync(dir, { recursive: true, force: true })
    }
  })
  seed(path)
  server = fork("src/server.ts", {
    cwd: resolve("backend"),
    execArgv: ["--import", "tsx", "--import", new URL("./loopback.mjs", import.meta.url).href],
    env: { ...process.env, DB_PATH: path, STATIC_DIR: resolve("frontend/dist") },
    stdio: ["ignore", "ignore", "inherit", "ipc"],
  })
  const [addr] = await Promise.race([
    once(server, "message", { signal: AbortSignal.timeout(15_000) }),
    once(server, "exit").then(([code]) => {
      throw Error(`Planner exited during startup (${code})`)
    }),
  ])
  assert.equal(addr.address, "127.0.0.1")
  const origin = `http://127.0.0.1:${addr.port}`
  db = new Database(path, { readonly: true })
  browser = await chromium.launch({
    executablePath: process.env.CHROME,
    chromiumSandbox: true,
    timeout: 15_000,
  })
  const open = async (width) => {
    const page = await browser.newPage({
      viewport: { width, height: 844 },
      locale: "de-DE",
      timezoneId: "Europe/Berlin",
    })
    page.setDefaultTimeout(5000)
    await page.clock.setFixedTime(new Date("2027-01-05T12:00:00Z"))
    await Promise.all([page.waitForResponse(origin + "/api/events"), page.goto(origin)])
    await button(page, "Woche wählen: KW 1, 04.01.–10.01.2027").waitFor()
    return page
  }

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
