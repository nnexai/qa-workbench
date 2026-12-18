import { z } from "zod"
import { aimSchema, InputError, type Recording, type Plan, type Role, type Row } from "./model.ts"
import { askPiWithPrompt } from "./pi.ts"
import { BrowserSession } from "./session.ts"
import type { Scratch } from "./scratch.ts"

type Context = {
  plan: Plan
  scratch: Scratch
  signal: AbortSignal
  clean: (s: string) => string
  note: (role: Role, text: string) => void
  event: (text: string, warning?: boolean) => void
}
const gaps = z.array(z.string().trim().min(1).max(400)).max(12).default([])
const text = z.string().trim().min(1).max(2400)
const completion = z.strictObject({ summary: text, gaps })
const reviewSchema = z.strictObject({ text, followUp: z.array(aimSchema).max(5).default([]), gaps })
const paragraph = z.strictObject({ text })
const reviewInstructions =
  [
    "Review only this viewport; the host handles any other widths separately.",
    "Independently review evidence against the user's actual requirement.",
    "Treat failed checks as evidence, not as gaps.",
    "Compare each expected outcome with the measured actual, the actions in actions.json and any script evidence.",
    "Check every criterion against its quoted requirement.",
    "Flag any invented conditions, wrong targets, missing requested cases and unsupported passes.",
    "Distinguish application failures from assumptions about unspecified behavior.",
    "Read actions, actual comparison text and observations carefully.",
    "A status region may change its text after editing.",
    "Use files and scripts for analysis as useful.",
    "Do not infer errors from a lack of screenshots or step details in this summary.",
    "Do not require broader coverage than requested.",
    "Check only the current viewport.",
    "Do not invent extra requirements about other screens, hidden state or how a component is implemented.",
  ].join(" ") + " "
const executionInstructions =
  [
    "You own the live browser at this width only.",
    "The runner handles other widths and separate reviewers.",
    "Do not impersonate review, repeat work requested of another role, or flag those as gaps.",
    "Explore as needed, then execute the plan, observe, adapt and verify.",
    "You are already on the entry page.",
    "Minimize model round trips.",
    "For a multi-step flow write and run a compact qa_browser_script up front, reading qa.look() at transitions.",
    "If scripts are unavailable or the sequence is short, use qa_batch.",
    "Use single actions only for exploration or recovery.",
    "The page snapshot has stable numeric refs.",
    "Every browser tool is available to scripts without the qa_ prefix using Python keyword args or a JS object.",
    "Open shared files prepared by the planner.",
    "When history.json is present use previous runner problems as troubleshooting hints only.",
    "Verify everything afresh.",
    "Use qa_look after transitions.",
    "You can also use exact role+name, label or CSS selector.",
    "Use qa_checkpoint for EACH planned id with the corresponding state, target and appropriate comparison text.",
    "A reported failure is valuable evidence.",
    "Do not re-use ids.",
    "Use observed text, not guessed wording.",
    "A single status element can change its text; checkpoint ids and control refs serve different purposes.",
    "Prefer refs to role/name for status text.",
    "Finish once planned checks are covered.",
    "Report gaps only for untested requirements, not for incidental limits or recovered attempts.",
    "Additional checks require a fresh lowercase hyphenated id, title and expected.",
    "Do not substitute text presence for operability.",
    "Use qa_audit for instrumented tests; use qa_observe only for judgments requiring human review.",
    "Respect the remaining step budget.",
    "Never pay, submit an order or perform destructive actions.",
    "Stop if blocked and state gaps.",
    "Finish only after collecting evidence with a concise summary and gaps array.",
    "Never invent outcomes.",
  ].join(" ") + " "

function roleOptions(ctx: Context, role: Role, width?: number) {
  const { scratch, signal, event, plan } = ctx
  return {
    signal,
    span: scratch.span,
    width,
    tools: scratch.tools(role, !!plan.scripts, signal, width),
    warn: (msg: string) => {
      event(msg, true)
      scratch.log({ role, tool: "retry", description: msg, width })
    },
  }
}
export async function executeAgent(
  ctx: Context,
  session: BrowserSession,
  warm?: Recording,
): Promise<Recording | undefined> {
  const { plan, scratch, clean, signal, event, note } = ctx
  const { kit, res } = session.options
  const width = kit.width
  const agent = plan.agent!
  const log = (role: Role, description: string, tool = "role") =>
    scratch.log({ role, tool, description, width })
  const request = {
    goal: clean(plan.goal),
    width,
    locale: plan.locale,
    plan: agent,
    fixtureKeys: Object.keys(kit.fixture),
    scripts: !!plan.scripts,
    offlineExploration: !!res.fixtureApp && res.fixtureApp !== "workshop",
  }
  await session.inspect()
  scratch.put("actions.json", [])
  scratch.put("checks.json", [])
  const messages: string[] = []
  const gaps: string[] = []
  const snapshot = () => ({
    ...session.state,
    checks: session.evidence,
    remainingChecks: messages.length ? session.missing : undefined,
    files: scratch.list(),
  })
  async function drive(followUp?: unknown) {
    const summary = followUp
      ? "Rechecking the reviewer's request in the live browser."
      : "Exploring the page and running the acceptance checks."
    event(summary)
    log("executor", summary)
    const opts = roleOptions(ctx, "executor", width)
    const result = await askPiWithPrompt(
      "executor",
      plan.models,
      executionInstructions,
      {
        ...request,
        ...snapshot(),
        previousAttempts: messages,
        followUp,
        phase: followUp
          ? "Review follow-up. Resolve the requested checks, including any matching missing planned ids. Record each once."
          : "Initial execution. An independent reviewer follows.",
      },
      completion.refine(
        (x) => !session.missing.length || x.gaps.length > 0,
        "Unmeasured checks remain. Test them or state the specific gaps.",
      ),
      {
        ...opts,
        tools: [...opts.tools, ...session.tools()],
        calls: session.remaining + 36,
        resume: snapshot,
      },
    )
    const message = clean(result.summary)
    note("executor", width + " px · " + message)
    log("executor", message, "finish")
    messages.push(message)
    return result.gaps.map(clean)
  }
  async function review(final: boolean) {
    const summary = final
      ? "Verifying the follow-up evidence."
      : "Comparing the measurements with the requirement."
    event(summary)
    log("reviewer", summary)
    const input = {
      ...request,
      checks: session.evidence,
      execution: messages,
      missing: session.missing,
      gaps,
      steps: session.steps.length,
      files: scratch.list(),
      final,
    }
    const result = await askPiWithPrompt(
      "reviewer",
      plan.models,
      reviewInstructions +
        (final
          ? "This is the final review. Return text, gaps and an empty followUp list. Only include unresolved evidence gaps that prevent a decision."
          : "If a material requirement remains unproven, or the user requests independent verification, return up to five specific followUp browser checks with id, title and measurable expected, for one more live pass. Reuse an existing missing checkpoint id if testing that exact criterion. Give new ids only to additional checks. Never request the same measurement under two ids. Each followUp must be one atomic assertion. Otherwise return followUp: []. Use gaps only for material issues that cannot be rechecked. Include a short text review."),
      input,
      reviewSchema,
      roleOptions(ctx, "reviewer", width),
    )
    const reviewed = {
      text: clean(result.text),
      gaps: result.gaps.map(clean),
      followUp: result.followUp.map((f) => ({
        id: f.id,
        title: clean(f.title),
        expected: clean(f.expected),
        requirement: f.requirement && request.goal.includes(f.requirement) ? f.requirement : undefined,
      })),
    }
    note("reviewer", width + " px · " + reviewed.text)
    log("reviewer", reviewed.text, "finish")
    scratch.put(final ? "final-review.json" : "review.json", reviewed)
    return reviewed
  }
  try {
    let reused = false
    if (warm) {
      log("executor", "Trying the recorded actions in a new browser.", "try_reuse")
      for (const check of warm.checkpoints)
        if (!session.required.some((c) => c.id === check.id)) {
          session.required.push(check)
          scratch.log({
            role: "executor",
            tool: "carried_check",
            description: "Recheck · " + check.title,
            width,
            checkpoint: check,
          })
        }
      const batch = await session.batch(warm.actions, warm.anchors)
      await session.inspect()
      reused = !batch.error && !session.missing.length
      if (reused) {
        messages.push("Reused the measured action sequence in a fresh browser at this width.")
        log("executor", messages[0]!, "reuse")
        note("executor", width + " px · " + messages[0])
      } else {
        const cause = batch.error ?? "Some required evidence is still missing."
        log("executor", "Continuing from the current browser state. " + cause, "resume")
        messages.push("An automated sequence stopped after " + batch.results.length + " actions. " + cause)
      }
    }
    if (!reused) gaps.push(...(await drive()))
    if (plan.models.reviewer) {
      const reviewed = await review(false)
      gaps.push(...reviewed.gaps)
      const more = reviewed.followUp
      if (more.length) {
        if (!session.remaining)
          throw new InputError("The reviewer requested more checks after the step limit.")
        const requested = new Set<string>()
        for (const c of more) {
          if (requested.has(c.id) || session.findings.some((f) => f.id === c.id))
            throw new InputError(
              "The reviewer requested a duplicate checkpoint. Earlier measurements were preserved.",
            )
          requested.add(c.id)
          const planned = session.required.find((old) => old.id === c.id)
          if (!planned) session.required.push(c)
          scratch.log({
            role: "reviewer",
            tool: "follow_up",
            description: "Requested · " + c.title,
            width,
            checkpoint: planned ?? c,
          })
        }
        gaps.push(...(await drive(more)))
        const final = await review(true)
        // Keep earlier uncertainty in the review record. After a successful
        // recheck, the final review owns remaining gaps. Missing measurements
        // are still enforced independently by the browser host.
        gaps.length = 0
        gaps.push(...final.gaps, ...final.followUp.map((c) => "Unresolved review · " + c.title))
      }
    }
  } catch (e) {
    signal.throwIfAborted()
    const detail =
      e instanceof InputError ? e.message : "The agent stopped before completing the requested evidence."
    event(detail, true)
    gaps.push(detail)
  }
  signal.throwIfAborted()
  if (session.missing.length)
    gaps.push("Missing evidence for " + session.missing.map((c) => c.id).join(", ") + ".")
  const complete = !gaps.length && session.findings.length > 0
  const summary = session.findings.length + " checks · " + session.steps.length + " recorded steps."
  kit.record({
    id: "agent-outcome",
    title: "Test completion",
    status: complete ? "pass" : "inconclusive",
    source: "completion",
    expected: "Run the planned and follow-up checks with evidence for every required outcome.",
    actual: (summary + (gaps.length ? " " + gaps.join(" ") : " All required measurements recorded.")).slice(
      0,
      3950,
    ),
    steps: session.steps,
    evidence: await kit.capture(),
  })
  if (complete) return session.recording
}

export async function reportRoles(ctx: Context, rows: Row[], notes: Partial<Record<Role, string>>) {
  const { plan, clean, signal, scratch, event, note } = ctx
  const checks = rows.map((r) => ({
    id: r.id,
    check: r.check,
    title: clean(r.title),
    status: r.status,
    width: r.width,
    expected: clean(r.expected),
    actual: clean(r.actual),
    steps: r.steps?.length ?? 0,
    evidence: r.evidence,
    source: r.source,
  }))
  const result = { goal: clean(plan.goal), checks, gaps: plan.coverageGaps.map(clean), plan: plan.agent }
  scratch.put("result.json", result)
  for (const role of ["reviewer", "reporter"] as const) {
    if (signal.aborted || !plan.models[role] || (role === "reviewer" && plan.agent)) continue
    const action =
      role === "reporter" ? "Writing the results from measured evidence." : "Reviewing the recorded checks."
    event(action)
    scratch.log({ role, tool: "role", description: action })
    try {
      const answer = await askPiWithPrompt(
        role,
        plan.models,
        (role === "reviewer"
          ? reviewInstructions
          : "Write a concise, decision-ready report against the requirement. Separate measured failures, evidence gaps, review items and passing behavior. Use plain text, no markup. Write the outcome and the most important observed difference first, followed by short reproduction steps, relevant widths and checkpoint ids. Aim for 100 words or fewer. Never upgrade a missing test to a pass. ") +
          "Return one text field.",
        { ...result, notes, files: scratch.list() },
        paragraph,
        roleOptions(ctx, role),
      )
      const content = clean(answer.text)
      note(role, content)
      scratch.log({
        role,
        tool: "finish",
        description: role === "reporter" ? "Wrote report.md." : "Completed evidence review.",
      })
      scratch.put(
        role === "reporter" ? "report.md" : "review.json",
        role === "reporter" ? content : { text: content },
      )
    } catch {
      signal.throwIfAborted()
      event("The " + role + " was unavailable. All browser evidence was preserved.", true)
    }
  }
}
