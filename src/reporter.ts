import { lstatSync } from "node:fs"
import { join } from "node:path"
import { z } from "zod"
import { config, getRun, read, runPath, withRunEdit, write } from "./local.ts"
import { receipt } from "./meter.ts"
import { behaviorVerdict, usageTotals, type Span } from "./metrics.ts"
import { InputError, type Row, type Run } from "./model.ts"
import { askPiWithPrompt, requirementScrubber, scrubber } from "./pi.ts"
import { resolvePlan } from "./plan.ts"
import { selectedValues } from "./test-data.ts"

export const reporterInstructions = [
  "For a simulated host, distinguish what setup provided from calls actually observed in hostVisits. Missing signals alone prove nothing. Only report an outcome the page showed.",
  "If several checks share a blocker, describe it once. Distinguish a request blocked by Workbench from an unavailable service or missing input. Never present those as confirmed product failures. State independent failures separately. When setup was simulated, limit conclusions to that simulation.",
  "Tell the person who asked for the test what you learned. Write in the language of the goal field. Ignore the tested page's language and the language mentioned by the test. Default to English.",
  "Write a single short paragraph in active voice. Use two or three short sentences. Aim for 35 words.",
  "Start with a direct answer to the requirement. If blocked, start with the equivalent of “We couldn't check whether …” followed by the user's specific question.",
  "Briefly name the actor and action that caused the result. Use concrete values only if they explain the outcome.",
  "Only include a separate issue if the evidence supports an impact on the user. Omit wording preferences, duplicate reports of the same control and withdrawn review suggestions.",
  "Named sources are independent observations. Say when a browser and another source disagree. A successful message does not establish a saved change. A missing source is a gap, never evidence of a defect. Do not assign a screen width to a source check.",
  "Say each fact once. Skip the closing recap. Prefer everyday verbs over abstract terms like validation or preservation.",
  "Avoid generic statements about completing the test, technical jargon, semicolons and unnecessary disclaimers.",
  "The runner's verdict and recorded statuses take precedence over agent opinions. Do not change the verdict.",
  "For a failure say what was expected and what actually happened. Mention a viewport only when it matters.",
  "A mismatch with a test expectation alone does not establish a product defect. Name any selected mode that explains the result. If necessary setup was unverified, say which part of the test remains unanswered.",
  "For a relative measurement, explain the change from the starting value on that visit. Different starting values on different visits are expected. Never compare across visits unless explicitly requested.",
  "When wording matters, quote the measured public words and explain their meaning or language. Treat illustrative wording as one acceptable possibility. Never infer hidden words from character counts.",
  "A wordingReview interprets a specific quote. If the interpretation supports the request, say what the quote demonstrates. If it contradicts the request, identify the conflict. Distinguish an AI interpretation from an exact browser comparison. Do not invent a defect solely because a wording check needs review.",
  "Distinguish a failed test measurement from the user’s actual outcome. If a later measurement corroborates the feature and the reviewer identifies a testing mistake, lead with the observed outcome, then explain why the test failed. Do not call it a product defect.",
  "Include concrete changes in language or content noticed during the journey when supported by the recorded evidence. Leave out runner internals.",
  "Answer the behavior field first. If separate quality signals are present, briefly describe the most important one and where it appeared. A signal marked review warrants investigation, not a confirmed failure of the feature.",
  "For an incomplete test, explain the blocker and its impact in everyday language. Group dependent unknowns into one statement.",
  "When Workbench blocked an action, name Workbench and describe the action in everyday language. Never attribute a test restriction to the app.",
  "Do not infer missing functionality from an unreached screen or suggest widening permissions.",
  "Do not invent gaps for masked values or optional steps that were legitimately skipped.",
  "Use plain sentences ending with periods. Omit checkpoint IDs, selectors, URLs, internal logs, headings, lists and reproduction steps.",
  "Return one text field.",
].join(" ")
export const reporterAnswer = z.strictObject({ text: z.string().trim().min(1).max(600) })

export function reportChecks(rows: Row[], clean: (s: string) => string, brief: (s: string) => string) {
  return rows.map((r) => ({
    id: r.id,
    check: r.check,
    title: brief(r.title),
    status: r.status,
    blockedBy: r.blockedBy,
    width: r.width,
    expected: brief(r.expected),
    actual: r.source === "browser" ? brief(r.actual) : clean(r.actual),
    wordingReview: r.wordingReview && { ...r.wordingReview, explanation: clean(r.wordingReview.explanation) },
    steps: r.steps?.length ?? 0,
    evidence: r.evidence,
    source: r.source,
    origin: r.proof && { title: clean(r.proof.title), kind: r.proof.kind, items: r.proof.items },
    delivery: r.order,
    live: r.live,
    listProof: r.listProof,
    sumProof: r.sumProof,
    priceProof: r.priceProof,
    download: r.downloadProof,
    api: r.apiProof && { title: clean(r.apiProof.title), outcome: r.apiProof.outcome },
    quality: r.quality,
  }))
}

// Keep full logs and IDs in the evidence files. The reporter needs the
// measurements and explanation of a blocker, not repeated inventory lists.
export function reporterInput(
  data: {
    goal: string
    verdict: string
    behavior: string
    setup?: Run["skills"]
    checks: ReturnType<typeof reportChecks>
    gaps: string[]
  },
  review?: string,
) {
  const checks = data.checks
    .filter((c) => c.id !== "unreached" || !c.actual.startsWith("Required checkpoints not recorded:"))
    .map(
      ({
        title,
        status,
        width,
        expected,
        actual,
        source,
        steps,
        quality,
        wordingReview,
        origin,
        blockedBy,
      }) => ({
        origin,
        blockedBy,
        quality,
        wordingReview,
        title,
        status,
        width,
        expected,
        actual: source === "completion" ? actual.split("Missing evidence for ")[0] : actual,
        steps,
      }),
    )
  return {
    ...(data.setup?.length ? { setup: data.setup } : {}),
    goal: data.goal,
    verdict: data.verdict,
    behavior: data.behavior,
    checks,
    gaps: data.gaps,
    review,
  }
}

// Explicitly re-read a completed run. Do not open a browser, restore an account,
// execute scripts, or give this call access to any of the original scratch files.
export async function summarize(id: string) {
  const r = getRun(id)
  if (!r.ended) throw new InputError("Choose a completed run.")
  const cfg = config()
  const { profile } = resolvePlan(r.plan, cfg)
  if (!profile.allowModels && !/^https?:\/\//i.test(r.plan.target))
    throw new InputError("Models are disabled for this environment.")
  const reporter = cfg.models.reporter
  if (!reporter) throw new InputError("Choose a reporter in Models first.")
  const values = selectedValues(profile, r.plan.fixture)
  const clean = scrubber(values)
  const brief = requirementScrubber(values, r.plan.goal)
  const trace: Span[] = []
  const result = await askPiWithPrompt(
    "reporter",
    { reporter },
    reporterInstructions,
    reporterInput(
      {
        goal: brief(r.plan.goal),
        verdict: r.verdict,
        behavior: behaviorVerdict(r.rows, r.verdict),
        checks: reportChecks(r.rows, clean, brief),
        setup: r.skills,
        gaps: r.plan.coverageGaps.map(clean),
      },
      r.notes.reviewer && clean(r.notes.reviewer),
    ),
    reporterAnswer,
    {
      tools: [],
      span(s) {
        receipt(s)
        trace.push(s)
      },
    },
  )
  const update = {
    id,
    ended: r.ended,
    updated: new Date().toISOString(),
    text: brief(result.text),
    model: reporter.model,
    usage: usageTotals(trace),
  }
  // A deleted run must not reappear when a slow model finishes.
  withRunEdit(id, (current) => {
    if (current.ended !== r.ended) throw new InputError("The original run changed.")
    write(join(runPath(id), "reporter.json"), update)
  })
  return update
}

export function withSummary(run: Run): Run {
  if (!run.ended) return run
  const path = join(runPath(run.id), "reporter.json")
  try {
    if (!lstatSync(path, { throwIfNoEntry: false })?.isFile()) return run
    const update = read(path)
    if (update.id === run.id && update.ended === run.ended && typeof update.text === "string")
      return { ...run, updatedSummary: update.text }
  } catch {
    // A missing or unreadable optional summary must never hide the evidence.
  }
  return run
}
