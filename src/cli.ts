#!/usr/bin/env node
import { existsSync, readFileSync } from "node:fs"
import { parseArgs } from "node:util"
import { join } from "node:path"
import { exportTo, handoff, markdown, schemaDocument } from "./handoff.ts"
import { login } from "./accounts.ts"
import { chrome } from "./browser.ts"
import { cases, config, configPath, dataDir, getRun, init, loadCase, runPath, saveCase } from "./local.ts"
import { explain, InputError, type Plan } from "./model.ts"
import { environments, frozen, parse, plan } from "./plan.ts"
import { hasPi } from "./pi.ts"
import { allowOrigin } from "./redirect.ts"
import { code, summary } from "./results.ts"
import { cancel, history, replay, start } from "./run.ts"

const help = `QA Workbench

  qa ui [--port 4185]               Open the loopback web interface
  qa plan "test sample for validation and keyboard"
  qa run "test sample for validation and keyboard" [--save title]
  qa test sample for mobile layout
  qa run --file examples/test.json
  qa run --case title                Execute a saved test
  qa replay ID                       Rerun a recorded plan without Pi
  qa allow-origin ID ORIGIN           Approve an exact pending HTTPS host for one run
  qa cancel ID                       Stop a live run
  qa login ENV ALIAS --ready SELECTOR [--replace]
                                      Save a local test sign-in
  qa list [environments|cases]       List recent runs, environments or tests
  qa show ID                         Read a raw result
  qa export ID|latest [--json]       Markdown brief or structured findings
  qa export ID --out PATH            New folder or .zip with brief, data and JSON Schema
  qa export --schema                 Show the agent export schema
  qa demo                            Run the offline examples
  qa doctor                          Check local paths and tools

  --json                  Print one machine-readable result
  --include-images        Include private screenshots with export --out
  --checks a,b            Explicit check IDs
  --widths 390,1280       One to five viewport widths
  --fixture NAME          Select fixture data by alias
  --account NAME          Use the saved account state for this environment
  --pi                    Use configured roles in an enabled environment
  --allow-commit          Permit one explicitly planned submitting journey
  --save NAME             Save the selected checks for deterministic reuse

Use npm run qa -- <command> from the checkout. Exit codes: pass 0, fail 1,
inconclusive or invalid 2, review 3, cancelled 130.`

async function cli() {
  const { values: v, positionals: pos } = parseArgs({
    allowPositionals: true,
    options: {
      json: { type: "boolean" },
      schema: { type: "boolean" },
      out: { type: "string" },
      "include-images": { type: "boolean" },
      help: { type: "boolean", short: "h" },
      file: { type: "string" },
      case: { type: "string" },
      save: { type: "string" },
      ready: { type: "string" },
      replace: { type: "boolean" },
      port: { type: "string" },
      checks: { type: "string" },
      widths: { type: "string" },
      account: { type: "string" },
      fixture: { type: "string" },
      pi: { type: "boolean" },
      "allow-commit": { type: "boolean" },
    },
  })
  const [cmd, ...args] = pos
  const print = (v: unknown) => console.log(JSON.stringify(v, null, 2))
  if (v.help || !cmd || cmd === "help") return console.log(help)
  init()
  if (cmd === "ui") {
    const { serve } = await import("./server.ts")
    const api = await serve(Number(v.port ?? process.env.QA_PORT ?? 4185))
    console.log("QA Workbench is ready at " + api.url)
    console.log("Local data stays in " + dataDir)
    const stop = async () => {
      await api.close()
      process.exit(0)
    }
    process.once("SIGTERM", stop)
    process.once("SIGINT", stop)
    return
  }
  if (cmd === "doctor") {
    let path: string | undefined
    try {
      path = chrome()
    } catch {
      process.exitCode = 2
    }
    const envs = environments()
    return print({
      node: process.version,
      browser: path || "Missing. Set CHROME to the executable.",
      pi: hasPi(),
      config: configPath,
      data: dataDir,
      environments: envs.map((e) => e.name),
      roles: Object.keys(config().models),
    })
  }
  if (cmd === "login") {
    if (args.length !== 2) throw new InputError("Use login ENV ALIAS --ready SELECTOR.")
    await login(args[0]!, args[1]!, v.ready, v.replace)
    return print({ environment: args[0], account: args[1], saved: true })
  }
  if (cmd === "list") {
    if (args[0] === "environments") return print(environments())
    if (args[0] === "cases") return print(cases())
    const all = history()
    if (v.json) return print(all)
    for (const run of all) console.log(`${run.id}  ${run.verdict.padEnd(12)}  ${run.target}  ${run.goal}`)
    return
  }
  if (cmd === "show") return print(getRun(args[0] || ""))
  if (cmd === "export") {
    if (v.schema) return print(schemaDocument())
    if (args.length !== 1) throw new InputError("Choose a completed run ID or latest.")
    if (v["include-images"] && !v.out)
      throw new InputError("Choose a destination with --out to include screenshots.")
    const id = args[0] === "latest" ? history().find((r) => r.ended)?.id : args[0]
    if (!id) throw new InputError("No completed run is available.")
    const b = handoff(getRun(id))
    if (v.out) {
      const path = exportTo(b, v.out, v["include-images"])
      return v.json ? print({ path, id }) : console.log(path)
    }
    if (v.json) return print(b)
    process.stdout.write(markdown(b))
    return
  }
  if (cmd === "allow-origin") {
    allowOrigin(args[0] || "", args[1] || "")
    return print({ approved: args[1] })
  }
  if (cmd === "cancel") {
    cancel(args[0] || "")
    return print({ cancelling: args[0] })
  }
  async function execute(p: Plan, previous?: string) {
    let count = 0
    const task = start(p, {
      previous,
      allowCommit: v["allow-commit"],
      onChange: (r) => {
        if (!v.json && r.events.length > count) {
          console.error(r.events.at(-1)?.text)
          count = r.events.length
        }
      },
    })
    const interrupt = () => task.stop()
    process.once("SIGINT", interrupt)
    process.once("SIGTERM", interrupt)
    try {
      if (!v.json) console.error("Run " + task.id)
      const r = await task.done
      if (v.json) print(r)
      else {
        for (const row of r.rows)
          console.log(`${row.status.toUpperCase().padEnd(13)} ${row.width}px  ${row.title} — ${row.actual}`)
        console.log(
          `\n${r.verdict.toUpperCase()} · ${r.coverage.reached}/${r.coverage.required} observations`,
        )
        for (const gap of [...p.coverageGaps, ...r.coverage.missing]) console.log("Gap · " + gap)
        console.log(join(runPath(r.id), "report.html"))
      }
      process.exitCode = code(r.verdict)
      return r
    } finally {
      process.off("SIGINT", interrupt)
      process.off("SIGTERM", interrupt)
    }
  }
  if (cmd === "demo") {
    const results = []
    for (const target of ["sample", "control"]) {
      const p = await plan({
        target,
        goal: target === "sample" ? "Find draft editor defects" : "Verify the corrected editor",
        checks: ["validation", "dialog", "hit-test", "layout"],
        widths: [320, 1024],
      })
      const run = await start(p).done
      results.push(summary(run))
    }
    const ok =
      results[0]?.verdict === "fail" &&
      results[1]?.verdict === "pass" &&
      results.every((r) => !r.coverage.missing.length)
    print({ calibrated: ok, runs: results })
    process.exitCode = ok ? 0 : 2
    return
  }
  if (cmd === "replay") return execute(replay(args[0] || ""), args[0])
  if (!["run", "plan", "test"].includes(cmd)) throw new InputError(help)
  if ([!!v.file, !!v.case, !!args.length].filter(Boolean).length !== 1)
    throw new InputError("Provide one request, --file or --case.")
  const saved = v.case ? loadCase(v.case) : undefined
  if (v.file && !existsSync(v.file)) throw new InputError("Test file not found.")
  const input = saved?.request ?? (v.file ? readFileSync(v.file, "utf8") : args.join(" "))
  const req = parse(input)
  if (v.checks) req.checks = v.checks.split(",")
  if (v.widths) req.widths = v.widths.split(",").map(Number)
  if (v.account) req.account = v.account
  if (v.fixture) req.fixture = v.fixture
  if (v.pi) req.usePi = true
  const p = await plan(req)
  if (saved && p.revision !== saved.revision && cmd !== "plan")
    throw new InputError("The saved test or environment has changed. Review the plan before saving again.")
  if (v.save) saveCase(v.save, frozen(p), p.revision)
  if (cmd === "plan") return print(p)
  return execute(p)
}
cli().catch((error) => {
  const message =
    (error as NodeJS.ErrnoException).code === "EADDRINUSE"
      ? "That port is in use. Choose another with --port."
      : explain(error)
  if (process.argv.includes("--json")) console.log(JSON.stringify({ error: message }))
  else console.error(message)
  process.exitCode = 2
})
