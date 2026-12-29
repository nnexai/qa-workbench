import assert from "node:assert/strict"
import { fork } from "node:child_process"
import { once } from "node:events"
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { createRequire } from "node:module"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"
import { chromium } from "playwright-core"

const Database = createRequire(resolve("backend/package.json"))("better-sqlite3")
export const button = (page, name) => page.getByRole("button", { name, exact: true })
const artifact = (name) => join(process.env.QA_ARTIFACTS, name)
export const capture = (page, name) => page.screenshot({ path: artifact(name + ".png"), animations: "disabled" })
export const record = (name, data) => writeFileSync(artifact(name + ".json"), JSON.stringify(data, null, 2) + "\n")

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

export async function planner(t, today, weekLabel) {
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
  const open = async (width, observe) => {
    const page = await browser.newPage({
      viewport: { width, height: 844 },
      locale: "de-DE",
      timezoneId: "Europe/Berlin",
    })
    page.setDefaultTimeout(5000)
    await page.clock.setFixedTime(new Date(today))
    await observe?.(page)
    await Promise.all([page.waitForResponse(origin + "/api/events"), page.goto(origin)])
    await button(page, weekLabel).waitFor()
    return page
  }

  return { db, open, origin }
}
