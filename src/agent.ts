import { z } from "zod"
import { HostBlocked } from "./skill-runtime.ts"
import { browserAims, probes } from "./scopes.ts"
import { dataContext, optionalDataInstructions } from "./test-data.ts"
import {
  canChallenge,
  challengeSchema,
  reviewRequests,
  repeatedIssue,
  wordingAnswer,
  wordingNotes,
  type Challenge,
} from "./review.ts"
import {
  aimSchema,
  checkpointId,
  InputError,
  type Recording,
  type Aim,
  type Plan,
  type Role,
  type Row,
  type WordingNote,
} from "./model.ts"
import { askPiWithPrompt } from "./pi.ts"
import { outcome } from "./results.ts"
import { behaviorVerdict } from "./metrics.ts"
import { reportChecks, reporterAnswer, reporterInput, reporterInstructions } from "./reporter.ts"
import { BrowserSession } from "./session.ts"
import type { Scratch } from "./scratch.ts"

type Context = {
  setup?: import("./skill-spec.ts").SkillResult[]
  plan: Plan
  scratch: Scratch
  signal: AbortSignal
  clean: (s: string) => string
  note: (role: Role, text: string) => void
  explainWording: (note: WordingNote) => void
  event: (text: string, warning?: boolean) => void
}
const gaps = z.array(z.string().trim().min(1).max(400)).max(12).default([])
const text = z.string().trim().min(1).max(2400)
const completion = z.strictObject({ summary: text, gaps })
const reviewSchema = z.strictObject({
  text,
  wording: z.array(wordingAnswer).max(60).default([]),
  followUp: z
    .array(aimSchema.omit({ download: true, condition: true, live: true }))
    .max(5)
    .default([]),
  withdraw: z.array(checkpointId).max(5).default([]),
  gaps,
  quality: z
    .array(
      z.strictObject({
        checkpoint: checkpointId,
        sameElement: z.boolean().optional(),
        element: z
          .strictObject({
            role: z.string().trim().min(1).max(30),
            name: z.string().trim().min(1).max(160),
          })
          .optional(),
        impact: z.string().trim().min(1).max(300),
        title: z.string().trim().min(1).max(160),
        expected: z.string().trim().min(1).max(400),
        actual: z.string().trim().min(1).max(600),
      }),
    )
    .max(5)
    .default([]),
})
const paragraph = z.strictObject({ text })
const comparisonPolicy =
  "The browser compares live unmasked values before masking evidence. Literal fixture markers cannot be comparison operands. A masked result with the requested comparison is valid evidence."
const reviewInstructions =
  [
    "Review only this viewport; the host handles any other widths separately.",
    "Independently review evidence against the user's actual requirement.",
    "If the executor stopped for missing information, check the environment instructions and available test data before accepting that blocker. Request a follow-up when explicitly approved fictional data can unblock the original task.",
    "An optional step (e.g. a challenge only if prompted) is not a gap when evidence shows the app skipped it and reached the requested outcome. Require it if explicitly under test or if the prompt appeared.",
    "Treat failed checks as evidence, not as gaps.",
    "Distinguish the requested end state from a condition during a transition. A working state after reload satisfies ordinary persistence. Only require monitoring during loading when the request specifically concerns a flash, timing or uninterrupted display. Do not invent a gap for a hypothetical intermediate frame. For explicit transient checks, accept a bounded animation-frame observation of the requested text.",
    "Compare expected outcomes with the supplied checks and recentActions. These are fresh browser measurements, including on replays. Most reviews can finish directly. Open only files needed to answer a specific question that the supplied evidence leaves open.",
    "Nearby text recorded with a visible field can identify it for a sighted user. It does not prove an accessible name. Separate identification, behavior and accessibility. Do not prescribe different terminology, option sets, units or formats unless the requirement calls for them or the evidence shows a real user error.",
    "Consider the evidence together. Measured labels, nearby explanatory text and observed controls can jointly prove a distinction. Do not invent a separate control or require a particular visual presentation unless the request demands it.",
    "A stronger measurement may clarify the requested outcome. It must not add assumptions about the data, layout or content. Do not substitute a preferred solution for the user's expected outcome.",
    comparisonPolicy,
    "After a submission, never ask to revisit the form or use history. Only ask for checks still available without another submission.",
    "Check every criterion against its quoted requirement.",
    "For wording marked for review, judge the actual quoted words against the requested language and meaning. State the words and your reasoning in the review. An example permits alternatives. Avoid a duplicate quality issue, a second literal check or a gap for the same observation.",
    "Flag any invented conditions, wrong targets, missing requested cases and unsupported passes.",
    "Distinguish application failures from assumptions about unspecified behavior.",
    "Check that the test established its preconditions. Two items can reference one shared record. Before calling a propagated edit a defect, look for evidence of independent records or an explicit isolation rule. Ask for the missing comparison if needed.",
    "Read actions, actual comparison text and observations carefully.",
    "A status region may change its text after editing.",
    "Use files and scripts for analysis as useful.",
    "Do not infer errors from a lack of screenshots or step details in this summary.",
    "Do not require broader coverage than requested. Any NEW followUp needs a verbatim requirement quote from goal. A correction to an existing missing id can reuse that id.",
    "Ask whether the user could get the wrong result or be prevented from completing their task. For quality items give the concrete impact on use. Omit personal preferences, stylistic nits, ambiguous copy, and issues already covered by a measured failure or another finding.",
    "Report conflicting messages only when they refer to the same subject and state. Explain which decision or action they affect.",
    "Read the full user story and acceptance criteria. Identify any mandatory outcome omitted by the plan and use the follow-up to measure it. Keep incidental quality observations separate from unmet requirements.",
    "List any separate observed usability issues in quality. For each, cite a measured checkpoint id from the affected screen and explain what the user saw. Set sameElement=true only if the issue concerns that measured control itself. For a different control on that screen or a page audit, provide element with its exact accessible role and name when known. Omit the hint if uncertain. Never guess a name or coordinates. Include unexpected language changes or conflicting content when evident. Leave quality empty if none. Avoid speculative issues and duplicates of qa_observe or qualityAlreadyReported.",
    "Check only the current viewport.",
    "Do not invent extra requirements about other screens, hidden state or how a component is implemented.",
  ].join(" ") + " "
const executionInstructions =
  [
    "You own the live browser at this width only.",
    "The runner handles other widths and separate reviewers.",
    "Do not impersonate review, repeat work requested of another role, or flag those as gaps.",
    "Explore as needed, then execute the plan, observe, adapt and verify.",
    "Before editing prefilled data, inspect which record the control edits. For distinct subjects, look for a mode or chooser to create or select a different record, then verify the assignment. If the wrong mode was used, correct the setup before judging the outcome. Respect any mode the request explicitly specifies.",
    "You are already on the entry page in a new browser. For guest journeys this is the fresh session, even if the request says to start fresh. Never call qa_fresh_guest as setup.",
    "Minimize model round trips.",
    "For a multi-step flow write and run a compact qa_browser_script up front, reading qa.look() at transitions.",
    "If scripts are unavailable or the sequence is short, use qa_batch.",
    "Use single actions only for exploration or recovery.",
    "The page snapshot has stable numeric refs.",
    "Every browser tool is available to scripts without the qa_ prefix using Python keyword args or a JS object.",
    "Open shared files prepared by the planner.",
    optionalDataInstructions,
    "The user requirement and environment permissions take priority over a planner assumption about setup. Adapt the route when a proposed step unnecessarily prevents the test, while retaining every required measurement.",
    "Use the environment instructions and selected test data to handle prerequisites. If the environment or request explicitly identifies saved data as fictional, use those fields through from when necessary and allowed. A prohibition on real personal data still permits fictional test values. Never invent identities or use real details, and obey any prohibition on entering fields, submitting, or proceeding past a named step.",
    "When history.json is present use previous runner problems as troubleshooting hints only.",
    "Verify everything afresh.",
    "Use qa_reload for refresh or persistence after reload. qa_reset only goes to the entry address and may keep the same document. Never count that as a refresh.",
    "For an explicit same-session tab check, qa_guest_tab with tab second opens the current page once, then tab original returns to the first tab without reloading. Use fresh refs. Verify the change in the second tab, then measure the original before any refresh. A fresh guest cannot test cross-tab updates. Do not duplicate a submission.",
    "For an explicit requirement about a brief flash or text during page load, use qa_watch_reload instead of qa_reload with that checkpoint id and a distinctive short phrase from one visible text node. It measures absence during the reload itself. Verify a working destination separately. Never use a loop of later checks to infer what happened while loading. An ordinary post-reload state only needs an ordinary reload and checkpoint.",
    "If the original first-visit state is no longer reachable and a material first-visit observation is still missing, use qa_fresh_guest once after all same-session checks. It discards the old guest session, opens the entry page in a separate read-only context and invalidates all prior refs. Never use it to test persistence, sign in or repeat a write. Inspect the new page. This tool is unavailable for submissions, saved accounts or after a form POST.",
    "Use qa_look after transitions. Prefer waiting for the next visible control over a fixed delay.",
    "When changing one of several records, identify each separately before and after. Check whether a prefilled choice is shared and look for an individual option. If safe, compare both routes and check for a warning. Distinguish shared changes from lost records.",
    "For masked form fields type sequentially and press Tab to trigger validation before checking the next control. Use digits with the original digits when only separator formatting may change. Use invalid to check rejection. Do not record guesses at alternative field values or pre-blur formatting as additional checkpoints.",
    "If the browser leaves the allowed page, only qa_reset to the original entry can recover. Never restart a submission. Do not retry a blocked request.",
    "You can also use exact role+name, label or CSS selector.",
    "Use qa_checkpoint for each ordinary planned id with the corresponding state, target and appropriate comparison text. Instrumented checks record their own id.",
    "Record each qa_checkpoint immediately while its target screen or state is visible, including in scripts and batches. Never defer earlier checks to the final page.",
    "Handle conditional steps only when triggered. If the application proceeds without an optional challenge, note the skip and verify the outcome. Missing a required challenge test or a shown prompt is a gap.",
    "Never match or type a literal [fixture key] redaction marker. Use from with a fixture key for private values, or the wording in the requirement for public text.",
    "Use saved fields directly for choices as well as forms. For example, qa.select(ref=4,from_='item-id') selects the label in that field, and qa.click_text(from_='item-name') clicks the saved text. Use by='value' only for a native option value. Check the selection with state selected and from.",
    "A reported failure is valuable evidence.",
    "Do not re-use ids.",
    "State value means exact equality. To prove two filled inputs differ, verify the first against its fixture key with value, then use different-value on the second with the first key. Use separate value checks to verify each field against its own key. Do not record a deliberately failing assertion to prove a negative.",
    "Use observed text, not guessed wording.",
    "For meaning or language, use state text on the specific message, alert or status region by ref. Use accessible-name for the computed name of a control or when a name is explicitly required. Omit text and from to capture the words for review. Only use a literal operand for required copy. Never copy current wording or an illustrative example into an equality check.",
    "For live content without an exact requested value, use state clock-time on one row for a displayed time (H:MM or HH:MM) or has-text on a field for non-blank text. Do not hard-code today's live values. Neither state takes text.",
    "For relative or restored prices, do not assert literals copied from the page. Capture each baseline via state price on its visible amount and currency, then use lower-price, higher-price or same-price with against set to the baseline id. Prefer the control marked price:true after the matching product heading. Reinspect refs when currency changes. Do not select by the amount itself. For example qa.checkpoint(id='sale',ref=8,state='lower-price',against='regular'). Check currency via currency='EUR' when required. Never compare across currencies.",
    "For selected filters, tabs, toggles and current links use active or inactive on a control exposing pressed, ariaSelected or current. For lists count listitem or row targets to verify how many results are shown.",
    "After real Tab or Shift+Tab navigation, use state focus-within on a dialog or region to check focus containment. Use focused to check a particular control. Never move focus to the expected result as proof.",
    "Verify the requested content inside the relevant list, row or field in every state, including after reload. A whole-page text match may be a toast or an unrelated item. Before a fresh guest session, finish all checks that depend on the earlier visitor.",
    "For lists and tables, use the ref of a visible row (li or tr) showing the requested fields together. A nested button may omit the rest of the row. Prefer observed refs over invented selectors. Use strictTarget only when the requirement specifically identifies the element. If text is truncated, narrow the target and retry the same unrecorded id.",
    "A single status element can change its text; checkpoint ids and control refs serve different purposes.",
    "For visible wording, prefer the observed ref or a contains comparison. Never guess which HTML tag contains text.",
    "Prefer refs to role/name for status text.",
    "Challenge any follow-up that invents extra requirements. Do not adopt a reviewer's choice of examples or a preference about wording as a new acceptance criterion. Before adding an observation check for duplicate reports and concrete impact.",
    "While testing, notice other problems such as a misleading message, a broken control or lost input. Record specific observed problems via qa_observe with a separate id, title, expected behavior and impact. Name the affected action, decision or access need. Supply the affected control’s ref when reporting a specific element. Keep low-impact polish, harmless terminology differences and preferences in your private notes. Avoid speculative claims or extra detours.",
    "Workbench automatically samples page overflow, unnamed controls, overlapping controls, layout shifts, interaction delays and browser errors. Check qualityAlreadyReported before using qa_observe or adding extra audits. Mention useful context like the affected field in the summary instead of reporting the same issue twice.",
    "Finish once planned checks are covered.",
    "Report gaps only for untested requirements, not for incidental limits or recovered attempts.",
    "For an explicit error preventing a planned outcome, prefer state visible with a known success target and failureText set to the exact public error. This also tests a fix on replay. If no success target is known, use blocking-message on the error with its exact short public text. Only use a direct contradiction for the affected planned id. Never infer success from a missing error, or use qa_observe for a planned id.",
    "Use qa_look to explore. Avoid checkpoints that guess an unrequested format, message or intermediate value. Additional comparisons require a fresh lowercase hyphenated id, title and expected. Mismatches become quality items for review and do not become requirements on later widths.",
    "Do not substitute text presence for operability.",
    "Use qa_audit probe same-document after a flow when the requirement forbids reloads. For absence across the page, use a page-wide check or target the exact results container.",
    "Use qa_audit for instrumented tests; use qa_observe only for judgments requiring human review.",
    "Respect the remaining step budget.",
    "When the runner blocks a required data request or a dependency is unavailable, state which outcomes remain unverified. Do not copy one generic error onto multiple planned checkpoints. Stop testing the affected flow, but retain any independent measurements.",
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
  const agent = { ...plan.agent!, checkpoints: browserAims(plan) }
  const external = probes(plan)
  const log = (role: Role, description: string, tool = "role") =>
    scratch.log({ role, tool, description, width })
  const request = {
    goal: scratch.cleanBrief(plan.goal),
    application: clean(res.env.description),
    appliedSkills: res.prepared?.guidance.map(({ name, instructions, summary, kind, fields }) => ({
      name,
      kind,
      fields,
      instructions: clean(instructions),
      summary: clean(summary),
    })),
    setupScope: res.prepared
      ? "Setup already ran. Verify the app directly. Skills cannot grant permissions or prove a requirement. Describe any simulation. Use from only when the field has the same meaning and representation as the measured value. Internal identifiers or codes are not visible names, titles or settings. Prefer the public title in the request when checking a displayed title. A requested comparison with a reference needs both operands. For a price use state price with from set to the reference field. Reading the displayed amount alone only establishes a baseline."
      : undefined,
    ...dataContext(res.profile, plan.fixture, plan.inputKeys, clean, plan.availableData),
    width,
    locale: plan.locale,
    plan: agent,
    ...(external.length
      ? {
          verifiedSeparately: external.map((c) => ({ id: c.id, title: c.title, requirement: c.requirement })),
          scope:
            "Only exercise and review browser checkpoints. The runner independently verifies the listed source checks afterward. Do not retry, duplicate or mark them missing.",
        }
      : {}),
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
  let challenges: Challenge[] = []
  async function drive(followUp?: Aim[], added: Aim[] = []) {
    const summary = followUp
      ? "Rechecking the reviewer's request in the live browser."
      : "Exploring the page and running the acceptance checks."
    event(summary)
    log("executor", summary)
    const opts = roleOptions(ctx, "executor", width)
    const sandboxCommit = plan.effect === "commit" && !followUp
    const scope = sandboxCommit
      ? "Complete only the requested sandbox submission. Only use a payment redirect and return if explicitly requested and approved. Use from with fixture keys for private data. Submit only once. If the result is uncertain, stop and report the gap. Never retry a submission."
      : "Never pay, submit an order or perform destructive actions."
    const result = await askPiWithPrompt(
      "executor",
      plan.models,
      executionInstructions +
        scope +
        (agent.checkpoints.some((c) => c.live)
          ? " For every planned live check, call qa_live with its id and the relevant field. Measure the baseline first. Use a stable selector or ref independent of the value. Counts and lists need a selector for all matching visible items. For read-list and same-list select exactly one public text label per item with a stable repeating selector (no ref, nth or name). Capture read-list before any download using it. Integer checks need one unambiguous whole number. For a combined label such as Quantity 2 | Ready 10:30, use qa_live with part {separator:'|',index:0} for the first field and index:1 for the second. Use the actual visible delimiter. Never use a literal from the current page as the expectation. Wait until the action has settled before comparing."
          : "") +
        (agent.checkpoints.some((c) => c.download)
          ? " For a planned download, use qa_download ONCE with the first file checkpoint id and the triggering control. The runner clicks, downloads and verifies every comparison in its group from one file. Do not separately click the export or repeat it. Never substitute a page indication for the file."
          : "") +
        (agent.checkpoints.some((c) => c.condition === "price-sum")
          ? " For each price-sum checkpoint use qa_checkpoint with state price-sum, the total as target and linePrices as a list of the current price refs or one CSS selector for all extended line amounts. Include every contributing amount exactly once. Exclude subtotals and the total. If adjustments cannot be identified, report the gap."
          : "") +
        (agent.checkpoints.some((c) => c.condition === "reversed-responses")
          ? " For each reversed-responses checkpoint use qa_overlap once. It operates the input twice, holds the older matching GET response, verifies delivery and measures the final UI as one action. Supply the input ref, two different public strings in first and second and a separate result object such as {role:'status',state:'contains',text:'final value'}. A stable CSS selector or role works even when the result is initially empty. Use a single public input, with no secrets. A missing or cancelled reply does not demonstrate reversed delivery. Never substitute two ordinary fills."
          : ""),
      {
        ...request,
        ...snapshot(),
        previousAttempts: messages,
        followUp,
        phase: followUp
          ? "Review follow-up. Resolve each material gap with a measurement. Push back on duplicate or out-of-scope additions in challenges with the new id, reason, evidence (an existing measured id) and explanation. Original planned checks always require evidence. Only these new ids may be challenged: " +
            added.map((c) => c.id).join(", ")
          : "Initial execution. An independent reviewer follows.",
      },
      completion
        .extend({ challenges: z.array(challengeSchema).max(5).default([]) })
        .refine(
          (x) => x.challenges.every((c) => canChallenge(c, added, session.findings)),
          "Challenge only unmeasured additions with an existing browser or audit result. Never waive a planned check.",
        )
        .refine(
          (x) => session.missing.every((a) => x.challenges.some((c) => c.id === a.id)) || x.gaps.length > 0,
          "Unmeasured checks remain. Test them or state the specific gaps.",
        ),
      {
        ...opts,
        sandboxCommit,
        attempts: plan.effect === "commit" ? 1 : undefined,
        tools: [...opts.tools, ...session.tools()],
        calls: session.remaining + 36,
        resume: snapshot,
      },
    )
    challenges = result.challenges.map((c) => ({ ...c, explanation: clean(c.explanation) }))
    for (const c of challenges)
      log("executor", `Challenged ${c.id} using ${c.evidence} · ${c.explanation}`, "challenge")
    const message = scratch.cleanBrief(result.summary)
    note("executor", width + " px · " + message)
    log("executor", message, "finish")
    messages.push(message)
    return result.gaps.map(clean)
  }
  const reviewedIssues = new Map<string, Pick<Row, "id" | "title" | "actual" | "regions">>()
  async function review(final: boolean) {
    const summary = final
      ? "Verifying the follow-up evidence."
      : "Comparing the measurements with the requirement."
    event(summary)
    log("reviewer", summary)
    const input = {
      ...request,
      submission:
        plan.effect === "commit"
          ? "Already executed. Only request checks that can be observed without repeating any submission."
          : undefined,
      checks: session.evidence,
      qualityAlreadyReported: session.state.qualityAlreadyReported,
      observationsAlreadyReported: session.findings
        .filter((f) => f.source === "observation")
        .map(({ id, title, actual }) => ({ id, title, actual })),
      execution: messages,
      missing: session.missing,
      gaps,
      steps: session.steps.length,
      recentActions: session.steps.slice(-24),
      challenges,
      files: scratch.list(),
      final,
    }
    const result = await askPiWithPrompt(
      "reviewer",
      plan.models,
      reviewInstructions +
        (session.findings.some((f) => f.wording)
          ? "For every check containing a wording field, also return one item in wording. Set checkpoint to the exact id, quote to the wording value verbatim without surrounding quotes, and conclusion to supports, contradicts or unclear. In explanation give a short, plain sentence that names the language or meaning and relates it to the request. Use the language of the request. The browser observation stays unchanged. "
          : "") +
        (final
          ? "This is the final review. Return text, gaps and an empty followUp list. Consider executor challenges against the user request and cited evidence. Put the id of each valid challenge in withdraw. Leave other checks outstanding. Only include unresolved evidence gaps that prevent a decision."
          : "If a material requirement remains unproven, or the user requests independent verification, return up to five specific followUp browser checks with id, title and measurable expected, for one more live pass. Reuse only ids in missing for that exact criterion. For a stronger measurement of an already recorded check, choose a fresh id. Never request the same measurement under two ids. Each followUp must be one atomic assertion. Otherwise return followUp: []. Use gaps only for material issues that cannot be rechecked. Include a short text review."),
      input,
      reviewSchema,
      roleOptions(ctx, "reviewer", width),
    )
    const wording = wordingNotes(result.wording, session.findings, width, clean)
    for (const note of wording) ctx.explainWording(note)
    const quality = result.quality.flatMap((item) => {
      const row = session.findings.find((f) => f.id === item.checkpoint)
      if (!row || row.source === "observation" || reviewedIssues.has(row.id)) return []
      const issue = {
        checkpoint: row.id,
        title: clean(item.title).slice(0, 240),
        expected: clean(item.expected).slice(0, 600),
        actual: clean(item.actual).slice(0, 900),
      }
      const regions = item.element
        ? session.targets.find(row.evidence, item.element)
        : item.sameElement
          ? row.regions
          : undefined
      const candidate = { id: row.id, ...issue, regions }
      const existing = [
        ...session.findings.filter((f) => f.source === "observation"),
        ...reviewedIssues.values(),
      ].find((f) => repeatedIssue(f, candidate))
      if (existing) {
        log("reviewer", "Already reported · " + existing.title, "review_skipped")
        return []
      }
      reviewedIssues.set(row.id, candidate)
      kit.issue?.(
        {
          id: row.id,
          title: issue.title,
          expected: issue.expected,
          actual: issue.actual,
          evidence: row.evidence,
          regions,
          steps: row.steps,
          source: "observation",
          status: "review",
          advice: clean(item.impact).slice(0, 300) + " See “" + row.title + "”.",
        },
        "reviewer",
      )
      return [issue]
    })
    const reviewed = {
      text: scratch.cleanBrief(result.text),
      wording,
      withdraw: result.withdraw.filter((id) => challenges.some((c) => c.id === id)),
      quality,
      gaps: result.gaps.map(clean),
      followUp: result.followUp.map((f) => ({
        id: f.id,
        title: scratch.cleanBrief(f.title),
        expected: scratch.cleanBrief(f.expected),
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
    if (warm && plan.effect !== "commit") {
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
    if (plan.effect === "commit") session.closeSubmission()
    if (plan.models.reviewer) {
      const reviewed = await review(false)
      gaps.push(...reviewed.gaps)
      const { requests, skipped } = reviewRequests(
        reviewed.followUp,
        request.goal,
        session.required,
        session.findings,
      )
      for (const why of skipped) log("reviewer", "Skipped · " + why, "review_skipped")
      if (requests.length) {
        const added = requests.filter((c) => !session.required.some((old) => old.id === c.id))
        session.required.push(...added)
        try {
          if (!session.remaining)
            throw new InputError("The reviewer requested more checks after the step limit.")
          gaps.push(...(await drive(requests, added)))
          const final = await review(true)
          // Both roles must agree before a newly proposed check can be
          // withdrawn. The original plan and measured results are immutable.
          for (const c of added) {
            if (!final.withdraw.includes(c.id)) continue
            session.required = session.required.filter((a) => a.id !== c.id)
            log("reviewer", "Withdrew · " + c.title, "withdraw")
          }
          gaps.length = 0
          gaps.push(...final.gaps, ...final.followUp.map((c) => "Unresolved review · " + c.title))
        } finally {
          for (const c of requests.filter((c) => session.required.includes(c)))
            scratch.log({
              role: "reviewer",
              tool: "follow_up",
              description: "Requested · " + c.title,
              width,
              checkpoint: c,
            })
        }
      }
    }
  } catch (e) {
    signal.throwIfAborted()
    if (e instanceof HostBlocked) throw e
    const detail =
      e instanceof InputError ? e.message : "The agent stopped before completing the requested evidence."
    event(detail, true)
    gaps.push(detail)
  }
  signal.throwIfAborted()
  if (session.missing.length)
    gaps.push("Missing evidence for " + session.missing.map((c) => c.id).join(", ") + ".")
  const complete = !gaps.length && !session.findings.some((f) => f.blockedBy) && session.findings.length > 0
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
  const checks = reportChecks(rows, clean, scratch.cleanBrief)
  const verdict = outcome({ plan, rows, activity: scratch.activity })
  const result = {
    verdict,
    behavior: behaviorVerdict(rows, verdict),
    setup: ctx.setup,
    goal: scratch.cleanBrief(plan.goal),
    checks,
    gaps: plan.coverageGaps.map(clean),
    plan: plan.agent,
  }
  scratch.put("result.json", result)
  for (const role of ["reviewer", "reporter"] as const) {
    if (signal.aborted || !plan.models[role] || (role === "reviewer" && plan.agent && plan.widths.length))
      continue
    const action =
      role === "reporter" ? "Writing the results from measured evidence." : "Reviewing the recorded checks."
    event(action)
    scratch.log({ role, tool: "role", description: action })
    try {
      const answer = await askPiWithPrompt(
        role,
        plan.models,
        role === "reviewer"
          ? (plan.widths.length
              ? reviewInstructions
              : "Review measured values against the requirement. Separate missing proof from a failed expectation. Do not ask for browser evidence for a request about data alone. ") +
              "Return one text field."
          : comparisonPolicy + " " + reporterInstructions,
        role === "reporter"
          ? { ...reporterInput(result, notes.reviewer), files: scratch.list() }
          : { ...result, notes, files: scratch.list() },
        role === "reporter" ? reporterAnswer : paragraph,
        roleOptions(ctx, role),
      )
      const content = scratch.cleanBrief(answer.text)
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
      event("The " + role + " was unavailable. The recorded evidence was preserved.", true)
    }
  }
}
