// Run one release check, keep its reports and exit with its result.
//
//   QA_WORKBENCH_HOME=/var/lib/qa-workbench node examples/release-check.ts --file release.json
//
// Takes the same scope as `qa verify`. QA_REPORTS names the new report folder
// and QA_INCLUDE=evidence adds screenshots to the ZIP. See docs/ci.md.
import { spawn } from "node:child_process"
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs"
import { homedir } from "node:os"
import { join, resolve } from "node:path"
import { setTimeout as delay } from "node:timers/promises"

const cli = resolve(import.meta.dirname, "../src/cli.ts")
const scope = process.argv.slice(2)
const reports = process.env.QA_REPORTS || "qa-reports"
const include = process.env.QA_INCLUDE || "summary"
const zip = join(reports, "report.zip")
const xml = join(reports, "junit.xml")
const exits: Record<string, number> = { pass: 0, fail: 1, review: 3, cancelled: 130 }
const labels: Record<number, string> = { 0: "pass", 1: "fail", 3: "review", 130: "cancelled" }

type Reply = { status: number | null; body: any }
let id: string | undefined
let collected = false
let interrupted = false
let stopping: Promise<void> | undefined

// Each command gets its own session. A CI system often signals the whole
// process group, and the command that writes the reports has to outlive that.
function qa(args: string[], starting = false) {
  return new Promise<Reply>((done, reject) => {
    const child = spawn(process.execPath, [cli, "verify", ...args, "--json"], {
      detached: true,
      stdio: [starting ? "inherit" : "ignore", "pipe", starting ? "inherit" : "ignore"],
    })
    const chunks: Buffer[] = []
    child.stdout!.on("data", (chunk: Buffer) => chunks.push(chunk))
    child.once("error", reject)
    child.once("close", (status) => {
      let body
      try { body = JSON.parse(Buffer.concat(chunks).toString()) } catch { /* Reported by the caller. */ }
      done({ status, body })
    })
  })
}

function stop() {
  stopping ??= (async () => {
    // A stop is refused once the run has ended. Retry in case it was only busy.
    for (let i = 0; i < 20 && !collected && (await qa(["--stop", id!])).status !== 0; i++) await delay(500)
  })()
  return stopping
}
for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"] as const)
  process.on(signal, () => {
    if (!interrupted) console.log("Interrupted. Stopping the run and collecting its report.")
    interrupted = true
    // Before the ID is known, start() stops the run as soon as it has one.
    if (id) stop().catch(() => {})
  })
// A cancelled job can lose its log before its report is complete.
for (const stream of [process.stdout, process.stderr]) stream.on("error", () => {})

const save = (lines: string[]) => writeFileSync(join(reports, "result.txt"), lines.join("\n") + "\n", { mode: 0o600 })
function refuse(reason: string): never {
  console.error("Release check not started. " + reason)
  process.exit(2)
}

function prepare() {
  const home = process.env.QA_WORKBENCH_HOME
  if (scope[0] === "--default-workspace") {
    // Let a local operator use the same sites as the desktop UI. Never
    // silently fall back to them when the runner's home was misconfigured.
    if (home) refuse("Choose either --default-workspace or QA_WORKBENCH_HOME.")
    const config = process.env.XDG_CONFIG_HOME || join(homedir(), ".config")
    if (!existsSync(join(config, "qa-workbench"))) refuse("The default Workbench workspace is missing.")
    scope.shift()
  } else {
    if (!home) refuse("Set QA_WORKBENCH_HOME to the Workbench home that holds your sites and tests.")
    if (!existsSync(join(home, "config"))) refuse("QA_WORKBENCH_HOME has no Workbench data. Check the path.")
  }
  if (!scope.length) refuse("Name what to check, for example --file release.json.")
  const own = scope.map((arg) => arg.split("=")[0]!).find((arg) =>
    ["--plan", "--background", "--wait", "--brief", "--out", "--junit", "--include"].includes(arg))
  if (own) refuse("Leave out " + own + ". This script starts the run and writes the reports itself.")
  if (!["summary", "evidence"].includes(include)) refuse("Set QA_INCLUDE to evidence or leave it out.")
  try {
    mkdirSync(reports, { mode: 0o700 })
  } catch (e) {
    refuse((e as NodeJS.ErrnoException).code === "EEXIST"
      ? reports + " already exists. Set QA_REPORTS to a new folder, so an old report cannot pass for this one."
      : "Could not create " + reports + ". Set QA_REPORTS to a new folder in an existing one.")
  }
  save(["Result · not finished"])
}

async function start() {
  const { status, body } = await qa([...scope, "--background"], true)
  // The worker can accept the job before the submitting process is killed.
  // A second submission could run the same browser journey twice.
  const identified = /^[0-9a-f-]{36}$/.test(body?.id ?? "")
  if (status === null) {
    if (!identified) {
      const reason = "The start command was interrupted. Check qa verify --list for this run before retrying."
      save(["Result · start unconfirmed", reason])
      throw new Error(reason)
    }
    // The full reply arrived just before the command died. We can still
    // stop this exact run and collect its evidence.
    interrupted = true
    console.log("Start command interrupted. Stopping the run and collecting its report.")
  } else if (status !== 0 || !identified) {
    const reason = body?.error ?? "Workbench did not accept the request. Check qa verify --list before trying again."
    save(["Result · not started", reason])
    refuse(reason)
  }
  id = body.id as string
  if (interrupted) stop().catch(() => {})
  console.log("Verification " + id)
  // Only a job that was killed outright leaves this text behind.
  save([
    "Result · not finished",
    "Verification " + id,
    "The run may still be active.",
    "Collect it · qa verify --result " + id + " --wait",
    "Stop it · qa verify --stop " + id,
  ])
  return id
}

// Name the release a target was meant to have. Only matching readings around
// the tests verify it. Workbench never records what a wrong site reported.
function releaseLine(found: Map<string, string>, accepted: boolean) {
  const expected = found.get("release.expected") ?? found.get("release.suite.expected")
  if (!expected) return []
  const readings = [["release.before", "before the tests"], ["release.after", "after the tests"]]
  if (found.has("release.suite.expected")) {
    readings.unshift(["release.suite.before", "before the suite"])
    readings.push(["release.suite.after", "after the suite"])
  }
  const missed = readings.find(([name]) => found.get(name!) !== "match")
  if (!missed && accepted) return ["    Verified release " + expected + " · matched before and after the tests"]
  const states: Record<string, string> = { mismatch: "a different release ", unavailable: "no usable reading " }
  const reason = missed
    ? (states[found.get(missed[0]!) ?? ""] ?? "not read ") + missed[1]
    : "it matched, but this result was not accepted"
  return ["    Expected release " + expected + " · not verified · " + reason]
}

// The JUnit text already leaves out page values, responses and host paths.
// Reuse it, so the job log shows nothing that the published report does not.
function targets(verdicts: Map<string, string>, accepted: boolean) {
  if (!existsSync(xml)) return []
  const entities: Record<string, string> = { lt: "<", gt: ">", quot: '"', apos: "'", amp: "&" }
  const decode = (s = "") => s.replace(/&(lt|gt|quot|apos|amp);/g, (_, name) => entities[name]!)
  const lines: string[] = []
  const found = new Map<string, string>()
  let name = "", more = 0
  const rest = () => { if (more > 10) lines.push("    " + (more - 10) + " more in junit.xml") }
  for (const line of readFileSync(xml, "utf8").split("\n")) {
    const title = decode(/ name="([^"]*)"/.exec(line)?.[1])
    if (/^\s*<testsuite /.test(line)) {
      rest()
      more = 0
      found.clear()
      lines.push("  " + (verdicts.get(title) ?? "not verified") + " · " + title)
    } else if (/^\s*<property /.test(line)) found.set(title.replace(/^qa\./, ""), decode(/ value="([^"]*)"/.exec(line)?.[1]))
    else if (/^\s*<\/properties>/.test(line)) lines.push(...releaseLine(found, accepted))
    else if (/^\s*<testcase /.test(line)) name = title
    else if (/^\s*<(?:failure|error) /.test(line) && ++more <= 10)
      lines.push("    " + name + " · " + decode(/ message="([^"]*)"/.exec(line)?.[1]))
  }
  rest()
  return lines
}

async function collect(id: string) {
  const extra = include === "evidence" ? ["--include", "evidence"] : []
  const read = () => qa(["--result", id, "--wait", "--junit", xml, "--out", zip, ...extra])
  let { status, body } = await read()
  // Some runners cancel by ending every process that a job started. The run
  // itself is safe, so read it again unless a partly written file is there.
  for (let i = 0; i < 3 && status === null && !existsSync(xml) && !existsSync(zip); i++)
    ({ status, body } = await read())
  collected = true

  // Any doubt about the result or its files becomes a reason. A reason can
  // only weaken the exit status.
  const doubts: string[] = []
  const verdict: string | undefined = body?.verdict
  if (body?.id !== id || !verdict)
    doubts.push(body?.error ?? "The run ended without a result that could be read.")
  else {
    if (!body.bundle?.intact) doubts.push("No evidence ZIP. " + (body.bundle?.error ?? ""))
    if (!body.junit?.saved || !existsSync(xml)) doubts.push("No JUnit file. " + (body.junit?.error ?? ""))
  }
  let checked = ""
  if (verdict && body.bundle?.intact) {
    // Read the saved file again, independently of the process that wrote it.
    const audit = await qa(["--audit", zip, "--expect", body.bundle.sha256])
    const a = audit.body
    if (audit.status !== 0 || !a?.intact) doubts.push("The saved ZIP failed its audit. " + (a?.reasons?.[0] ?? ""))
    else if (a.id !== id || a.verdict !== verdict || a.ready !== (verdict === "pass") || a.include !== include)
      doubts.push("The saved ZIP describes a different result.")
    else checked = "report.zip · " + include + " · audited after saving · SHA-256 " + a.sha256
  }
  if (!doubts.length && status !== (exits[verdict!] ?? 2)) doubts.push("The exit status contradicts the result.")

  let exit = status === 130 ? 130 : doubts.length ? 2 : status!
  if (interrupted && exit === 0) {
    exit = 130
    doubts.push("The job was interrupted just as the run passed. Run the job again.")
  }
  const { tests, failures, errors, skipped } = body?.junit ?? {}
  const lines = [
    "Result · " + (labels[exit] ?? "incomplete") + " · exit " + exit,
    "Verification " + id + (verdict ? " · recorded as " + verdict : ""),
    ...doubts.map((reason) => "Not accepted · " + reason.trim()),
    "",
    ...targets(new Map(body?.items?.map((t: any) => [t.kind + "/" + t.id, t.verdict])), !doubts.length),
    "",
    ...(checked ? [checked] : []),
    ...(body?.junit?.saved
      ? ["junit.xml · " + [tests + (tests === 1 ? " case" : " cases"), failures + " failed", errors + " unverified", skipped + " not run"].join(" · ")]
      : []),
    "Details · qa verify --result " + id + " --brief",
  ]
  save(lines)
  console.log("\n" + lines.join("\n") + "\nReports · " + reports)
  return exit
}

try {
  prepare()
  process.exitCode = await collect(await start())
} catch (e) {
  // Never leave an unattended run behind because a report could not be written.
  if (id && !collected) await stop().catch(() => {})
  console.error("Release check incomplete. " + (e as Error).message)
  process.exitCode = 2
}
