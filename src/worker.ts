import { pathToFileURL } from "node:url"
import { join } from "node:path"
import { writeFileSync } from "node:fs"
import { z } from "zod"
import type { Browser } from "playwright-core"
import { launch, openPage, settle } from "./browser.ts"
import { probe, runBuiltin, runSteps, type Kit } from "./checks.ts"
import { waitForOrigin } from "./redirect.ts"
import { explore } from "./explore.ts"
import { moduleDir, runPath } from "./local.ts"
import {
  InputError,
  key,
  type Check,
  type Finding,
  type Message,
  type Plan,
  type Progress,
  type Row,
} from "./model.ts"
import { genericIds, resolve, revision } from "./plan.ts"
import { askPi, nextProbe, paragraph, redact } from "./pi.ts"

const findingSchema = z.strictObject({
  id: key,
  title: z.string().min(1).max(240),
  status: z.enum(["pass", "fail", "review", "inconclusive"]),
  expected: z.string().max(2500),
  actual: z.string().max(4000),
  advice: z.string().max(1500).optional(),
  steps: z.array(z.string().max(300)).max(25).optional(),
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

async function execute(id: string, p: Plan) {
  const resolved = resolve(p.target)
  if (p.revision !== revision(resolved, p.checks))
    throw new InputError("The environment changed. Review a new plan before running.")
  const { profile } = resolved
  const rows: Row[] = []
  async function checkOne(check: Check, width: number) {
    signal.throwIfAborted()
    const seen = new Set<string>()
    const record = (finding: Finding) => {
      const parsed = findingSchema.parse(finding)
      if (seen.has(parsed.id)) throw new InputError("The recipe reused a checkpoint ID.")
      seen.add(parsed.id)
      const row = { ...parsed, check: check.id, width, time: Date.now() }
      rows.push(row)
      send({ type: "row", row })
    }
    event(`${check.title} · ${width} px`)
    let lastStep = ""
    try {
      if (check.id === "explore") {
        record(await explore(resolved, id, width, signal))
      } else {
        const { page, context, traffic } = await openPage(
          browser!,
          p,
          resolved,
          check,
          width,
          (origin) => waitForOrigin(id, origin, signal, (t) => event(t, "warning")),
          (t) => event(t, "warning"),
        )
        try {
          const kit: Kit = {
            page,
            width,
            fixture: p.fixture ? { ...profile.fixtures[p.fixture] } : {},
            step: (text) => {
              lastStep = text
              event(text)
            },
            record,
            settle: () => settle(page),
            capture: async (options = {}) => {
              if (!p.screenshots || shot >= 48) return undefined
              const file = `shot-${++shot}.png`
              const masks = [
                "input[type=password]",
                "input[type=email]",
                ...profile.masks,
                ...(options.mask ?? []),
              ]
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
              const result = await probe(page, which, traffic)
              const evidence = await kit.capture()
              record({ id: checkpoint, title, ...result, evidence })
            },
          }
          const recipe = profile.recipes[check.id]
          if (recipe?.module) {
            const local = await import(pathToFileURL(join(moduleDir, recipe.module)).href)
            await local.default(kit)
          } else if (recipe?.steps) await runSteps(kit, recipe.steps)
          else await runBuiltin(kit, check.id, check.title, p)
          if (traffic.denied) {
            const actual = `${traffic.denied} requests were blocked by the environment policy.`
            event(actual, "warning")
            if (check.effect === "inspect")
              record({
                id: "restricted",
                title: "Network scope",
                status: "inconclusive",
                expected: "The inspected state loads within the allowed origins and methods.",
                actual,
                advice:
                  "Verify that the page loaded fully. Configure required resource origins in a named environment.",
              })
          }
        } finally {
          if (traffic.denied || traffic.exceptions || traffic.failures)
            event(
              `Browser observations · ${traffic.denied} requests blocked, ${traffic.failures} HTTP error responses, ${traffic.exceptions} uncaught exceptions.`,
              "system",
            )
          await context.close().catch(() => {})
        }
      }
      const missing = check.required.filter((k) => !seen.has(k))
      if (missing.length) throw new InputError(`Required checkpoints not recorded: ${missing.join(", ")}.`)
    } catch (e) {
      if (signal.aborted) return
      const actual = safeError(e)
      event(actual, "warning")
      if (!seen.has("unreached"))
        record({
          id: "unreached",
          title: lastStep || check.title,
          status: "inconclusive",
          expected: "Complete all planned observations in the expected state.",
          actual,
          advice:
            check.effect === "commit"
              ? "Check the remote outcome before considering another submission. No retry was attempted."
              : undefined,
        })
    }
  }
  const packet = () => ({
    checks: rows.map((r) => ({ id: r.id, title: redact(r.title), status: r.status, width: r.width })),
  })
  try {
    if (p.checks.some((c) => c.id !== "explore")) {
      browser = await launch()
      send({ type: "browser", version: browser.version() })
      event("Chrome ready. Each check starts in a fresh context.", "system")
    }
    for (const c of p.checks) for (const width of p.widths) await checkOne(c, width)
    if (p.models.executor && p.effect !== "commit" && browser && !signal.aborted) {
      const options = genericIds.filter((id) => !p.checks.some((c) => c.id === id))
      if (options.length) {
        try {
          event("Pi is choosing one optional read-only diagnostic.", "agent")
          const follow = await askPi("executor", p.models, { ...packet(), options }, nextProbe, signal)
          if (follow.check && !options.includes(follow.check))
            throw new InputError("The suggested check is outside the allowlist.")
          send({ type: "note", role: "executor", text: redact(follow.reason) })
          const next = resolved.env.checks.find((c) => c.id === follow.check)
          if (next) await checkOne(next, p.widths[0]!)
        } catch {
          event("Skipped the optional Pi diagnostic. The planned checks were preserved.", "warning")
        }
      }
    }
  } finally {
    await browser?.close().catch(() => {})
  }
  for (const role of ["reviewer", "reporter"] as const) {
    if (!p.models[role] || signal.aborted) continue
    event(`Pi ${role} is reading checkpoint outcomes.`, "agent")
    try {
      const data = await askPi(
        role,
        p.models,
        { ...packet(), gaps: p.coverageGaps.map(redact) },
        paragraph,
        signal,
      )
      send({ type: "note", role, text: redact(data.text) })
    } catch {
      event(`Pi ${role} unavailable. The measured result is unchanged.`, "warning")
    }
  }
}

process.once("message", async ({ id, plan }: { id: string; plan: Plan }) => {
  try {
    await execute(id, plan)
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
})
