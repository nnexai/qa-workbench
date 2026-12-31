#!/usr/bin/env node
import { existsSync } from "node:fs"
import { count as limit, csv, jsonInput, onlyOptions, readText } from "./cli-input.ts"
import { cliHelp } from "./cli-help.ts"
import { environmentCommand } from "./environment-cli.ts"
import { accountCommand, dataCommand, modelsCommand, skillCommand } from "./setup-cli.ts"
import { caseCommand, collectionCommand, collectionScope, runId as getId } from "./library-cli.ts"
import { evidenceCommand } from "./evidence-cli.ts"
import { receipt, sessionCommand, stateCommand } from "./state-cli.ts"
import { live } from "./live.ts"
import { parseArgs } from "node:util"
import { setTimeout as delay } from "node:timers/promises"
import { editMarker, getMarker } from "./marker.ts"
import { selectRequirements, selectRuns, statuses } from "./history-view.ts"
import { findingDraft } from "./draft.ts"
import { diagnose } from "./insights.ts"
import { aggregate, measures } from "./metrics.ts"
import { localUsage } from "./meter.ts"
import { join } from "node:path"
import { handoff, schemaDocument } from "./handoff.ts"
import {
  collectionHandoff,
  exportMarkdown,
  savedTestsCode,
  savedTestsHandoff,
  saveExport,
} from "./collection-handoff.ts"
import { login } from "./accounts.ts"
import { chrome } from "./browser.ts"
import { collections, getCollection, memberships, storeTest } from "./collections.ts"
import { openapiCommand } from "./openapi-cli.ts"
import { reuseCommand } from "./reuse-cli.ts"
import { sourceCommand } from "./source-cli.ts"
import { labCommand } from "./lab-cli.ts"
import { savedSmoke, smokePath, smokePreview } from "./smoke-cli.ts"
import { selection } from "./data-selection.ts"
import {
  caseInventory,
  config,
  configPath,
  dataDir,
  getRun,
  hasCase,
  init,
  loadCase,
  runPath,
} from "./local.ts"
import { observationRef, scopeLabel } from "./scopes.ts"
import { explain, InputError, key, type Plan } from "./model.ts"
import { address, isAddress, responseGoal, smokeGoal, splitRequest } from "./request.ts"
import { environments, frozen, parse, plan, requestDocument } from "./plan.ts"
import { readScratch, runtimes, scratchFiles, preparedFiles } from "./scratch.ts"
import { hasPi, runnerDefault } from "./pi.ts"
import { allowOrigin } from "./redirect.ts"
import { code, summary } from "./results.ts"
import { active, cancel, history, replay, start, promote } from "./run.ts"

async function cli() {
  const argv = process.argv.slice(2)
  if (argv[0] === "--json") argv.push(argv.shift()!)
  const [name, ...tail] = argv
  const print = (value: unknown) => console.log(JSON.stringify(value, null, 2))
  if (!name || name === "help" || name === "--skill" || argv.includes("--help") || argv.includes("-h"))
    return cliHelp(argv)
  if (name === "android") {
    const { androidCommand } = await import("./android/cli.ts")
    return print(await androidCommand(tail))
  }
  if (name === "verify") {
    const { verifyCommand } = await import("./verify/cli.ts")
    const result = await verifyCommand(tail)
    if (typeof result === "string") return process.stdout.write(result)
    return print(result)
  }
  if (name === "stability") {
    const { stabilityCommand } = await import("./stability/cli.ts")
    const result = await stabilityCommand(tail)
    if (typeof result === "string") return process.stdout.write(result)
    return print(result)
  }
  if (name === "api-strength") {
    const { apiStrengthCommand } = await import("./api-strength-cli.ts")
    const result = await apiStrengthCommand(tail)
    if (typeof result === "string") return process.stdout.write(result)
    return print(result)
  }
  if (name === "project" || name === "work") {
    const { projectCommand, workCommand } = await import("./work/cli.ts")
    const result = name === "project" ? projectCommand(tail) : await workCommand(tail)
    if (typeof result === "string") return process.stdout.write(result)
    return print(result)
  }
  if (name === "lab") return labCommand(tail)
  if (name === "source") return sourceCommand(tail)
  if (name === "openapi" || name === "reuse") {
    const result = await (name === "openapi" ? openapiCommand : reuseCommand)(tail)
    if (typeof result === "string") return process.stdout.write(result)
    return print(result)
  }
  if (name === "env" || name === "journey") return print(environmentCommand(name, tail))
  if (name === "models") return print(modelsCommand(tail))
  if (name === "skill") return print(skillCommand(tail))
  if (name === "account") return print(await accountCommand(tail))
  if (name === "data") return print(dataCommand(tail))
  if (name === "case") return print(caseCommand(tail))
  if (name === "collection" && tail[0] !== "export") return print(await collectionCommand(tail))
  if (["state", "status", "wait", "show", "remove"].includes(name))
    return print(await stateCommand(name, tail))
  if (
    ["planning", "start", "save"].includes(name) ||
    (name === "preview" && ["show", "discard"].includes(tail[0] ?? ""))
  )
    return print(await sessionCommand(name, tail))
  if (["evidence", "compare", "report"].includes(name)) return print(evidenceCommand(name, tail))
  const { values: v, positionals: pos, tokens } = parseArgs({
    args: argv,
    allowPositionals: true,
    tokens: true,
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
      summary: { type: "boolean" },
      pinned: { type: "boolean" },
      unassigned: { type: "boolean" },
      "by-requirement": { type: "boolean" },
      query: { type: "string" },
      status: { type: "string" },
      revision: { type: "string" },
      previous: { type: "string" },
      fresh: { type: "boolean" },
      schema: { type: "boolean" },
      out: { type: "string" },
      saved: { type: "boolean" },
      "include-images": { type: "boolean" },
      file: { type: "string" },
      case: { type: "string" },
      collection: { type: "string" },
      save: { type: "string" },
      path: { type: "string", multiple: true },
      plan: { type: "boolean" },
      ready: { type: "string" },
      replace: { type: "boolean" },
      port: { type: "string" },
      android: { type: "boolean" },
      install: { type: "boolean" },
      checks: { type: "string" },
      widths: { type: "string" },
      account: { type: "string" },
      fixture: { type: "string" },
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
      verify: { type: "boolean" },
      "verify-as": { type: "string" },
    },
  })
  const [operation, ...args] = pos
  const cmd = operation === "history" ? "list" : operation
  if (operation === "history" && args.length)
    throw new InputError("Use qa history with filters. See qa history --help.")
  if (!cmd) return cliHelp(argv)
  if (v.schema) {
    if (
      !["plan", "export"].includes(cmd) ||
      args.length ||
      Object.keys(v).some((k) => k !== "schema" && k !== "json")
    )
      throw new InputError("Use plan --schema or export --schema on its own.")
    return print(cmd === "plan" ? requestDocument() : schemaDocument())
  }
  const options: Record<string, string[]> = {
    ui: ["port", "android", "install"],
    doctor: [],
    demo: [],
    login: ["ready", "replace"],
    draft: ["finding"],
    collection: ["out", "include-images", "saved"],
    export: ["out", "include-images"],
    list: ["target", "query", "pinned", "status", "last", "collection", "unassigned", "by-requirement"],
    summarize: [],
    events: ["follow"],
    diagnose: [],
    metrics: ["last", "target", "collection"],
    usage: ["days"],
    scratch: [],
    "allow-origin": [],
    cancel: [],
    mark: [
      "title",
      "note",
      "pin",
      "unpin",
      "wrong-expectation",
      "corrected-by",
      "clear-correction",
      "revision",
    ],
    promote: ["agent", "pi", "no-agent", "widths", "accept-wording", "verify"],
    replay: ["collection", "fresh", "allow-commit", "jsonl", "summary"],
  }
  const requestOptions = [
    "file",
    "requirement",
    "from-run",
    "from-test",
    "widths",
    "account",
    "fixture",
    "data",
    "no-environment-data",
    "read-paths",
    "pi",
    "agent",
    "screenshots",
    "no-screenshots",
    "no-scripts",
    "response",
    "steps",
    "allow-simulation",
  ]
  const planned = [...requestOptions, "case", "no-agent", "checks", "allow-commit"]
  options.plan = [...planned, "save", "collection"]
  options.preview = [...planned, "previous", "port", "no-survey"]
  options.launch = [...requestOptions, "collection", "port"]
  options.run = options.test = [...options.plan, "no-survey", "jsonl", "summary", "verify-as"]
  options.smoke = [
    "path",
    "plan",
    "save",
    "collection",
    "widths",
    "screenshots",
    "no-screenshots",
    "read-paths",
    "jsonl",
    "summary",
    "no-agent",
  ]
  if (!Object.hasOwn(options, cmd)) throw new InputError("Unknown command. Use qa --help to list commands.")
  if (v.jsonl && (v.json || v.summary)) throw new InputError("Use --jsonl without --json or --summary.")
  if (v.plan && (v.jsonl || v.summary)) throw new InputError("Use --plan on its own or with --json.")
  if (v.summary) v.json = true
  const flag = v["wrong-expectation"],
    undo = v["clear-correction"],
    replacement = v["corrected-by"]
  if ((flag && undo) || (!flag && replacement !== undefined))
    throw new InputError(
      "Use mark ID --wrong-expectation [--corrected-by RUN] or mark ID --clear-correction.",
    )
  if (v.response && v.case) throw new InputError("Use --response with a new request.")
  if (v["allow-simulation"] && (v.case || v.response || v["allow-commit"]))
    throw new InputError("Use --allow-simulation only for a new non-submitting browser test.")
  init()
  const grouped = v.collection === undefined ? undefined : csv(v.collection).map((id) => getCollection(id))
  if (grouped && grouped.length > 1 && (cmd === "list" || cmd === "metrics"))
    throw new InputError("Filter on one collection at a time.")
  const group = grouped?.[0]
  const fromTest = v["from-test"],
    fromRun = v["from-run"]
  const reuse = fromRun !== undefined || fromTest !== undefined
  if (
    reuse &&
    (!["run", "test", "plan", "preview", "launch"].includes(cmd) ||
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
  onlyOptions(v, options[cmd]!)
  const verifyAs = v["verify-as"] === undefined ? undefined : await import("./verify-as.ts")
  verifyAs?.checkGoal(args, v, tokens.flatMap((t) => (t.kind === "option" ? [t.name] : [])))
  const arity: Record<string, number> = {
    demo: 0,
    doctor: 0,
    ui: 0,
    usage: 0,
    cancel: 1,
    "allow-origin": 2,
    diagnose: 1,
    events: 1,
  }
  if (Object.hasOwn(arity, cmd) && args.length !== arity[cmd])
    throw new InputError("Check the arguments with qa " + cmd + " --help.")
  const source = fromTest ? { test: fromTest } : fromRun ? { run: getId(fromRun) } : undefined
  const selectedGroups = grouped ? grouped.map((g) => g.id) : source ? memberships(source) : undefined
  const filterHistory = () => {
    const scope = collectionScope(group, v.unassigned)
    return history().filter((r) => scope.run(r.id))
  }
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
    if (!chosen || args.length !== (grouped ? 2 : 1) || v.out === "")
      throw new InputError(
        grouped
          ? "Use collection export ID [--saved] with --json or --out PATH and optionally --include-images."
          : "Choose a completed run ID or latest.",
      )
    if (v["include-images"] && !v.out)
      throw new InputError("Choose a destination with --out to include screenshots.")
    const id = !grouped && chosen === "latest" ? history().find((r) => r.ended)?.id : chosen
    if (!id) throw new InputError("No completed run is available.")
    const b = !grouped
      ? handoff(getRun(id))
      : v.saved
        ? savedTestsHandoff(getCollection(id))
        : collectionHandoff(getCollection(id), history())
    const saved = b.format === "qa-workbench/saved-tests-v1" ? b : undefined
    if (saved) process.exitCode = savedTestsCode(saved)
    if (v.out) {
      const path = saveExport(b, v.out, v["include-images"])
      if (!v.json) return console.log(path)
      if (!saved) return print({ path, id })
      const { ready, summary, missingSummaries } = saved
      return print({ path, id, ready, summary, missingSummaries })
    }
    if (v.json) return print(b)
    process.stdout.write(exportMarkdown(b))
    return
  }
  if (cmd === "ui") {
    if (v.install && !v.android) throw new InputError("Use qa ui --android --install to set up a private Android host.")
    const { serve, checkedPort } = await import("./server.ts")
    const port = checkedPort(Number(v.port ?? process.env.QA_PORT ?? 4185))
    if (v.android) {
      const { operatorBackend, androidSetup } = await import("./android/setup.ts")
      const backend = operatorBackend(true)
      console.error("APK uploads enabled for this session. Use trusted builds only.")
      if (v.install) {
        const installed = await androidSetup(true)
        if ("cancelled" in installed) return
      } else console.error(backend.profile.isolation)
    }
    const api = await serve(port)
    if (v.json) console.log(JSON.stringify({ url: api.url, data: dataDir }))
    else {
      console.log("QA Workbench is ready at " + api.url + (v.android ? "/#runs/android" : ""))
      console.log("Local data stays in " + dataDir)
    }
    let closing = false
    const stop = async () => {
      if (closing) return
      closing = true
      await api.close()
      process.exit(0)
    }
    // Closing an SSH terminal can send HUP before TERM. Keep the handlers
    // installed until the phone has stopped and pending cleanup has drained.
    process.on("SIGHUP", stop)
    process.on("SIGTERM", stop)
    process.on("SIGINT", stop)
    return
  }
  if (cmd === "doctor") {
    const { isolationProbe } = await import("./work/sandbox.ts")
    const { projectList } = await import("./work/projects.ts")
    const projects = projectList()
    const isolation = isolationProbe()
    if (projects.unavailable.length || (projects.projects.length && !isolation.available)) process.exitCode = 2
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
      projectWork: {
        isolation, registered: projects.projects.map((p) => p.id), unavailable: projects.unavailable,
      },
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
    if (args.length > 1 || (args[0] && !["runs", "cases", "collections", "environments"].includes(args[0])))
      throw new InputError("Use list, list environments, list cases or list collections.")
    if (args[0] === "environments" || args[0] === "collections") onlyOptions(v, [])
    if (args[0] === "environments") return print(environments())
    if (args[0] === "cases") {
      onlyOptions(v, ["collection", "unassigned"])
      const scope = collectionScope(group, v.unassigned)
      const { available, unavailable } = caseInventory()
      const hidden = unavailable.filter(scope.test)
      if (hidden.length) {
        process.exitCode = 2
        console.error("Unavailable saved tests: " + hidden.join(", ") + ". Run qa doctor for details.")
      }
      return print(available.filter((t) => scope.test(t.name)).map(({ prepared, ...item }) => item))
    }
    if (args[0] === "collections") return print(collections())
    if (
      v.status !== undefined &&
      !Object.hasOwn(statuses, v.status) &&
      !["all", "attention"].includes(v.status)
    )
      throw new InputError("Choose all, attention, running, pass, fail, review, cancelled or inconclusive.")
    const runs = filterHistory()
    const matches = selectRuns(runs, v, operation === "history")
    const end = v.last === undefined ? undefined : limit(v.last, 30, 500)
    if (v["by-requirement"]) return print(selectRequirements(runs, matches).slice(0, end))
    const all = matches.slice(0, end)
    if (v.json || operation === "history") return print(all)
    for (const run of all) console.log(`${run.id}  ${run.verdict.padEnd(12)}  ${run.target}  ${run.goal}`)
    return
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
    const records: unknown[] = []
    const path = join(runPath(id), "events.jsonl")
    while (true) {
      const stillActive = active() === id
      const current = getRun(id)
      const lines = readText(path).split("\n")
      for (; previous < lines.length - 1; previous++) {
        const record = JSON.parse(lines[previous]!)
        const event = { id, seq: previous + 1, ...record }
        if (v.json) records.push(event)
        else console.log(JSON.stringify(event))
      }
      if (!v.follow || current.ended || !stillActive) return v.json ? print(records) : undefined
      await delay(350)
    }
  }
  if (cmd === "diagnose") return print(diagnose(getRun(getId(args[0]))))
  if (cmd === "metrics") {
    if (args.length) {
      onlyOptions(v, [])
      if (args.length !== 1) throw new InputError("Choose a single run ID or latest.")
      return print(measures(getRun(getId(args[0]))))
    }
    const recent = filterHistory()
      .filter((r) => r.ended && (!v.target || v.target === r.target))
      .slice(0, limit(v.last, 30, 500))
    return print(aggregate(recent.map((r) => getRun(r.id)), recent))
  }
  if (cmd === "usage") return print(localUsage(Date.now() - limit(v.days, 30, 3650) * 86_400_000))
  if (cmd === "scratch") {
    if (!args[0] || args.length > 2) throw new InputError("Use scratch ID [FILENAME].")
    const id = getId(args[0])
    getRun(id)
    if (args[1]) {
      const content = readScratch(id, args[1])
      return v.json ? print({ name: args[1], content }) : process.stdout.write(content)
    }
    return print(scratchFiles(id))
  }
  if (cmd === "promote") {
    if (args.length !== 2 || (v["no-agent"] && (v.agent || v.pi)))
      throw new InputError("Use promote ID NAME [--widths N] [--verify] or promote ID NAME --agent.")
    const id = getId(args[0])
    const options = {
      width: v.widths !== undefined ? Number(v.widths) : undefined,
      accepted: v["accept-wording"],
      agent: v.agent || v.pi,
    }
    const check = v.verify ? await import("./promote-verify.ts") : undefined
    const { saved, verification } = check
      ? await check.promoteAndVerify(id, args[1]!, options)
      : { saved: await promote(id, args[1]!, options), verification: undefined }
    if (verification && verification.status !== "queued") process.exitCode = 2
    return print({
      name: saved.name,
      agent: !!saved.request.agentPlan,
      widths: saved.request.widths,
      actions: saved.request.recording?.actions.length,
      acceptedWording: saved.request.recording?.acceptedWording?.map((c) => c.id),
      probes: saved.request.probes?.length,
      verification: verification && check?.replayReceipt(saved, verification),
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
        revision: v.revision === "null" ? null : v.revision,
        correction: undo
          ? null
          : flag
            ? { reason: "wrong-expectation", correctedBy: replacement }
            : undefined,
      }),
    )
  }
  if (cmd === "allow-origin") {
    allowOrigin(args[0] || "", args[1] || "")
    return print({ approved: args[1] })
  }
  if (cmd === "cancel") {
    cancel(args[0] || "")
    return print({ cancelling: args[0] })
  }
  let reported = 0
  async function measure(p: Plan, previous?: string) {
    let count = 0,
      activityCount = reported
    const task = start(p, {
      previous,
      collections: selectedGroups,
      saved: cmd === "run" || cmd === "test" || cmd === "smoke" ? (v.save ?? v.case) : undefined,
      allowCommit: v["allow-commit"],
      allowSimulation: v["allow-simulation"],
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
      return await task.done
    } finally {
      process.off("SIGINT", interrupt)
      process.off("SIGTERM", interrupt)
    }
  }
  async function execute(p: Plan, previous?: string) {
    const r = await measure(p, previous)
    if (v.jsonl) console.log(JSON.stringify({ type: "result", ...summary(r), usage: measures(r).usage }))
    else if (v.json) print(v.summary ? receipt(r) : r)
    else {
      for (const row of r.rows)
        console.log(
          `${row.status.toUpperCase().padEnd(13)} ${row.width ? row.width + "px" : scopeLabel(row)}  ${row.title} — ${row.actual}`,
        )
      console.log(`\n${r.verdict.toUpperCase()} · ${r.coverage.reached}/${r.coverage.required} observations`)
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
  if (cmd === "replay") {
    if (args.length !== 1) throw new InputError("Use replay ID or replay latest.")
    const id = getId(args[0])
    return execute(replay(id, v.fresh), id)
  }
  if (cmd === "preview" && (v.previous !== undefined || v.case !== undefined)) {
    if (args.length || (v.case !== undefined && v.previous !== undefined))
      throw new InputError("Choose one preview source.")
    onlyOptions(v, ["port", "case", "previous"])
    const payload = v.case !== undefined ? { saved: v.case } : { previous: getId(v.previous) }
    return print(await (await live(v.port))("plan", payload))
  }
  if (v.save && hasCase(v.save) && (cmd !== "plan" || v.case !== v.save))
    throw new InputError(
      "That test name already exists. Choose another or review it with plan --case NAME --save NAME.",
    )
  if (cmd === "plan" && grouped && !v.save) throw new InputError("Use --collection with --save or a run.")
  if (v.save && v.save === v.case && grouped)
    throw new InputError("Use collection assign to change membership of a saved test.")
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
      "Use smoke with a single URL or environment. Choose another page of a saved site with --path /page. Provide a requirement with run instead.",
    )
  if (v.screenshots && v["no-screenshots"]) throw new InputError("Choose one screenshot setting.")
  const saved = v.case ? loadCase(v.case) : undefined
  if ((v.file === "-" || v.requirement === "-") && v.data === "-")
    throw new InputError("Read only one file from standard input.")
  if (v.file && v.file !== "-" && !existsSync(v.file)) throw new InputError("Test file not found.")
  const input = saved?.request ?? (v.file ? readText(v.file) : args.join(" "))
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
          ? parse({ target: address(args[0]!), goal: readText(v.requirement) })
          : parse(input)
  if (v.response) {
    req.responseOnly = true
    if (!v.file && !v.requirement && !source && !splitRequest(args.join(" ")).goal && req.goal === smokeGoal)
      req.goal = responseGoal
  }
  if (cmd === "smoke") {
    const path = smokePath(req.target, v.path)
    if (path !== undefined) req.path = path
  }
  if (v.screenshots || cmd === "smoke") req.screenshots = true
  if (v["no-screenshots"]) req.screenshots = false
  if (v.checks !== undefined) req.checks = csv(v.checks)
  if (v.widths !== undefined) req.widths = csv(v.widths).map(Number)
  if (v.account) req.account = v.account
  if (v["no-environment-data"]) req.environmentData = false
  if (v["allow-simulation"]) req.allowSimulation = true
  // A stand-in cannot verify a deployment, so never offer one to the planner.
  if (verifyAs) req.allowSimulation = false
  if (v.fixture !== undefined) req.fixture = selection(csv(v.fixture))
  if ((v.agent || v.pi) && v["no-agent"]) throw new InputError("Choose one execution mode.")
  if (v.pi || v.agent) req.usePi = true
  if (v["no-agent"]) req.usePi = false
  if (v["no-scripts"]) req.scripts = false
  if (v.steps !== undefined) req.maxSteps = Number(v.steps)
  if (v["read-paths"] !== undefined) req.readPaths = csv(v["read-paths"])
  const data = v.data ? jsonInput(v.data) : undefined
  if (cmd === "preview" || cmd === "launch") {
    const api = await live(v.port)
    if (cmd === "preview")
      return print(
        await api("plan", {
          input: req,
          values: data,
          allowCommit: v["allow-commit"],
          survey: !v["no-survey"],
        }),
      )
    if (req.usePi === false)
      throw new InputError("Launch needs an agent request. Use preview for local checks.")
    req.usePi = true
    return print(await api("launch", { input: req, values: data, collections: selectedGroups }))
  }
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
  if (saved && v.save === saved.name && p.coverageGaps.length)
    throw new InputError("A required check is missing. Keep the saved test and review the plan.")
  if (v.plan) {
    // Find anything that would stop the save, such as its name, without saving.
    if (v.save) {
      key.parse(v.save)
      frozen(p)
    }
    if (v.json) print(p)
    else console.log(smokePreview(p, v.save))
    if (v.save && isAddress(p.request.target)) console.error("\n" + savedSmoke(p, v.save, true))
    return
  }
  if (v.save)
    storeTest(
      [v.save, frozen(p), p.revision, preparedFiles(p), p.effect === "commit"],
      selectedGroups,
      saved ? { test: saved.name } : undefined,
      saved && v.save === saved.name ? saved.updated : null,
    )
  if (cmd === "plan") return print(p)
  if (verifyAs) {
    const say = v.json ? undefined : (text: string) => console.error(text)
    const result = await verifyAs.saveAndRemeasure(await measure(p), v["verify-as"]!, say)
    process.exitCode = code(result.outcome)
    return print(result)
  }
  if (cmd !== "smoke" || !v.save) return execute(p)
  try {
    return await execute(p)
  } finally {
    // Say it last, where the results cannot push it out of view. Output for
    // programs stays on stdout and only a test left out of a site needs a note.
    if (!(v.json || v.jsonl) || isAddress(p.request.target)) console.error("\n" + savedSmoke(p, v.save))
  }
}
cli().catch((error) => {
  const errno = (error as NodeJS.ErrnoException).code
  const option = (error as Error).message?.match(/['"](--?[a-zA-Z0-9-]+)['"]/)?.[1]
  const message = errno?.startsWith("ERR_PARSE_ARGS_")
    ? "Invalid " + (option || "command option") + ". Check the command's --help."
    : errno === "EADDRINUSE"
      ? "That port is in use. Choose another with --port."
      : explain(error)
  const setup = error instanceof InputError && "setup" in error ? error.setup : undefined
  if (process.argv.includes("--jsonl")) console.log(JSON.stringify({ type: "error", error: message, setup }))
  else if (process.argv.includes("--json") || process.argv.includes("--summary"))
    console.log(JSON.stringify({ error: message, setup }))
  else console.error(message)
  process.exitCode = 2
})
