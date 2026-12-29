import assert from "node:assert/strict"
import { readFileSync, statSync, writeFileSync } from "node:fs"
import test from "node:test"
import { parse } from "csv-parse/sync"
import { artifact, enableSemantics, launchTimekeeper } from "./browser.mjs"

// Expectations are independent of the app's date arithmetic and CSV parser.
const header = [
  "Project",
  "Task",
  "Type",
  "Start Date",
  "Start Time",
  "End Date",
  "End Time",
  "Duration (h)",
  "Tags",
]
const sunday = "2027-01-03"
const monday = "2027-01-04"
const overnight = [
  ["Night, shift", "", "No Task", sunday, "23:30:00", monday, "00:15:00", "0.75", ""],
  ["Night, shift", "", "Break", monday, "00:15:00", monday, "00:30:00", "0.25", ""],
  ["Night, shift", "", "No Task", monday, "00:30:00", monday, "01:45:00", "1.25", ""],
]
const current = {
  key: "this-week",
  filename: "timekeeper_2027-01-04_2027-01-05.csv",
  range: "This week, Jan 4 - Jan 5, 2027",
  control: /^Planning, /,
  report: { totalMinutes: 120, shiftMinutes: 90, shiftSpan: "00:00 – 01:45" },
  rows: [
    header,
    ...overnight,
    ["Planning", "", "No Task", monday, "02:15:00", monday, "02:45:00", "0.50", ""],
  ],
}
const previous = {
  key: "last-week",
  filename: "timekeeper_2026-12-28_2027-01-03.csv",
  range: "Last week, Dec 28, 2026 - Jan 3, 2027",
  control: /^Handover, /,
  report: { totalMinutes: 45, shiftMinutes: 30, shiftSpan: "23:30 – 00:00" },
  rows: [
    header,
    ["Handover", "", "No Task", sunday, "22:15:00", sunday, "22:30:00", "0.25", ""],
    ...overnight,
  ],
}

async function report(page, week) {
  await page.getByRole("button", { name: week.control }).waitFor()
  await page.screenshot({ path: artifact(week.key + ".png") })
  const tree = await page.locator("body").ariaSnapshot()
  assert.ok(tree.includes(week.range), `Expected report range ${week.range}`)
  const total = /Total time (\d+)h (\d+)m/.exec(tree)
  const shift = /Night, shift, (\d\d:\d\d – \d\d:\d\d), (\d+)h (\d+)m/.exec(tree)
  assert.ok(total && shift, "Expected the report total and overnight row in Flutter's accessibility tree")
  const observed = {
    totalMinutes: 60 * Number(total[1]) + Number(total[2]),
    shiftMinutes: 60 * Number(shift[2]) + Number(shift[3]),
    shiftSpan: shift[1],
  }
  assert.deepEqual(observed, week.report, "Reports must clip work to the selected week and subtract breaks")
  return { range: week.range, ...observed }
}

function verifyCsv(text, week) {
  const rows = parse(text, { bom: true })
  assert.deepEqual(rows, week.rows, "CSV must include each overlapping session in full, with its break")
  const work = rows.slice(1).filter((row) => row[2] !== "Break")
  return work.reduce((minutes, row) => minutes + Number(row[7]) * 60, 0)
}

async function exportWeek(page, week) {
  await page.getByRole("button", { name: week.control }).waitFor()
  const [download] = await Promise.all([
    page.waitForEvent("download"),
    page.getByRole("button", { name: "Export this range as CSV" }).tap(),
  ])
  const file = await download.path()
  assert.equal(download.suggestedFilename(), week.filename)
  assert.ok(statSync(file).size <= 8192, "Unexpectedly large export for three synthetic sessions")
  const text = readFileSync(file, "utf8")
  const minutes = verifyCsv(text, week)
  writeFileSync(artifact(week.key + ".csv"), text)
  return { text, minutes, name: download.suggestedFilename() }
}

test("Reports split work at Monday midnight and both CSVs retain the whole overlapping session", async (t) => {
  const newPage = await launchTimekeeper(t)
  const page = await newPage()
  await enableSemantics(page)
  await page.getByRole("button", { name: "Reports" }).tap()
  const thisWeek = await report(page, current)
  await page.getByRole("button", { name: "Previous period" }).tap()
  const lastWeek = await report(page, previous)
  const lastExport = await exportWeek(page, previous)
  await page.getByRole("button", { name: "Return to current range" }).tap()
  const thisExport = await exportWeek(page, current)

  // Challenge the same checker with a swapped range and a corrupted duration.
  assert.throws(() => verifyCsv(lastExport.text, current), { code: "ERR_ASSERTION" })
  assert.throws(() => verifyCsv(thisExport.text.replace("0.75", "0.50"), current), { code: "ERR_ASSERTION" })
  const repeatedMinutes =
    lastExport.minutes + thisExport.minutes - lastWeek.totalMinutes - thisWeek.totalMinutes
  assert.equal(repeatedMinutes, 120)
  const proof = {
    thisWeek: { ...thisWeek, csvFilename: thisExport.name, csvWorkMinutes: thisExport.minutes },
    lastWeek: { ...lastWeek, csvFilename: lastExport.name, csvWorkMinutes: lastExport.minutes },
    repeatedMinutes,
    interpretation:
      "Each CSV includes the entire overnight shift. Adding these exports counts its work twice.",
    negativeControlsRejected: ["wrong week", "wrong duration"],
  }
  writeFileSync(artifact("report-export.json"), JSON.stringify(proof, null, 2) + "\n")
  t.diagnostic(
    `Adding the two CSVs repeats ${repeatedMinutes} work minutes under the whole-session export rule.`,
  )
})
