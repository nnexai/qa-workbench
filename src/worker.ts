import { checkHost, HostBlocked, prepareSkills } from "./skill-runtime.ts"
import { selectSkills } from "./skills.ts"
import { blocker } from "./skill-spec.ts"
import { executeSources } from "./source-checks.ts"
import {
  liveRuleSchema,
  listProofSchema,
  orderProofSchema,
  priceProofSchema,
  sumProofSchema,
} from "./actions.ts"
import { downloadProofSchema } from "./evidence-spec.ts"
import { ApiMatches } from "./page-api.ts"
import { apiProofSchema } from "./page-api-spec.ts"
import { scheduled } from "./scopes.ts"
import { pathToFileURL } from "node:url"
import { dataReferences, fieldsFor, selectedValues } from "./test-data.ts"
import { createHash } from "node:crypto"
import { attachWordingNote } from "./review.ts"
import { join } from "node:path"
import { writeFileSync } from "node:fs"
import { z } from "zod"
import type { Browser } from "playwright-core"
import { AccountBlocked, entry, launch, openPage, settle, newTraffic, httpSummary } from "./browser.ts"
import { captureFor, screenshotMasks } from "./regions.ts"
import { smoke } from "./smoke.ts"
import { QualityMonitor } from "./quality.ts"
import { networkSchema } from "./http-observations.ts"
import { probe, runBuiltin, runSteps, type Kit } from "./checks.ts"
import { waitForOrigin } from "./redirect.ts"
import { explore } from "./explore.ts"
import { priorHints, reusableSteps } from "./insights.ts"
import { getRun, moduleDir, runPath } from "./local.ts"
import {
  InputError,
  regionsSchema,
  key,
  type Check,
  type Finding,
  type Message,
  type WordingNote,
  type Plan,
  type Progress,
  type Row,
  type Role,
  type Recording,
} from "./model.ts"
import { resolvePlan, revision } from "./plan.ts"
import { scrubber, requirementScrubber } from "./pi.ts"
import { executeAgent, reportRoles } from "./agent.ts"
import { BrowserSession } from "./session.ts"
import { Scratch } from "./scratch.ts"

const findingSchema = z.strictObject({
  live: liveRuleSchema.optional(),
  listProof: listProofSchema.optional(),
  sumProof: sumProofSchema.optional(),
  priceProof: priceProofSchema.optional(),
  order: orderProofSchema.optional(),
  downloadProof: downloadProofSchema.optional(),
  apiProof: apiProofSchema.optional(),
  id: key,
  title: z.string().min(1).max(240),
  status: z.enum(["pass", "fail", "review", "inconclusive"]),
  expected: z.string().max(2500),
  actual: z.string().max(4000),
  advice: z.string().max(1500).optional(),
  wording: z.string().min(1).max(320).optional(),
  steps: z.array(z.string().max(300)).max(200).optional(),
  source: z.enum(["browser", "audit", "observation", "completion"]).optional(),
  blockedBy: blocker.optional(),
  blockedDetails: z.array(z.string().max(800)).max(12).optional(),
  network: networkSchema.optional(),
  regions: regionsSchema.optional(),
  evidence: z
    .string()
    .regex(/^shot-\d+\.png$/)
    .optional(),
})
const controller = new AbortController()
const signal = controller.signal
let browser: Browser | undefined
let shot = 0
function send(message: Message) {
  if (process.connected) process.send?.(message)
}
function event(text: string, kind: Progress["kind"] = "step") {
  send({ type: "event", event: { at: Date.now(), text: text.slice(0, 320), kind } })
}
function safeError(e: unknown) {
  if (e instanceof InputError) return e.message
  if (e instanceof z.ZodError) return "The recipe produced invalid or duplicate evidence."
  if (e instanceof Error && (e.name === "TimeoutError" || e.message.includes("Timeout")))
    return "The expected control or state did not appear before the timeout."
  if (e instanceof Error && e.message.includes("strict mode violation"))
    return "The locator matched more than one visible element."
  return "Could not finish the check. Verify reachability, account state, locators and local configuration."
}
async function stop() {
  controller.abort()
  await browser?.close().catch(() => {})
}
process.once("SIGTERM", () => {
  void stop()
})
process.once("disconnect", () => {
  void stop()
})

async function execute(id: string, p: Plan, inputs?: Record<string, string>) {
  const resolved = resolvePlan(p)
  if (p.revision !== revision(resolved, p.checks, p))
    throw new InputError("The environment changed. Review a new plan before running.")
  const { profile } = resolved
  if (p.request.readPaths?.length && !resolved.fixtureApp && /^https?:/i.test(p.target))
    profile.readPaths = p.request.readPaths
  const rows: Row[] = []
  const values = { ...selectedValues(profile, p.fixture), ...inputs }
  const refs = dataReferences(profile, p)
  const accessed = new Set<string>()
  // Resolve optional values only when the agent or recording actually
  // references them. Unused data must not mask unrelated page evidence.
  let scrub = scrubber(values)
  let brief = requirementScrubber(values, p.goal)
  const clean = (s: string) => scrub(resolved.prepared?.redact(s) ?? s)
  function resolveField(key: string) {
    const ref = refs.get(key)
    if (!ref) return values[key]
    if (!Object.hasOwn(values, key)) {
      values[key] = fieldsFor(profile, ref.name)[ref.field]!
      scrub = scrubber(values)
      brief = requirementScrubber(values, p.goal)
    }
    if (!accessed.has(key)) {
      accessed.add(key)
      const referenced = [...accessed].sort().map((k) => [k, refs.get(k)?.name, values[k]])
      const revision = createHash("sha256").update(JSON.stringify(referenced)).digest("hex").slice(0, 20)
      send({ type: "data", name: ref.name, revision })
    }
    return values[key]
  }

  const recordRow = (row: Row) => {
    if (resolved.prepared) {
      row = {
        ...row,
        actual: clean(row.actual),
        expected: clean(row.expected),
        title: clean(row.title),
        steps: row.steps?.map(clean),
        advice: row.advice && clean(row.advice),
        wording: row.wording && clean(row.wording),
        blockedDetails: row.blockedDetails?.map(clean),
      }
    }
    rows.push(row)
    send({ type: "row", row })
  }
  const scratch = new Scratch(clean, (s) => brief(s))
  const notes: Partial<Record<Role, string>> = {}
  let warm: Recording | undefined
  let priorSteps: Record<number, Recording> | undefined
  const setup: import("./skill-spec.ts").SkillResult[] = []
  const ctx = {
    setup,
    plan: p,
    signal,
    scratch,
    clean,
    explainWording: (note: WordingNote) => {
      if (attachWordingNote(rows, note)) send({ type: "wording", note })
    },
    event: (message: string, warning = false) => event(message, warning ? "warning" : "agent"),
    note: (role: Role, text: string) => {
      notes[role] = [notes[role], text].filter(Boolean).join("\n\n")
      send({ type: "note", role, text: notes[role]! })
    },
  }
  if (Object.keys(p.models).length) {
    scratch.attach(id, {
      span: (span) => send({ type: "span", span }),
      activity: (activity) => send({ type: "activity", activity }),
      files: (files) => send({ type: "scratch", files }),
    })
    try {
      const past = priorHints(getRun(id))
      if (past) scratch.put("history.json", past)
    } catch {
      /* Previous evidence is optional. */
    }
    if (p.retestFrom) {
      try {
        priorSteps = reusableSteps(getRun(p.retestFrom), p, profile.agentWritePaths)
      } catch {
        /* The original run may have been deleted after preview. */
      }
      if (priorSteps) event("Rechecking recorded actions in fresh browser sessions before review.", "agent")
      else event("Previous steps unavailable. Starting with the executor.", "warning")
    }
    if (!scratch.files["request.json"])
      scratch.put("request.json", { goal: scratch.cleanBrief(p.goal), widths: p.widths })
    if (!scratch.files["plan.json"])
      scratch.put("plan.json", p.agent ?? p.checks.map((c) => ({ id: c.id, title: clean(c.title) })))
  }
  async function checkOne(check: Check, width: number) {
    signal.throwIfAborted()
    const seen = new Set<string>()
    let quality: QualityMonitor | undefined
    const record = (finding: Finding, incidental?: "quality" | "reviewer" | "observed") => {
      const parsed = findingSchema.parse(finding)
      if (parsed.blockedBy && parsed.status !== "inconclusive")
        throw new InputError("Only an unverified check can have a blocker.")
      if (!incidental || incidental === "observed") {
        if (seen.has(parsed.id)) throw new InputError("The recipe reused a checkpoint ID.")
        seen.add(parsed.id)
      }
      const row: Row = {
        ...parsed,
        check: !incidental || incidental === "observed" ? check.id : incidental,
        width,
        time: Date.now(),
      }
      if (incidental) row.quality = true
      recordRow(row)
    }
    event(`${check.title} · ${width} px`)
    let lastStep = ""
    let stopped: Pick<Finding, "steps" | "regions" | "evidence"> | undefined
    const traffic = newTraffic()
    const at = Date.now()
    let completed = false
    try {
      if (check.id === "explore") {
        record(await explore(resolved, id, width, signal))
      } else {
        if (!browser) throw new InputError("The browser could not start. Browser checks remain unverified.")
        const apiMatches =
          check.id === "recording" && check.sources
            ? new ApiMatches(profile, p.request.recording!, signal)
            : undefined
        // Read before the page loads, so a later change is not blamed on it.
        if (apiMatches) event("Reading the API before opening the page.", "system")
        await apiMatches?.prepare()
        let { page, context, tabs } = await openPage(
          browser!,
          p,
          resolved,
          check,
          width,
          (origin) => waitForOrigin(id, origin, signal, (t) => event(t, "warning")),
          (t) => event(clean(t), "warning"),
          traffic,
        )
        try {
          const kit: Kit = {
            page,
            width,
            fixture: { ...values },
            screenshots: p.screenshots,
            step: (text) => {
              lastStep = clean(text)
              event(lastStep)
            },
            record: (finding) => record(finding),
            issue: (finding, from) => record(finding, from ?? "observed"),
            settle: async () => {
              await settle(page)
              await checkHost(page, resolved.prepared)
            },
            capture: async (options = {}) => {
              if (!p.screenshots || shot >= 48) return undefined
              const file = `shot-${++shot}.png`
              const masks = [...screenshotMasks(profile, p), ...(options.mask ?? [])]
              try {
                const png = await page.screenshot({
                  animations: "disabled",
                  caret: "hide",
                  timeout: 5000,
                  clip: options.clip,
                  mask: masks.map((s) => page.locator(s)),
                  maskColor: "#64748b",
                })
                writeFileSync(join(runPath(id), file), png, { mode: 0o600, flag: "wx" })
                return file
              } catch {
                event("A screenshot could not be captured.", "warning")
                return undefined
              }
            },
            audit: async (which, checkpoint, title) => {
              const { boxes, ...result } = await probe(page, which, traffic)
              record({ id: checkpoint, title, ...result, ...(await captureFor(kit, boxes)) })
            },
          }
          const recipe = profile.recipes[check.id]
          if (check.id === "smoke") await smoke(kit, traffic, p.request.path)
          else if (check.id === "agent" || check.id === "recording") {
            quality = new QualityMonitor(
              kit,
              traffic,
              () =>
                !signal.aborted &&
                !page.isClosed() &&
                (resolved.fixtureApp
                  ? page.url().split("#")[0] === entry(resolved)
                  : new URL(page.url()).origin === new URL(profile.url).origin),
              (finding) => record(finding, "quality"),
            )
            await quality.sample([])
            const session = new BrowserSession({
              kit,
              quality,
              apiMatches,
              guestTab: tabs
                ? async (tab) => {
                    if (!tabs) throw new InputError("The original guest session has ended.")
                    page = kit.page = await tabs.select(tab)
                  }
                : undefined,
              reference: (key) => {
                const value = resolveField(key)
                if (value !== undefined) kit.fixture[key] = value
              },
              freshGuest: async () => {
                // Prepare the replacement before giving up the old page. Keep
                // the same target, traffic ledger, surface and evidence budget.
                const next = await openPage(
                  browser!,
                  p,
                  resolved,
                  { ...check, effect: "inspect" },
                  width,
                  undefined,
                  (t) => event(t, "warning"),
                  traffic,
                )
                const previous = context
                page = kit.page = next.page
                tabs = undefined
                context = next.context
                await previous.close().catch(() => {})
              },
              res: resolved,
              plan: p,
              traffic,
              scratch,
              signal,
              id,
              clean,
              onAction: (span) => send({ type: "span", span }),
            })
            if (check.id === "agent") {
              const recording = await executeAgent(ctx, session, priorSteps?.[width] ?? warm)
              if (recording && p.effect !== "commit" && !p.inputKeys?.length) {
                send({ type: "recording", width, recording })
                warm ??= recording
              }
            } else {
              const recording = p.request.recording!
              for (const [index, a] of recording.actions.entries()) {
                try {
                  await session.dispatch(a, recording.anchors?.[index])
                } catch (e) {
                  if (e instanceof HostBlocked) throw e
                  const checkpoint = "id" in a && recording.checkpoints.find((c) => c.id === a.id)
                  const { description, ...capture } = await session.stoppedReplay(a)
                  stopped = capture
                  const label = checkpoint ? clean(checkpoint.title).slice(0, 120) : description
                  lastStep =
                    "Recording stopped at step " +
                    (index + 1) +
                    " of " +
                    recording.actions.length +
                    " · " +
                    label
                  const reason = safeError(e).replace(" Inspect the live controls before checking it.", "")
                  throw new InputError(lastStep + ". " + reason)
                }
              }
            }
          } else if (recipe?.module) {
            const local = await import(pathToFileURL(join(moduleDir, recipe.module)).href)
            await local.default(kit)
          } else if (recipe?.steps) await runSteps(kit, recipe.steps)
          else await runBuiltin(kit, check.id, check.title, p)
        } finally {
          if (!signal.aborted) quality?.finish()
          if (traffic.denied || traffic.exceptions || traffic.failures)
            event(
              `Browser observations · ${traffic.denied} requests blocked, ${httpSummary(traffic)}, ${traffic.exceptions} uncaught exceptions.`,
              "system",
            )
          await context.close().catch(() => {})
        }
      }
      const missing = check.required.filter((k) => !seen.has(k))
      if (missing.length) throw new InputError(`Required checkpoints not recorded: ${missing.join(", ")}.`)
      completed = true
    } catch (e) {
      if (signal.aborted) return
      const actual = clean(safeError(e))
      event(actual, "warning")
      if (!seen.has("unreached"))
        record({
          id: "unreached",
          blockedBy: e instanceof HostBlocked || e instanceof AccountBlocked ? "setup" : undefined,
          ...stopped,
          title: (lastStep || check.title).slice(0, 240),
          status: "inconclusive",
          expected: "Complete all planned observations in the expected state.",
          actual,
          advice:
            check.effect === "commit"
              ? "Check the remote outcome before considering another submission. No retry was attempted."
              : undefined,
        })
    } finally {
      // Keep calls distinct for each check and width, including blocked loads.
      // A prepared host may never have been contacted by the page.
      for (const script of resolved.prepared?.scripts ?? []) {
        if (!script.signals || !script.observed) continue
        const skill = setup.find((s) => s.name === script.name)!
        const observed = Array.from(script.observed, (name) => ({
          name,
          label: clean(script.signals![name]!),
        }))
        script.observed = undefined
        const visit = { check: check.id, width, observed }
        ;(skill.hostVisits ??= []).push(visit)
        send({ type: "host", name: script.name, visit })
      }
      send({
        type: "span",
        span: {
          kind: "check",
          at,
          ms: Date.now() - at,
          width,
          name: check.id,
          ok: completed && !traffic.denied,
          httpErrors: traffic.httpErrors,
          timing: traffic.timing,
          quality: quality && { samples: quality.samples, missed: quality.missed, points: quality.points },
          problem: signal.aborted
            ? "cancelled"
            : traffic.denied
              ? "scope"
              : completed
                ? undefined
                : "browser",
        },
      })
      if (
        !signal.aborted &&
        traffic.denied &&
        !seen.has("restricted") &&
        (check.effect === "inspect" ||
          check.id === "agent" ||
          check.id === "recording" ||
          !!traffic.deniedData)
      ) {
        record({
          id: "restricted",
          title: "Network scope",
          status: "inconclusive",
          expected: "The inspected state loads within the allowed origins and methods.",
          actual: (traffic.denied + " blocked request(s) · " + traffic.blockedDetails.join(" · ")).slice(
            0,
            3950,
          ),
          blockedBy: "workbench",
          blockedDetails: traffic.blockedDetails,
          advice:
            "Confirm the affected paths. Add only known read-only POST endpoints to readPaths or trusted assets to resources.",
        })
      }
    }
  }
  try {
    const jobs = scheduled(p)
    if (jobs.some(({ check, width }) => width !== undefined && check.id !== "explore")) {
      try {
        browser = await launch()
        send({ type: "browser", version: browser.version() })
        event("Chrome ready. Each check starts in a fresh context.", "system")
      } catch {
        signal.throwIfAborted()
        event("Chrome could not start. Continuing with independent checks.", "warning")
      }
    }
    const prepareBrowser = async () => {
      if (!p.skills?.length) return true
      const packages = selectSkills(profile, p.skills, {
        selected: p.fixture,
        allowed: p.availableData,
        simulate: p.request.allowSimulation === true,
        disabled: p.request.environmentData === false,
        keys: [...refs.keys(), ...Object.keys(values)],
      })
      const skillBlock = (actual: string, blockedBy: import("./skill-spec.ts").Blocker) => {
        recordRow({
          check: "setup",
          id: "skill",
          title: "Prepare the test",
          status: "inconclusive",
          expected: "Set up the requested state before measuring the application.",
          actual,
          blockedBy,
          time: Date.now(),
        })
      }
      if (!browser) {
        skillBlock("Chrome did not start. No browser checks were run.", "workbench")
        return false
      }
      event("Preparing this run with " + p.skills.map((u) => u.name).join(", ") + ".", "system")
      const prepared = await prepareSkills(
        p.skills,
        packages,
        profile,
        browser,
        signal,
        resolveField,
        (result) => {
          setup.push(result)
          send({ type: "skill", result })
          send({
            type: "span",
            span: {
              kind: "check",
              at: Date.now() - result.ms,
              ms: result.ms,
              name: "skill." + result.name,
              ok: result.status === "ready",
              problem: result.status === "blocked" ? "source" : undefined,
            },
          })
          event(result.name + " · " + result.summary, result.status === "blocked" ? "warning" : "system")
          if (result.status === "blocked") skillBlock(result.summary, result.blockedBy ?? "setup")
        },
      )
      if (!prepared) return false
      resolved.prepared = prepared
      Object.assign(values, prepared.values)
      scrub = scrubber(values)
      brief = requirementScrubber(values, p.goal)
      return true
    }
    const ready = await prepareBrowser()
    for (const { check, width } of jobs) {
      signal.throwIfAborted()
      if (width !== undefined) {
        if (ready) await checkOne(check, width)
      } else
        await executeSources(check, {
          profile,
          plan: p,
          rows,
          signal,
          clean,
          resolveField,
          record: recordRow,
          span: (span) => send({ type: "span", span }),
          event: (text) => event(text, "system"),
        })
    }
  } finally {
    await browser?.close().catch(() => {})
  }
  if (Object.keys(p.models).length && !signal.aborted) await reportRoles(ctx, rows, notes)
}

process.once(
  "message",
  async ({ id, plan, inputs }: { id: string; plan: Plan; inputs?: Record<string, string> }) => {
    try {
      await execute(id, plan, inputs)
      if (!signal.aborted) send({ type: "finished" })
    } catch (e) {
      event(
        e instanceof InputError
          ? e.message
          : "Worker stopped before all checks finished. Check Chrome and the local environment.",
        "warning",
      )
      process.exitCode = 1
    } finally {
      if (process.connected) process.disconnect()
    }
  },
)
