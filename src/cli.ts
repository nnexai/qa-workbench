#!/usr/bin/env node
import { existsSync, readFileSync } from "node:fs"
import { parseArgs } from "node:util"
import { setTimeout as delay } from "node:timers/promises"
import { editMarker, getMarker } from "./marker.ts"
import { SkillSetupRequest } from "./skills.ts"
import { findingDraft } from "./draft.ts"
import { byRequirement } from "./requirements.ts"
import { caseHistory } from "./case-history.ts"
import { diagnose } from "./insights.ts"
import { aggregate, compare, measures } from "./metrics.ts"
import { localUsage } from "./meter.ts"
import { join } from "node:path"
import { handoff, schemaDocument } from "./handoff.ts"
import { collectionHandoff, exportMarkdown, saveExport } from "./collection-handoff.ts"
import { login } from "./accounts.ts"
import { chrome } from "./browser.ts"
import { collections, getCollection, editCollection, memberships, storeTest } from "./collections.ts"
import { listData, removeEntry, saveData } from "./setup.ts"
import { saveLogin } from "./credential-setup.ts"
import { loginFields } from "./login-store.ts"
import { packageCommand, editSkill } from "./skill-setup.ts"
import { sourceCommand } from "./source-cli.ts"
import { labCommand } from "./lab-cli.ts"
import { selection } from "./data-selection.ts"
import { caseInventory, config, configPath, dataDir, getRun, init, loadCase, runPath } from "./local.ts"
import { observationRef, scopeLabel } from "./scopes.ts"
import { explain, InputError, type Plan } from "./model.ts"
import { address, responseGoal, smokeGoal, splitRequest } from "./request.ts"
import { environments, frozen, parse, plan, requestDocument } from "./plan.ts"
import { readScratch, runtimes, scratchFiles, preparedFiles } from "./scratch.ts"
import { hasPi, runnerDefault } from "./pi.ts"
import { allowOrigin } from "./redirect.ts"
import { code, summary } from "./results.ts"
import { active, cancel, history, replay, start, promote } from "./run.ts"

const help = `QA Workbench

  qa ui [--port 4185]               Open the loopback web interface
  qa plan "test sample for validation and keyboard"
  qa plan --schema                  Show the input schema for plan or run --file
  qa run "test sample for validation and keyboard" [--save title]
  qa test sample for mobile layout
  qa smoke URL|ENV                   Check a page at two widths without any model calls
  qa run --file examples/test.json
  qa run --case title                Execute a saved test
  qa run ENV --from-test NAME        Replan a saved requirement for another site
  qa run ENV --from-run ID           Reuse only the requirement from a run or latest
  qa draft ID --finding REF          Turn a quality finding into an editable request as JSON
  qa collection create "Search"      Start a collection and get its ID
  qa collection list                 Show collections
  qa collection show ID              Read a collection and its run summaries
  qa collection preview ID           Check saved plans without running them
  qa collection status ID            Show the last two matching results per saved test
  qa collection export ID            Latest by requirement and target. Supports --json or --out PATH
  qa collection run ID [--agent]     Run saved tests in order. Add --agent for model calls
  qa collection run ID --recheck     Repeat only tests with an unresolved result
  qa collection add ID --case NAME   Group a saved test
  qa collection add ID --run latest  Group a past run (use remove to ungroup)
  qa run ENV --requirement FILE --agent   Test a requirement from local text or Markdown
  qa replay ID [--fresh]             Remeasure a plan, reusing eligible browser steps before review
  qa promote ID NAME [--widths N]    Save the measured actions as a model-free regression
    --accept-wording CHECK_ID        Accept this observed phrase at the chosen width (repeatable)
  qa promote ID NAME --agent         Save the agent plan and all widths for fresh execution
  qa scratch ID [FILENAME]           List or read local files shared between roles
  qa allow-origin ID ORIGIN           Approve an exact pending HTTPS host for one run
  qa cancel ID                       Stop a live run
  qa login ENV ALIAS --ready SELECTOR [--replace]
                                      Save a local test sign-in
  qa list [environments|cases]       List recent runs, environments or tests
  qa data list ENV                   Show reusable test data and field names, without values
  qa skill list ENV                 List guidance and installed skills for a site
  qa skill show ENV NAME            Read the instructions and any environment note
  qa skill note ENV NAME --file FILE  Set an installed skill's note from a text file
  qa skill enable ENV NAME          Enable a reviewed local skill package
  qa skill disable ENV NAME         Disconnect a package without deleting it
  qa skill add ENV NAME --file FILE  Add instructions as JSON, without installing code
  qa source --help                   Register independent HTTP, file or trusted adapter checks
  qa data add ENV NAME [--file FILE] [--note TEXT] [--label TITLE] [--restricted] [--replace]
                                      JSON string or object. Use - for stdin. Optional --label or --replace.
  qa data remove ENV NAME            Preview removal, then repeat with --confirm REVISION
  qa account credentials ENV NAME --file - [--replace]
                                      Verify and store a test login from stdin JSON (username, password)
  qa account forget ENV NAME         Preview forgetting a local sign-in, then use --confirm REVISION
  qa mark ID [--title TEXT] [--note TEXT] [--pin|--unpin]   Read or edit local run details
  qa mark ID --wrong-expectation [--corrected-by RUN]       Flag a test assumption in new exports
  qa mark ID --clear-correction                            Undo that flag
  qa show ID                         Read a raw result
  qa summarize ID|latest             Ask the reporter for a fresh summary without rerunning the test
  qa lab --help                      Evaluate a test or compare reviewers on fixed evidence
  qa events ID [--follow]            Read the event ledger as JSON Lines
  qa diagnose ID                     Inspect failures, recovery, gaps and evidence
  qa metrics [ID|latest]             Inspect one trace, or summarize recent runs
  qa metrics --target ENV --last 20  Compare coverage, timings and repeated problems
  qa compare ID ID [--visual]        Compare checkpoints and optional screenshot changes
  qa usage [--days 30]               Token and cost receipts, including previews
  qa export ID|latest [--json]       Markdown brief or structured findings
  qa export ID --out PATH            New folder or .zip with brief, data and JSON Schema
  qa export --schema                 Show the agent export schema
  qa demo                            Run the offline examples
  qa doctor                          Check local paths and tools

  --json                  Print one machine-readable result
  --jsonl                 Stream a run and its final status as JSON Lines
  --include-images        Include private screenshots with export --out
  --collection ID         Group a new run or filter list and metrics
  --checks a,b            Explicit check IDs
  --screenshots           Save local captures for a pasted URL
  --no-screenshots        Disable screenshots for this test
  --widths 390,1280       One to five viewport widths
  --fixture NAME[,NAME]   Include specific saved entries, including restricted data
  --no-environment-data   Do not offer optional data for this test
  --allow-simulation      Permit a simulated setup for this non-submitting browser test
  --data FILE             One-run JSON fixture values for an agent test
  --read-paths /a,/b      Allow known read-only POSTs for this pasted URL
  --account NAME          Use the saved account state for this environment
  --agent, --pi           Plan and execute with configured models
  --no-agent              Use local checks only
  --fresh                 Start replay with the executor, skipping the earlier action sequence
  --no-scripts            Disable analysis and browser scripts
  --no-survey             Plan without inspecting the entry page first
  --response              Check the exact URL with a single guest GET. Without a goal, expect HTTP 200
  --steps N               Browser step limit per width (default 200)
  --allow-commit          Plan or authorize one sandbox submission, including --agent
  --save NAME             Save the test plan locally

Use npm run qa -- <command> from the checkout. Exit codes: pass 0, fail 1,
inconclusive or invalid 2, review 3, cancelled 130.`

async function cli() {
  if (process.argv[2] === "lab") return labCommand(process.argv.slice(3))
  if (process.argv[2] === "source") return sourceCommand(process.argv.slice(3))
  const { values: v, positionals: pos } = parseArgs({
    allowPositionals: true,
    options: {
      json: { type: "boolean" },
      jsonl: { type: "boolean" },
      title: { type: "string" },
      note: { type: "string" },
      pin: { type: "boolean" },
      unpin: { type: "boolean" },
      "wrong-expectation": { type: "boolean" },
      "corrected-by": { type: "string" },
      "clear-correction": { type: "boolean" },
      visual: { type: "boolean" },
      fresh: { type: "boolean" },
      recheck: { type: "boolean" },
      schema: { type: "boolean" },
      out: { type: "string" },
      "include-images": { type: "boolean" },
      help: { type: "boolean", short: "h" },
      file: { type: "string" },
      case: { type: "string" },
      collection: { type: "string" },
      run: { type: "string" },
      description: { type: "string" },
      save: { type: "string" },
      ready: { type: "string" },
      replace: { type: "boolean" },
      confirm: { type: "string" },
      port: { type: "string" },
      checks: { type: "string" },
      widths: { type: "string" },
      account: { type: "string" },
      fixture: { type: "string" },
      label: { type: "string" },
      restricted: { type: "boolean" },
      "no-environment-data": { type: "boolean" },
      "allow-simulation": { type: "boolean" },
      data: { type: "string" },
      "read-paths": { type: "string" },
      pi: { type: "boolean" },
      agent: { type: "boolean" },
      "no-agent": { type: "boolean" },
      screenshots: { type: "boolean" },
      "no-screenshots": { type: "boolean" },
      "no-scripts": { type: "boolean" },
      "no-survey": { type: "boolean" },
      response: { type: "boolean" },
      steps: { type: "string" },
      follow: { type: "boolean" },
      last: { type: "string" },
      target: { type: "string" },
      days: { type: "string" },
      requirement: { type: "string" },
      finding: { type: "string" },
      "from-test": { type: "string" },
      "from-run": { type: "string" },
      "allow-commit": { type: "boolean" },
      "accept-wording": { type: "string", multiple: true },
    },
  })
  const [cmd, ...args] = pos
  const flag = v["wrong-expectation"],
    undo = v["clear-correction"],
    replacement = v["corrected-by"]
  if (
    (flag || undo || replacement !== undefined) &&
    (cmd !== "mark" || (flag && undo) || (!flag && replacement !== undefined))
  )
    throw new InputError(
      "Use mark ID --wrong-expectation [--corrected-by RUN] or mark ID --clear-correction.",
    )
  if (v["accept-wording"] && cmd !== "promote")
    throw new InputError("Use --accept-wording only when promoting a recorded test.")
  if (v.recheck && (cmd !== "collection" || args[0] !== "run"))
    throw new InputError("Use --recheck with collection run ID.")
  if (v.response && (!["plan", "test", "run"].includes(cmd ?? "") || v.case))
    throw new InputError("Use --response with a new request to run or plan.")
  if (
    v["allow-simulation"] &&
    (!["plan", "test", "run"].includes(cmd ?? "") || v.case || v.response || v["allow-commit"])
  )
    throw new InputError("Use --allow-simulation only for a new non-submitting browser test.")
  if (v.finding !== undefined && cmd !== "draft") throw new InputError("Use --finding with draft.")
  if (
    cmd !== "mark" &&
    !(cmd === "data" && args[0] === "add") &&
    [v.title, v.note, v.pin, v.unpin].some((a) => a !== undefined)
  )
    throw new InputError("Use title, note and pin options only with mark.")
  if (v.visual && cmd !== "compare") throw new InputError("Use --visual with compare.")
  if (v.fresh && cmd !== "replay") throw new InputError("Use --fresh with replay.")
  if (v["no-environment-data"] && !["plan", "test", "run"].includes(cmd ?? ""))
    throw new InputError(
      "Use --no-environment-data with plan or run. Replay keeps the original data settings.",
    )
  if (v.jsonl && (v.json || !["run", "test", "replay", "smoke"].includes(cmd ?? "")))
    throw new InputError("Use --jsonl with run, test, smoke or replay, on its own.")
  const print = (v: unknown) => console.log(JSON.stringify(v, null, 2))
  if (v.help || !cmd || cmd === "help") return console.log(help)
  if (cmd === "skill") {
    if (args.length === 3 && (args[0] === "show" || args[0] === "note")) {
      const [, target, name] = args
      const current = editSkill({ op: "get", target, name })
      if (args[0] === "show") return print(current)
      if (!v.file) throw new InputError("Provide the note using --file. An empty file clears the note.")
      const note = readFileSync(v.file === "-" ? 0 : v.file, "utf8")
      return print(editSkill({ op: "note", target, name, revision: current.revision, note }))
    }
    if (args[0] === "add" && args.length === 3 && v.file) {
      let value
      try {
        value = JSON.parse(readFileSync(v.file === "-" ? 0 : v.file, "utf8"))
      } catch {
        throw new InputError("Provide a JSON file with a description and instructions.")
      }
      return print(editSkill({ op: "save", target: args[1], name: args[2], value }))
    }
    return print(packageCommand(args))
  }
  if (v.schema) {
    if (
      !["plan", "export"].includes(cmd) ||
      args.length ||
      Object.keys(v).some((k) => k !== "schema" && k !== "json")
    )
      throw new InputError("Use plan --schema or export --schema on its own.")
    return print(cmd === "plan" ? requestDocument() : schemaDocument())
  }
  init()
  if (cmd === "account" && args[0] === "credentials") {
    if (args.length !== 3 || v.file !== "-" || process.stdin.isTTY ||
      Object.keys(v).some((k) => !["json", "file", "replace", "label"].includes(k)))
      throw new InputError("Pipe a test login into account credentials ENV NAME --file - [--label TITLE] [--replace].")
    let fields
    try {
      fields = loginFields.parse(JSON.parse(readFileSync(0, "utf8")))
    } catch {
      throw new InputError("Use stdin JSON with just username and password.")
    }
    return print(await saveLogin({
      target: args[1], name: args[2], title: v.label || args[2], replace: v.replace, ...fields,
    }))
  }
  if ((cmd === "data" && args[0] === "remove") || (cmd === "account" && args[0] === "forget")) {
    if (args.length !== 3 || Object.keys(v).some((k) => k !== "json" && k !== "confirm"))
      throw new InputError("Choose an environment and one entry name to remove.")
    return print(removeEntry({ target: args[1], name: args[2], kind: cmd, revision: v.confirm }))
  }
  if (v.confirm !== undefined) throw new InputError("Use --confirm with data remove or account forget.")
  if (cmd === "data") {
    const [action, target, name] = args
    if (action === "list" && target && args.length === 2 && Object.keys(v).every((k) => k === "json"))
      return print(listData(target))
    if (
      action !== "add" ||
      !target ||
      !name ||
      args.length !== 3 ||
      (!v.file && !v.note) ||
      Object.keys(v).some((k) => !["note", "file", "label", "restricted", "replace", "json"].includes(k))
    )
      throw new InputError("Use data list ENV or data add ENV NAME with --file FILE or --note TEXT.")
    const values = v.file ? JSON.parse(readFileSync(v.file === "-" ? 0 : v.file, "utf8")) : {}
    return print(
      saveData({
        target,
        name,
        ...(typeof values === "string" ? { value: values } : { values }),
        info: {
          title: v.label || name,
          note: v.note,
          access: v.restricted ? "restricted" : undefined,
        },
        replace: v.replace,
      }),
    )
  }
  if (v.label || v.restricted) throw new InputError("Use data add to save test data.")
  if (
    v.collection !== undefined &&
    !["run", "replay", "smoke", "test", "list", "metrics", "plan"].includes(cmd)
  )
    throw new InputError("Use --collection when testing, listing runs or measuring results.")
  if ((v.run !== undefined || v.description !== undefined) && cmd !== "collection")
    throw new InputError("Use --run or --description with collection.")
  const group = v.collection !== undefined ? getCollection(v.collection) : undefined
  const fromTest = v["from-test"],
    fromRun = v["from-run"]
  const reuse = fromRun !== undefined || fromTest !== undefined
  if (
    reuse &&
    (!["run", "test", "plan"].includes(cmd) ||
      args.length !== 1 ||
      /\s/.test(args[0]!) ||
      v.requirement !== undefined ||
      v.case !== undefined ||
      v.file !== undefined ||
      fromTest === "" ||
      fromRun === "" ||
      (fromTest !== undefined && fromRun !== undefined))
  )
    throw new InputError(
      "Provide one target and one requirement source, either --from-run ID or --from-test NAME.",
    )
  const source = fromTest ? { test: fromTest } : fromRun ? { run: getId(fromRun) } : undefined
  const selectedGroups = group ? [group.id] : source ? memberships(source) : undefined
  const filterHistory = () => history().filter((r) => !group || group.runs.includes(r.id))
  if (cmd === "draft") {
    if (args.length !== 1 || !v.finding || Object.keys(v).some((k) => !["json", "finding"].includes(k)))
      throw new InputError("Use draft ID --finding REF. Get an observation ref from export ID --json.")
    const run = getRun(getId(args[0]!))
    const row = run.rows.find((row) => observationRef(row) === v.finding)
    const request = row && findingDraft(run, row)
    if (!request)
      throw new InputError(
        "Choose a new quality finding or failed smoke check from a completed, non-submitting test.",
      )
    return print(request)
  }
  if (cmd === "export" || (cmd === "collection" && args[0] === "export")) {
    const grouped = cmd === "collection"
    const chosen = grouped ? args[1] : args[0]
    if (
      !chosen ||
      args.length !== (grouped ? 2 : 1) ||
      Object.keys(v).some((k) => !["json", "out", "include-images"].includes(k))
    )
      throw new InputError(
        grouped
          ? "Use collection export ID with --json or --out PATH and optionally --include-images."
          : "Choose a completed run ID or latest.",
      )
    if (v["include-images"] && !v.out)
      throw new InputError("Choose a destination with --out to include screenshots.")
    const id = !grouped && chosen === "latest" ? history().find((r) => r.ended)?.id : chosen
    if (!id) throw new InputError("No completed run is available.")
    const b = grouped ? collectionHandoff(getCollection(id), history()) : handoff(getRun(id))
    if (v.out) {
      const path = saveExport(b, v.out, v["include-images"])
      return v.json ? print({ path, id }) : console.log(path)
    }
    if (v.json) return print(b)
    process.stdout.write(exportMarkdown(b))
    return
  }
  if (cmd === "collection") {
    const [action, id] = args
    if (!action || action === "list") return print(collections())
    if (action === "create" && id && args.length === 2)
      return print(editCollection({ op: "create", title: id, description: v.description }))
    if (action === "status" && id && args.length === 2 && Object.keys(v).every((k) => k === "json"))
      return print(caseHistory(history()).status(getCollection(id)))
    if (action === "preview" && id && args.length === 2 && Object.keys(v).every((k) => k === "json")) {
      const { previewBatch } = await import("./batch.ts")
      return print(await previewBatch(id))
    }
    if (action === "run" && id && args.length === 2) {
      if (Object.keys(v).some((k) => !["json", "agent", "recheck"].includes(k)))
        throw new InputError(
          "Use collection run ID with --json, --recheck or --agent. Authorize submissions individually.",
        )
      const { beginBatch } = await import("./batch.ts")
      if (v.recheck) {
        const status = caseHistory(history()).status(getCollection(id))
        if (!status.summary.attention) {
          if (status.summary.untested || status.summary.unavailable || !status.tests.length)
            process.exitCode = 2
          return print({
            recheck: true,
            items: [],
            skipped: [],
            summary: status.summary,
            message: "No completed tests need rechecking.",
          })
        }
      }
      const batch = await beginBatch({ id, allowModels: v.agent, recheck: v.recheck })
      const stop = () => batch.stop()
      process.once("SIGINT", stop)
      process.once("SIGTERM", stop)
      try {
        const state = await batch.done
        print(state)
        process.exitCode = state.cancelled
          ? 130
          : state.items.some((x) => x.verdict === "fail")
            ? 1
            : state.error ||
                state.skipped.length ||
                state.items.some((x) => !x.verdict || x.verdict === "inconclusive")
              ? 2
              : state.items.some((x) => x.verdict === "review")
                ? 3
                : 0
      } finally {
        process.off("SIGINT", stop)
        process.off("SIGTERM", stop)
      }
      return
    }
    if (action === "show" && id && args.length === 2) {
      const selection = getCollection(id)
      const results = history().filter((r) => selection.runs.includes(r.id))
      return print({
        ...selection,
        results,
        requirements: byRequirement(results),
        status: caseHistory(results).status(selection),
      })
    }
    if ((action === "add" || action === "remove") && id && args.length === 2 && !!v.case !== !!v.run) {
      const item = v.case ? { test: v.case } : { run: getId(v.run) }
      return print(editCollection({ op: action, id, item }))
    }
    throw new InputError(
      "Use collection create NAME, list, show ID, status ID, preview ID, export ID, run ID, or add/remove ID with --case NAME or --run ID.",
    )
  }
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
    const { unavailable: unavailableCases } = caseInventory()
    if (unavailableCases.length) process.exitCode = 2
    return print({
      unavailableCases,
      node: process.version,
      browser: path || "Missing. Set CHROME to the executable.",
      pi: hasPi(),
      defaultModel: runnerDefault(),
      scripts: runtimes(),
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
    if (args[0] === "cases") {
      const { available, unavailable } = caseInventory()
      const hidden = unavailable.filter((name) => !group || group.tests.includes(name))
      if (hidden.length) {
        process.exitCode = 2
        console.error("Unavailable saved tests: " + hidden.join(", ") + ". Run qa doctor for details.")
      }
      return print(
        available.filter((t) => !group || group.tests.includes(t.name)).map(({ prepared, ...item }) => item),
      )
    }
    if (args[0] === "collections") return print(collections())
    const all = filterHistory()
    if (v.json) return print(all)
    for (const run of all) console.log(`${run.id}  ${run.verdict.padEnd(12)}  ${run.target}  ${run.goal}`)
    return
  }
  function getId(id?: string) {
    const value = id === "latest" ? history()[0]?.id : id
    if (!value) throw new InputError("Choose a run ID or latest.")
    return value
  }
  const limit = (v: string | undefined, defaultValue: number, max: number) => {
    const count = Number(v ?? defaultValue)
    if (!Number.isInteger(count) || count <= 0 || count > max)
      throw new InputError("Choose a count from 1 to " + max + ".")
    return count
  }
  if (cmd === "summarize") {
    if (args.length !== 1) throw new InputError("Choose a completed run ID or latest.")
    const { summarize } = await import("./reporter.ts")
    const result = await summarize(getId(args[0]))
    return v.json ? print(result) : console.log(result.text)
  }
  if (cmd === "events") {
    const id = getId(args[0])
    let previous = 0
    const path = join(runPath(id), "events.jsonl")
    while (true) {
      const stillActive = active() === id
      const current = getRun(id)
      const lines = readFileSync(path, "utf8").split("\n")
      for (; previous < lines.length - 1; previous++) {
        const record = JSON.parse(lines[previous]!)
        console.log(JSON.stringify({ id, seq: previous + 1, ...record }))
      }
      if (!v.follow || current.ended || !stillActive) return
      await delay(350)
    }
  }
  if (cmd === "diagnose") return print(diagnose(getRun(getId(args[0]))))
  if (cmd === "metrics") {
    if (args.length) return print(measures(getRun(getId(args[0]))))
    const recent = filterHistory()
      .filter((r) => r.ended && (!v.target || v.target === r.target))
      .slice(0, limit(v.last, 30, 500))
    return print(aggregate(recent.map((r) => getRun(r.id))))
  }
  if (cmd === "compare") {
    if (args.length !== 2) throw new InputError("Use compare ID ID.")
    const before = getRun(getId(args[0])),
      after = getRun(getId(args[1]))
    const result = compare(before, after)
    if (!v.visual) return print(result)
    const { visualCompare } = await import("./visual.ts")
    return print({ ...result, visual: visualCompare(before, after) })
  }
  if (cmd === "usage") return print(localUsage(Date.now() - limit(v.days, 30, 3650) * 86_400_000))
  if (cmd === "scratch") {
    if (!args[0] || args.length > 2) throw new InputError("Use scratch ID [FILENAME].")
    const id = getId(args[0])
    getRun(id)
    if (args[1]) return process.stdout.write(readScratch(id, args[1]))
    return print(scratchFiles(id))
  }
  if (cmd === "promote") {
    if (args.length !== 2 || (v["no-agent"] && (v.agent || v.pi)))
      throw new InputError("Use promote ID NAME [--widths N | --agent].")
    const saved = await promote(getId(args[0]), args[1]!, {
      width: v.widths !== undefined ? Number(v.widths) : undefined,
      accepted: v["accept-wording"],
      agent: v.agent || v.pi,
    })
    return print({
      name: saved.name,
      agent: !!saved.request.agentPlan,
      widths: saved.request.widths,
      actions: saved.request.recording?.actions.length,
      acceptedWording: saved.request.recording?.acceptedWording?.map((c) => c.id),
      probes: saved.request.probes?.length,
    })
  }
  if (cmd === "mark") {
    if (args.length !== 1 || (v.pin && v.unpin))
      throw new InputError("Choose one run and only one pin setting.")
    const id = getId(args[0])
    if (v.title === undefined && v.note === undefined && !v.pin && !v.unpin && !flag && !undo) {
      getRun(id)
      return print(getMarker(id) ?? null)
    }
    return print(
      editMarker({
        id,
        title: v.title,
        note: v.note,
        pinned: v.pin ? true : v.unpin ? false : undefined,
        correction: undo
          ? null
          : flag
            ? { reason: "wrong-expectation", correctedBy: replacement }
            : undefined,
      }),
    )
  }
  if (cmd === "show") return print(getRun(getId(args[0])))
  if (cmd === "allow-origin") {
    allowOrigin(args[0] || "", args[1] || "")
    return print({ approved: args[1] })
  }
  if (cmd === "cancel") {
    cancel(args[0] || "")
    return print({ cancelling: args[0] })
  }
  let reported = 0
  async function execute(p: Plan, previous?: string) {
    let count = 0,
      activityCount = reported
    const task = start(p, {
      previous,
      collections: selectedGroups,
      saved: cmd === "run" || cmd === "test" || cmd === "smoke" ? (v.save ?? v.case) : undefined,
      allowCommit: v["allow-commit"],
      onEvent: v.jsonl ? (id, m) => console.log(JSON.stringify({ id, ...m })) : undefined,
      onChange: (r) => {
        if (v.jsonl) return
        if (!v.json && r.activity && r.activity.length > activityCount) {
          for (const a of r.activity.slice(activityCount)) console.error(a.role + " · " + a.description)
          activityCount = r.activity.length
        }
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
      if (!v.json && !v.jsonl) console.error("Run " + task.id)
      const r = await task.done
      if (v.jsonl) console.log(JSON.stringify({ type: "result", ...summary(r), usage: measures(r).usage }))
      else if (v.json) print(r)
      else {
        for (const row of r.rows)
          console.log(
            `${row.status.toUpperCase().padEnd(13)} ${row.width ? row.width + "px" : scopeLabel(row)}  ${row.title} — ${row.actual}`,
          )
        console.log(
          `\n${r.verdict.toUpperCase()} · ${r.coverage.reached}/${r.coverage.required} observations`,
        )
        for (const gap of [...p.coverageGaps, ...r.coverage.missing]) console.log("Gap · " + gap)
        const m = measures(r)
        if (m.usage.calls) {
          const u = m.usage
          const tokens = u.metered
            ? u.total + " tokens (" + u.metered + "/" + u.calls + " calls)"
            : "Token usage unavailable"
          const price =
            u.usd === undefined
              ? "Cost unavailable"
              : "$" + u.usd.toFixed(4) + " (" + u.pricing + ", " + u.priced + "/" + u.calls + " calls)"
          console.log(u.calls + " model calls · " + tokens + " · " + price)
        }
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
  if (cmd === "replay") return execute(replay(args[0] || "", v.fresh), args[0])
  if (!["run", "plan", "test", "smoke"].includes(cmd)) throw new InputError(help)
  if ([!!v.file, !!v.case, !!args.length].filter(Boolean).length !== 1)
    throw new InputError("Provide one request, --file or --case.")
  if (
    cmd === "smoke" &&
    (args.length !== 1 ||
      v.case ||
      v.file ||
      v.checks ||
      v.requirement ||
      v.fixture ||
      v.data ||
      /\s/.test(args[0]!))
  )
    throw new InputError(
      "Use smoke with a single URL or environment. Provide a requirement with run instead.",
    )
  if (v.screenshots && v["no-screenshots"]) throw new InputError("Choose one screenshot setting.")
  const saved = v.case ? loadCase(v.case) : undefined
  if ((v.file === "-" || v.requirement === "-") && v.data === "-")
    throw new InputError("Read only one file from standard input.")
  if (v.file && v.file !== "-" && !existsSync(v.file)) throw new InputError("Test file not found.")
  const readInput = (path: string) => readFileSync(path === "-" ? 0 : path, "utf8")
  const input = saved?.request ?? (v.file ? readInput(v.file) : args.join(" "))
  if (v.requirement && (args.length !== 1 || (v.requirement !== "-" && !existsSync(v.requirement))))
    throw new InputError("Provide one target and a readable requirement file.")
  // A new destination gets only the story. Never merge its setup with an
  // earlier plan, script bundle, account, recording or submission scope.
  const goal = source?.test
    ? loadCase(source.test).request.goal
    : source?.run
      ? getRun(source.run).plan.goal
      : undefined
  const req =
    goal !== undefined
      ? parse({ target: address(args[0]!), goal })
      : cmd === "smoke"
        ? parse({ target: address(args[0]!), goal: smokeGoal, checks: ["smoke"] })
        : v.requirement
          ? parse({ target: address(args[0]!), goal: readInput(v.requirement) })
          : parse(input)
  if (v.response) {
    req.responseOnly = true
    if (!v.file && !v.requirement && !source && !splitRequest(args.join(" ")).goal && req.goal === smokeGoal)
      req.goal = responseGoal
  }
  if (v.screenshots || cmd === "smoke") req.screenshots = true
  if (v["no-screenshots"]) req.screenshots = false
  if (v.checks) req.checks = v.checks.split(",")
  if (v.widths) req.widths = v.widths.split(",").map(Number)
  if (v.account) req.account = v.account
  if (v["no-environment-data"]) req.environmentData = false
  if (v["allow-simulation"]) req.allowSimulation = true
  if (v.fixture) req.fixture = selection(v.fixture.split(",").map((s) => s.trim()))
  if ((v.agent || v.pi) && v["no-agent"]) throw new InputError("Choose one execution mode.")
  if (v.pi || v.agent) req.usePi = true
  if (v["no-agent"]) req.usePi = false
  if (v["no-scripts"]) req.scripts = false
  if (v.steps !== undefined) req.maxSteps = Number(v.steps)
  if (v["read-paths"]) req.readPaths = v["read-paths"].split(",")
  const data = v.data ? JSON.parse(readInput(v.data)) : undefined
  const controller = new AbortController()
  const abort = () => controller.abort()
  process.once("SIGINT", abort)
  process.once("SIGTERM", abort)
  const p = await plan(req, config(), controller.signal, {
    values: data,
    survey: cmd !== "plan" && !v["no-survey"],
    progress: {
      activity: (item) => {
        if (cmd === "plan" || saved || req.agentPlan) return
        if (v.jsonl) console.log(JSON.stringify({ type: "planning", item }))
        else if (!v.json) {
          reported++
          console.error(item.role + " · " + item.description)
        }
      },
    },
    prepared: saved?.prepared,
    allowCommit: v["allow-commit"] || saved?.requiresCommit,
  }).finally(() => {
    process.off("SIGINT", abort)
    process.off("SIGTERM", abort)
  })
  if (saved && p.revision !== saved.revision && cmd !== "plan")
    throw new InputError("The saved test or environment has changed. Review the plan before saving again.")
  if (v.save)
    storeTest(
      [v.save, frozen(p), p.revision, preparedFiles(p), p.effect === "commit"],
      selectedGroups,
      saved ? { test: saved.name } : undefined,
    )
  if (cmd === "plan") return print(p)
  return execute(p)
}
cli().catch((error) => {
  const message =
    (error as NodeJS.ErrnoException).code === "EADDRINUSE"
      ? "That port is in use. Choose another with --port."
      : explain(error)
  const setup = error instanceof SkillSetupRequest ? error.setup : undefined
  if (process.argv.includes("--jsonl")) console.log(JSON.stringify({ type: "error", error: message, setup }))
  else if (process.argv.includes("--json")) console.log(JSON.stringify({ error: message, setup }))
  else console.error(message)
  process.exitCode = 2
})
