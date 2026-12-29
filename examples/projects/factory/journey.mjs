import assert from "node:assert/strict"
import { spawn } from "node:child_process"
import { createHash } from "node:crypto"
import { mkdir, readFile, stat, writeFile } from "node:fs/promises"
import { join } from "node:path"
import { createInterface } from "node:readline"
import { after, before, test } from "node:test"
import { parse } from "csv-parse/sync"
import { chromium } from "playwright-core"

const artifacts = process.env.QA_ARTIFACTS
const title = "Sample · Review the December export"
const issues = []
let preview, stopped, origin, browser, desk, csv, rows, digest

// Only use a fresh, self-started fixture. Never fall back to a running Desk.
async function startPreview() {
  preview = spawn("python3", ["-B", "-m", "factory.checks.preview", "--port", "0"], {
    stdio: ["ignore", "pipe", "pipe"],
  })
  let error = ""
  preview.stderr.on("data", (chunk) => {
    error = (error + chunk).slice(-2000)
  })
  preview.on("error", (err) => {
    error = err.message
  })
  stopped = new Promise((resolve) => preview.once("close", resolve))
  const timer = setTimeout(() => preview.kill("SIGKILL"), 20_000)
  try {
    const lines = createInterface({ input: preview.stdout })
    for await (const line of lines) {
      const match = /^Disposable Factory preview at (http:\/\/127\.0\.0\.1:\d+)$/.exec(line)
      if (match) return match[1]
    }
    throw new Error("No disposable preview URL. " + error)
  } finally {
    clearTimeout(timer)
  }
}

async function openReport(width, height) {
  const page = await browser.newPage({ viewport: { width, height }, serviceWorkers: "block" })
  page.setDefaultTimeout(7500)
  page.on("pageerror", (err) => issues.push(err.message))
  await page.route("**/*", (route) => {
    const request = route.request()
    if (new URL(request.url()).origin === origin && request.method() === "GET") return route.continue()
    issues.push("Blocked a non-local or non-read request")
    return route.abort()
  })
  await page.goto(origin + "/#/inbox")
  if (width === 390) await page.getByRole("navigation", { name: "Review lists" }).getByRole("button").click()
  await page.getByRole("link", { name: /Sample · Review the December export/ }).click()
  await page.getByRole("heading", { name: title, exact: true }).waitFor()
  const criteria = page.locator("details.criterion")
  await criteria.first().waitFor()
  for (const criterion of await criteria.all()) {
    if (!(await criterion.evaluate((el) => el.open))) await criterion.locator("summary").click()
  }
  return page
}

const shot = (page, name) => page.screenshot({ path: join(artifacts, name + ".png"), animations: "disabled" })

before(async () => {
  assert.ok(artifacts && process.env.CHROME, "Set QA_ARTIFACTS and CHROME for the isolated run")
  await mkdir(artifacts, { recursive: true })
  origin = await startPreview()
  browser = await chromium.launch({ executablePath: process.env.CHROME })
  desk = await openReport(1440, 1050)
  await desk.evaluate(() => window.scrollTo(0, 0))
  await shot(desk, "factory-report-1440")

  const [file] = await Promise.all([
    desk.waitForEvent("download"),
    desk.getByRole("link", { name: "Download december.csv" }).click(),
  ])
  assert.equal(file.suggestedFilename(), "december.csv")
  const path = await file.path()
  assert.ok((await stat(path)).size <= 4096, "The fixture should contain only two short rows")
  csv = await readFile(path)
  await writeFile(join(artifacts, "december.csv"), csv)
  digest = createHash("sha256").update(csv).digest("hex")
  const [header, ...records] = parse(csv)
  assert.deepEqual(header, ["date", "hours"])
  assert.equal(records.length, 2)
  rows = records.map(([date, hours]) => {
    assert.match(date, /^2026-12-0[12]$/)
    assert.match(hours, /^\d+$/)
    return { date, hours: Number(hours) }
  })
  const checks = await desk.locator("details.criterion").evaluateAll((elements) =>
    elements.map((el) => ({
      result: el.querySelector("summary").innerText.replace(/\s+/g, " "),
      observation: el.querySelector("p")?.innerText,
    })),
  )
  const evidence = {
    sample: title,
    source: "Disposable Factory preview with scripted worker and reviewer",
    file: "december.csv",
    sha256: digest,
    hours: rows[0].hours + rows[1].hours,
    earliestFirst: rows[0].date < rows[1].date,
    hostedComparison: "not exercised",
    checks,
  }
  const report = JSON.stringify(evidence, null, 2)
  assert.ok(Buffer.byteLength(report) <= 8192, "Unexpectedly large sample report")
  await writeFile(join(artifacts, "factory-observations.json"), report + "\n")
})

after(async () => {
  try {
    await browser?.close()
  } finally {
    if (preview?.kill("SIGINT")) {
      // Allow the preview's finally block to release its temporary repositories.
      const timer = setTimeout(() => preview.kill("SIGKILL"), 5000)
      try {
        await stopped
      } finally {
        clearTimeout(timer)
      }
    }
  }
})

test("The CSV preview and its hash match the downloaded attachment", async () => {
  await desk.getByRole("button", { name: "Preview december.csv" }).click()
  const dialog = desk.getByRole("dialog", { name: "december.csv" })
  try {
    const text = dialog.getByLabel("Preview of december.csv")
    await text.waitFor()
    await shot(desk, "factory-attachment-1440")
    assert.equal(await text.textContent(), csv.toString("utf8"))
    assert.ok((await dialog.innerText()).includes(digest), "Preview should show the downloaded SHA-256")
  } finally {
    await dialog.getByRole("button", { name: "Close dialog" }).click()
  }
})

async function criterion(page, number, expected, status) {
  const block = page.locator("details.criterion").filter({ hasText: expected })
  const summary = block.locator("summary")
  await summary.getByText(number + ". " + expected, { exact: true }).waitFor()
  assert.equal(
    await summary.locator("span:visible").first().innerText(),
    status,
    "Wrong result for “" + expected + "”",
  )
  return block
}

test("The two workdays add up to the 14 hours marked Met", async () => {
  const hours = rows.reduce((total, row) => total + row.hours, 0)
  assert.equal(hours, 14)
  const block = await criterion(desk, 1, "The total is 14 hours.", "Met")
  assert.equal(
    await block.locator("p").innerText(),
    `The two rows contain ${rows[0].hours} and ${rows[1].hours} hours.`,
  )
})

test("The earliest-first check is Failed because the download reverses the two dates", async () => {
  const [first, second] = rows
  assert.ok(first.date > second.date, "This sample must exercise a genuine ordering failure")
  const block = await criterion(desk, 2, "Show the earliest date first.", "Failed")
  const day = (row) => Number(row.date.slice(-2))
  assert.equal(
    await block.locator("p").innerText(),
    `December ${day(first)} appears above December ${day(second)} in december.csv.`,
  )
})

test("The hosted comparison stays Unverified with no external evidence", async () => {
  const block = await criterion(desk, 3, "The hosted download matches.", "Unverified")
  assert.equal(await block.locator("p").innerText(), "No hosted example was available.")
  assert.ok(await desk.getByText("No external connection recorded", { exact: true }).isVisible())
  assert.ok(await block.getByRole("button", { name: "Add to reply" }).isVisible())
  assert.deepEqual((await desk.locator(".result-counts b:visible").allInnerTexts()).sort(), [
    "1 failed",
    "1 met",
    "1 unverified",
  ])
})

test("At 390px only the measured failure offers a triage request, with the original evidence", async () => {
  const page = await openReport(390, 844)
  const failed = await criterion(page, 2, "Show the earliest date first.", "Failed")
  const triage = { name: "Review triage request" }
  assert.equal(await page.getByRole("button", triage).count(), 1, "Only failed checks should offer triage")
  await failed.getByRole("button", triage).click()
  const choice = page.getByRole("checkbox", { name: /Criterion 2 .*Investigate.*earliest date first/ })
  await choice.waitFor()
  assert.equal(await page.getByRole("checkbox").count(), 1)
  assert.equal(await choice.isChecked(), false)
  assert.ok(
    await choice.evaluate((el) => el === document.activeElement),
    "Keyboard focus should follow the review link",
  )
  const request = page.getByText(/Expected: Show the earliest date first\./)
  await request.waitFor()
  const text = (await request.innerText()).replace(/\s+/g, " ")
  const observation = await failed.locator("p").innerText()
  assert.ok(text.includes("Observed: " + observation))
  assert.ok(text.includes("Report files included: december.csv"))
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
  await request.evaluate((el) => el.scrollIntoView({ block: "center", behavior: "instant" }))
  await shot(page, "factory-triage-390")
  assert.deepEqual(issues, [])
})
