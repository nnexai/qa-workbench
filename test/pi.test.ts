import { temp } from "./support.ts"
import { test } from "node:test"
import assert from "node:assert/strict"
import { randomUUID } from "node:crypto"
import { createServer } from "node:http"
import { once } from "node:events"
import { join } from "node:path"
import { readFileSync } from "node:fs"
import { init, write, saveConfig, loadCase, runPath, getRun } from "../src/local.ts"
import { configSchema, roles } from "../src/model.ts"
import { hasPi } from "../src/pi.ts"
import { plan } from "../src/plan.ts"
import { start, replay, promote, history } from "../src/run.ts"
import { readScratch, preparedFiles } from "../src/scratch.ts"
import { measures, compare } from "../src/metrics.ts"
import { reusableSteps } from "../src/insights.ts"
import { localUsage } from "../src/meter.ts"
import { summarize, withSummary } from "../src/reporter.ts"
import { launch } from "../src/browser.ts"
import { serve } from "../src/server.ts"
import { handoff, markdown } from "../src/handoff.ts"
import { report } from "../src/report.ts"

test(
  "native role tools plan, drive, recover, review, recheck and report without choosing the verdict",
  { skip: !hasPi(), timeout: 90000 },
  async (t) => {
    init()
    const calls: string[] = []
    const index: Record<string, number> = {}
    const routes: Record<string, [string, unknown][]> = {
      planner: [
        ["qa_write", { name: "cases.json", content: '["empty","corrected"]' }],
        [
          "qa_finish",
          {
            strategy: "Exercise title validation.",
            steps: ["Clear Title, blur and check Save."],
            checkpoints: [
              {
                id: "blank",
                title: "Blank title",
                expected: "Save is disabled.",
                requirement: "title validation",
              },
            ],
            gaps: [],
          },
        ],
      ],
      executor: [
        ["qa_read", { name: "cases.json" }],
        [
          "qa_batch",
          {
            actions: [
              { op: "fill", label: "Title", text: "" },
              { op: "press", key: "Tab" },
              { op: "checkpoint", role: "button", name: "Save", id: "blank", state: "disabled" },
            ],
          },
        ],
        ["malformed", "interrupted reply"],
        ["qa_finish", { summary: "The measured Save state is unexpected.", gaps: [] }],
        [
          "qa_batch",
          {
            actions: [
              { op: "fill", label: "Title", from: "title" },
              { op: "checkpoint", id: "recovery", role: "button", name: "Save", state: "enabled" },
            ],
          },
        ],
        [
          "qa_finish",
          {
            summary: "Correction is accepted.",
            gaps: [],
            challenges: [
              {
                id: "again",
                reason: "duplicate",
                evidence: "blank",
                explanation: "The initial checkpoint already measured Save with an empty title.",
              },
            ],
          },
        ],
      ],
      reviewer: [
        [
          "qa_finish",
          {
            text: "Check correction too.",
            followUp: [
              {
                id: "recovery",
                title: "Correction",
                expected: "Save is enabled.",
                requirement: "correction",
              },
              {
                id: "again",
                title: "Blank entry",
                expected: "Save is disabled.",
                requirement: "title validation",
              },
              { id: "theme", title: "Dark mode", expected: "Dark theme.", requirement: "dark mode" },
              { id: "blank", title: "Repeat", expected: "Measure twice." },
            ],
            gaps: [],
          },
        ],
        [
          "qa_finish",
          {
            text: "Verified the correction.",
            withdraw: ["again", "blank", "recovery"],
            followUp: [],
            gaps: [],
          },
        ],
      ],
      reporter: [["qa_finish", { text: "The model suggests a pass." }]],
    }
    const server = createServer(async (req, res) => {
      const parts = []
      for await (const part of req) parts.push(part)
      const body = Buffer.concat(parts).toString("utf8")
      const data = JSON.parse(body)
      calls.push(body)
      const role = data.model
      const n = index[role] ?? 0
      index[role] = n + 1
      const [tool, params] = routes[role]?.[n] ?? ["malformed", "unexpected call"]
      res.writeHead(200, { "Content-Type": "text/event-stream" })
      const chunk = { id: "test", object: "chat.completion.chunk", created: 1, model: role }
      const push = (delta: object, finish_reason: string | null) =>
        res.write(
          "data: " + JSON.stringify({ ...chunk, choices: [{ index: 0, delta, finish_reason }] }) + "\n\n",
        )
      if (tool === "malformed") {
        push({ role: "assistant", content: params }, null)
        push({}, "stop")
      } else {
        push(
          {
            role: "assistant",
            tool_calls: [
              {
                index: 0,
                id: "call_" + role + "_" + n,
                type: "function",
                function: { name: tool, arguments: JSON.stringify(params) },
              },
            ],
          },
          null,
        )
        push({}, "tool_calls")
      }
      res.write(
        "data: " +
          JSON.stringify({
            ...chunk,
            choices: [],
            usage: { prompt_tokens: 120, completion_tokens: 22, total_tokens: 142 },
          }) +
          "\n\n",
      )
      res.end("data: [DONE]\n\n")
    })
    server.listen(0, "127.0.0.1")
    await once(server, "listening")
    t.after(() => {
      server.closeAllConnections()
      server.close()
    })
    const addr = server.address()
    assert(addr && typeof addr !== "string")
    write(join(temp, "pi", "models.json"), {
      providers: {
        localtest: {
          baseUrl: "http://127.0.0.1:" + addr.port + "/v1",
          api: "openai-completions",
          apiKey: "dummy",
          models: roles.map((id) => ({ id, cost: { input: 1, output: 2, cacheRead: 0.1, cacheWrite: 0.5 } })),
        },
      },
    })
    saveConfig(
      configSchema.parse({
        models: Object.fromEntries(
          roles.map((role) => [role, { model: "localtest/" + role, thinking: "off" }]),
        ),
      }),
    )
    const p = await plan({
      target: "sample",
      goal: "Verify title validation and correction",
      widths: [320],
      usePi: true,
      scripts: false,
    })
    assert.equal(p.source, "pi")
    assert.deepEqual(
      p.checks.map((c) => c.id),
      ["agent"],
    )
    const r = await start(p).done
    assert.equal(r.verdict, "fail", JSON.stringify([index, r.events, r.rows]))
    assert.deepEqual(
      r.rows.map((o) => [o.id, o.status]),
      [
        ["overlap", "review"],
        ["blank", "fail"],
        ["recovery", "pass"],
        ["agent-outcome", "pass"],
      ],
    )
    assert.equal(r.notes.reporter, "The model suggests a pass.")
    assert.deepEqual(r.coverage, { required: 3, reached: 3, missing: [] })
    assert.deepEqual(
      handoff(r).criteria?.map((criterion) => criterion.results[0]?.ref),
      ["agent/blank@320", "agent/recovery@320"],
    )
    assert.deepEqual(replay(r.id).models, p.models)
    assert.deepEqual(preparedFiles(replay(r.id)), { "cases.json": '["empty","corrected"]' })
    assert.equal(readScratch(r.id, "cases.json"), '["empty","corrected"]')
    const m = measures(r)
    assert.equal(m.followUps, 1)
    assert.equal(r.activity?.filter((a) => a.tool === "review_skipped").length, 2)
    assert.equal(r.activity?.filter((a) => a.tool === "challenge").length, 1)
    assert.equal(r.activity?.filter((a) => a.tool === "withdraw").length, 1)
    assert(!r.recordings?.[320]?.checkpoints.some((c) => c.id === "again"))
    assert.equal(m.retries, 1)
    assert(m.issues.includes("invalid_reply"))
    assert.equal(m.usage.calls, 11)
    assert.equal(m.usage.total, 142 * 11)
    assert.equal(m.usage.priced, 11)
    assert.deepEqual(m.usage, localUsage(0).usage)
    assert.deepEqual(JSON.parse(readFileSync(join(runPath(r.id), "metrics.json"), "utf8")).usage, m.usage)
    assert.equal(calls.length, 11)
    assert.equal(r.activity?.filter((a) => a.tool === "fill").length, 2)
    assert(
      calls.some((body) => body.includes("interrupted or malformed") && body.includes("Save is disabled.")),
    )
    for (const payload of calls) {
      assert(!payload.includes("Field notes"))
      assert(!payload.includes("storageState"))
      const call = JSON.parse(payload)
      const allowed = call.tools.map((t: { function: { name: string } }) => t.function.name)
      assert(allowed.every((s: string) => s.startsWith("qa_")))
      assert(!allowed.includes("qa_script"))
      assert(!allowed.includes("qa_browser_script"))
      assert.equal(allowed.includes("qa_click"), call.model === "executor")
      if (["planner", "executor", "reviewer"].includes(call.model)) {
        assert.match(payload, /Editor with planted defects/)
        assert.match(payload, /testData/)
        assert.match(payload, /draft/)
        assert(!payload.includes("Field notes"))
      }
      if (call.model === "planner") assert.match(payload, /conditional instructions/i)
      if (call.model === "executor") {
        assert.match(payload, /Record each qa_checkpoint immediately/)
        assert.match(payload, /Never pay/)
      }
      if (call.model === "reviewer") assert.match(payload, /optional step/i)
      if (call.model === "reporter") {
        assert.match(payload, /Omit checkpoint IDs/)
        assert.match(payload, /runner's verdict/)
        assert(payload.includes('\\"verdict\\":\\"fail\\"'))
      }
      if (["reviewer", "reporter"].includes(call.model)) {
        assert(payload.includes("Save is disabled."))
        assert(payload.includes("enabled"))
        assert(payload.includes('\\"steps\\":3'))
      }
    }
    assert.equal(handoff(r).criteria?.[0]?.requirement, "title validation")
    assert.equal(handoff(r).findings[0]?.observations[0]?.steps?.length, 3)
    await promote(r.id, "validation")
    const regression = await plan(loadCase("validation").request)
    assert.deepEqual(regression.models, {})
    assert.equal(regression.screenshots, p.screenshots)
    const savedAgent = await promote(r.id, "validation-agent", { agent: true })
    assert.deepEqual(savedAgent.request.agentPlan, r.plan.agent)
    assert.equal(savedAgent.request.recording, undefined)
    assert.deepEqual(savedAgent.request.widths, [320])
    assert.deepEqual(savedAgent.prepared, { "cases.json": '["empty","corrected"]' })
    const restored = await plan(savedAgent.request, undefined, undefined, { prepared: savedAgent.prepared })
    assert.deepEqual(preparedFiles(restored), savedAgent.prepared)
    assert.equal(restored.retestFrom, undefined)
    assert.equal(restored.revision, r.plan.revision)
    assert.deepEqual(restored.agent, p.agent)
    assert.equal(calls.length, 11)
    await assert.rejects(promote(r.id, "choose-mode", { width: 320, agent: true }), /original widths/)
    await assert.rejects(
      promote(r.id, "choose-mode", { accepted: ["blank"], agent: true }),
      /original widths/,
    )
    await assert.rejects(promote(r.id, "validation-agent", { agent: true }), /already in use/)
    const withoutImages = randomUUID()
    const file = join(runPath(withoutImages), "run.json")
    const privatePlan = { ...p, screenshots: false }
    write(file, {
      ...r,
      id: withoutImages,
      plan: { ...privatePlan, coverageGaps: ["Unverified requirement"] },
    })
    await assert.rejects(promote(withoutImages, "partial-test"), /coverage gaps/)
    await assert.rejects(promote(withoutImages, "partial-plan", { agent: true }), /coverage gaps/)
    write(file, { ...r, id: withoutImages, plan: { ...privatePlan, inputKeys: ["temporary"] } })
    await assert.rejects(promote(withoutImages, "temporary", { agent: true }), /temporary data/)
    write(file, { ...r, id: withoutImages, plan: { ...privatePlan, effect: "commit" } })
    await assert.rejects(promote(withoutImages, "submit-plan", { agent: true }), /submission/)
    write(file, { ...r, id: withoutImages, plan: { ...privatePlan, revision: "old" } })
    await assert.rejects(promote(withoutImages, "old-plan", { agent: true }), /environment or recipe changed/)
    write(file, { ...r, id: withoutImages, coverage: { ...r.coverage, missing: ["blank"] } })
    await assert.rejects(promote(withoutImages, "missing-plan", { agent: true }), /fully measured/)
    write(file, { ...r, id: withoutImages, recordings: undefined })
    assert.deepEqual(
      (await promote(withoutImages, "plan-only", { agent: true })).request.agentPlan,
      r.plan.agent,
    )
    const blocked = structuredClone(r)
    const failed = blocked.recordings![320]!.actions.find((a) => a.op === "checkpoint")!
    failed.state = "blocking-message"
    failed.text = "Try again later."
    write(file, { ...blocked, id: withoutImages })
    assert(!reusableSteps(blocked, blocked.plan))
    await assert.rejects(promote(withoutImages, "fixed-blocker"), /without a success check/)
    assert((await promote(withoutImages, "check-again", { agent: true })).request.agentPlan)
    write(file, { ...r, id: withoutImages, plan: privatePlan })
    await promote(withoutImages, "no-images")
    assert.equal((await plan(loadCase("no-images").request)).screenshots, false)
    const fast = await start(regression).done
    assert.equal(fast.verdict, "fail")
    assert.deepEqual(compare(r, fast).changes, [])
    assert.equal(measures(fast).actions, 5)
    assert.equal(calls.length, 11)

    // A human can inspect the completed trace and its files with no additional calls.
    const ui = await serve(0)
    t.after(() => ui.close())
    const browser = await launch()
    t.after(() => browser.close())
    const page = await browser.newPage({ viewport: { width: 1250, height: 940 } })
    page.setDefaultTimeout(7500)
    await page.goto(ui.url + "/#runs/" + r.id)
    const button = (name: string) => page.getByRole("button", { name, exact: true })
    await page.getByRole("button", { name: "Workspace" }).click()
    await page.getByRole("link", { name: "Model settings" }).click()
    await page.getByText(/Last 30 days/).click()
    await page.getByText("11 of 11 calls reported tokens.", { exact: false }).waitFor()
    await page.goto(ui.url + "/#runs/" + r.id)
    const strip = page.getByRole("group", { name: "Report sections" })
    for (const width of [320, 390, 801, 1250]) {
      await page.setViewportSize({ width, height: 820 })
      for (const tab of ["Checks", "Timeline", "Plan", "Agent work"]) {
        await button(tab).click()
        const fits = await strip.evaluate(
          (el) =>
            el.scrollWidth === el.clientWidth &&
            el.scrollHeight === el.clientHeight &&
            new Set(Array.from(el.children, (c) => c.getBoundingClientRect().top)).size === 1,
        )
        assert(fits, tab + " should fit on one row without scrollbars at " + width)
      }
    }
    await button("Checks").click()
    await page.getByTitle("View model usage").click()
    await page.locator(".usage-details[open]").waitFor()
    await page.getByText("Reviewer · note", { exact: true }).click()
    await page.locator(".agent-note p").filter({ hasText: "Verified the correction" }).waitFor()
    await button("cases.json").click()
    await page.locator(".file-preview").filter({ hasText: "corrected" }).waitFor()
    await page.keyboard.press("Escape")
    await button("Save as regression").click()
    await page.getByLabel("How to repeat").selectOption("agent")
    await page.getByText(/Saving uses no model calls/).waitFor()
    await page.getByLabel("How to repeat").selectOption("320")
    await page.getByLabel("Test name").fill("web-regression")
    await button("Save regression").click()
    await page.getByText("Saved as web-regression").waitFor()
    assert.equal(loadCase("web-regression").request.usePi, false)
    await page.reload()
    await button("Save as regression").click()
    await page.getByLabel("How to repeat").selectOption("agent")
    await page.getByLabel("Test name").fill("web-agent")
    await button("Save regression").click()
    await page.getByText("Saved as web-agent").waitFor()
    assert.deepEqual(loadCase("web-agent").prepared, savedAgent.prepared)
    assert.deepEqual(loadCase("web-agent").request.agentPlan, p.agent)
    assert.equal(calls.length, 11)
    await page.getByRole("navigation", { name: "Main" }).getByRole("link", { name: "Tests" }).click()
    await page.getByRole("button", { name: "Test a requirement", exact: true }).click()
    await button("Try a requirement").click()
    assert(await page.getByLabel("Run autonomously with AI").isChecked())
    await button("Plan and run").waitFor()
    await page.getByLabel("Load a requirement from text or Markdown").setInputFiles({
      name: "example.md",
      mimeType: "text/markdown",
      buffer: Buffer.from("A second participant is required."),
    })
    await page.waitForFunction(() =>
      document.querySelector("textarea")?.value.includes("A second participant"),
    )
    for (const w of [280, 320, 390, 768, 1280]) {
      await page.setViewportSize({ width: w, height: 820 })
      assert(
        await page.evaluate(
          () =>
            document.documentElement.scrollWidth <= window.innerWidth &&
            document.querySelector("dialog")!.scrollWidth <=
              document.querySelector("dialog")!.clientWidth + 1,
        ),
      )
    }
    assert.equal(calls.length, 11)
    const oneRunValue = "one-run-canary"
    routes.planner!.push([
      "qa_finish",
      {
        strategy: "Try two participants.",
        steps: ["Fill the first name and add a participant."],
        checkpoints: [
          {
            id: "incomplete",
            title: "Missing second name",
            expected: "Review is disabled.",
            requirement: "A second participant is required.",
          },
        ],
        gaps: [],
      },
    ])
    routes.executor!.push(
      [
        "qa_batch",
        {
          actions: [
            { op: "fill", label: "First participant", from: "guest" },
            { op: "click_text", text: "Add participant" },
            { op: "checkpoint", role: "button", name: "Review booking", id: "incomplete", state: "disabled" },
          ],
        },
      ],
      ["qa_finish", { summary: "The empty name blocked review.", gaps: [] }],
    )
    routes.reviewer!.push([
      "qa_finish",
      {
        text: "Verified.",
        followUp: [],
        gaps: [],
        quality: [
          {
            checkpoint: "incomplete",
            title: "No prompt for a missing name",
            sameElement: true,
            impact: "The visitor cannot tell which name to enter.",
            expected: "Explain why review is disabled.",
            actual: "The next step is disabled with no explanation.",
          },
          {
            checkpoint: "unknown",
            title: "Unsupported observation",
            impact: "No proof.",
            expected: "Missing",
            actual: "No evidence",
          },
        ],
      },
    ])
    routes.reporter!.push(["qa_finish", { text: "Review was disabled." }])
    await page.getByText("Test data and screen size").click()
    await page.getByText("Test data for this run").click()
    await page.getByLabel("Widths in px").fill("390")
    await page.getByLabel("Choose data for this run").setInputFiles({
      name: "example.json",
      mimeType: "application/json",
      buffer: Buffer.from(JSON.stringify({ guest: oneRunValue })),
    })
    await button("Plan and run").click()
    await page.waitForURL(/#planning\//)
    const planning = page.url()
    await page.reload()
    await page.waitForURL(/#runs\//, { timeout: 30000 })
    assert.notEqual(page.url(), planning)
    await button("New run").waitFor({ timeout: 30000 })
    const withData = getRun(history()[0]!.id)
    assert.equal(withData.verdict, "review", JSON.stringify(withData.events))
    const b = handoff(withData)
    assert.equal(b.quality?.behavior, "pass")
    assert.deepEqual(b.quality?.refs, ["reviewer/incomplete@390"])
    assert.equal(b.findings[0]?.observations[0]?.related, "agent/incomplete@390")
    assert.equal(b.criteria?.[0]?.results[0]?.status, "pass")
    assert(!withData.scratch?.some((f) => ["page.json", "entry.json"].includes(f.name)))
    const reviewLink = page.getByText("1 quality finding to review", { exact: true })
    await reviewLink.waitFor()
    await page.getByRole("button", { name: "Passed 1", exact: true }).click()
    const scope = page.getByText("What was checked?", { exact: true })
    const startBox = await scope.boundingBox()
    await reviewLink.click()
    const openBox = await scope.boundingBox()
    assert(startBox && openBox && openBox.y > startBox.y && openBox.x === startBox.x)
    await page.locator(".also-found .result-jump").click()
    const issue = page.locator(".finding-title").filter({ hasText: /No prompt for a missing name/ })
    await issue.waitFor()
    assert.equal(await issue.getAttribute("aria-expanded"), "true")
    await page.getByText("What was checked?", { exact: true }).click()
    await page.getByText(/Checked for unexpected scrolling/).waitFor()
    assert.deepEqual(withData.plan.inputKeys, ["guest"])
    assert(withData.activity?.some((e) => e.tool === "survey"))
    assert(!withData.rows.some((o) => o.evidence))
    assert(!withData.recordings)
    assert(!JSON.stringify(withData).includes(oneRunValue))
    assert(!calls.some((s) => s.includes(oneRunValue)))
    assert.throws(() => replay(withData.id), /one-run/)
    await button("New run").click()
    await page.getByText(/Use new values for guest/).waitFor()
    await page.getByLabel("Choose data for this run").waitFor({ state: "attached" })
    await button("Plan and run").click()
    await page.getByText(/Choose fresh one-run data or/).waitFor()
    await button("Enter values").click()
    assert.equal(await page.getByLabel("Field name 1").inputValue(), "guest")
    assert.equal(await page.getByLabel("Value 1").inputValue(), "")
    await page.getByLabel("Value 1").fill("fresh-local-value")
    await button("Add a field").click()
    await page.getByLabel("Field name 2").fill("guest")
    await button("Plan and run").click()
    await page.getByText("Give each field a different name.").waitFor()
    await page.getByLabel("URL or environment").fill("sample")
    assert.equal(await page.getByLabel("Field name 1").count(), 0)
    assert(!(await page.locator("dialog").innerHTML()).includes("fresh-local-value"))
    assert.equal(calls.length, 16)
    await page.keyboard.press("Escape")

    // A reviewed retest is a fresh measurement of the same guest flow. Only
    // review and reporting need model turns when all action guards match.
    assert.equal(replay(r.id).retestFrom, r.id)
    assert.equal(replay(r.id, true).retestFrom, undefined)
    const volatile = structuredClone(r)
    const assertion = volatile.recordings![320]!.actions.find((a) => a.op === "checkpoint")!
    assertion.state = "contains"
    assertion.text = "Live slot 12:45"
    assert(!reusableSteps(volatile, volatile.plan))
    volatile.plan.goal += " at 12:45"
    assert(reusableSteps(volatile, volatile.plan))
    assert(!reusableSteps(r, r.plan, ["/drafts/"]))
    assert(!reusableSteps(r, { ...r.plan, account: "signed-in" }))
    assert(!reusableSteps(r, { ...r.plan, goal: "Another requirement" }))
    assert(!reusableSteps(r, { ...r.plan, models: { executor: r.plan.models.executor! } }))
    assert(!reusableSteps({ ...r, verdict: "cancelled" }, r.plan))
    const reviewed = () => {
      routes.reviewer!.push(["qa_finish", { text: "Rechecked Save.", followUp: [], gaps: [] }])
      routes.reporter!.push(["qa_finish", { text: "Blank title still failed." }])
    }
    reviewed()
    await page.goto(ui.url + "/#runs/" + r.id)
    await button("Run again").click()
    const reuse = page.getByLabel("Use the previous browser steps first")
    assert(await reuse.isChecked())
    await reuse.uncheck()
    await page.getByText("Let the executor choose fresh actions for this plan.").waitFor()
    await reuse.check()
    await button("Run test").click()
    await page.waitForFunction((old) => location.hash !== "#runs/" + old, r.id)
    await button("Run again").waitFor({ timeout: 30000 })
    const retest = getRun(history()[0]!.id)
    assert.equal(retest.verdict, "fail")
    assert.equal(retest.previous, r.id)
    assert.equal(retest.baseline, r.id)
    await page.locator(".comparison summary").click()
    await page.getByText(/1,278 fewer tokens/).waitFor()
    assert.deepEqual(retest.coverage, r.coverage)
    assert.deepEqual(compare(r, retest).changes, [])
    assert.deepEqual(measures(retest).reusedWidths, [320])
    assert.equal(measures(retest).usage.calls, 2)
    assert.deepEqual(
      calls.slice(16).map((call) => JSON.parse(call).model),
      ["reviewer", "reporter"],
    )
    assert(!retest.trace?.some((s) => s.kind === "role" && s.role === "executor"))
    assert(readScratch(retest.id, "history.json").includes("invalid_reply"))

    // Simulate a changed control after the blank checkpoint. Resume in the
    // live browser, preserving earlier evidence instead of refilling the form.
    const changed = getRun(r.id)
    changed.recordings![320]!.anchors![3] = "0".repeat(24)
    write(join(runPath(r.id), "run.json"), changed)
    routes.executor!.push(
      [
        "qa_batch",
        {
          actions: [
            { op: "fill", label: "Title", from: "title" },
            { op: "checkpoint", id: "recovery", role: "button", name: "Save", state: "enabled" },
          ],
        },
      ],
      ["qa_finish", { summary: "Finished after checking a changed control.", gaps: [] }],
    )
    reviewed()
    const adapted = await start(replay(r.id), { previous: r.id }).done
    assert.deepEqual(adapted.coverage, r.coverage)
    assert.deepEqual(compare(r, adapted).changes, [])
    assert.equal(adapted.rows.filter((row) => row.id === "blank").length, 1)
    assert(adapted.activity?.some((a) => a.tool === "resume"))
    assert.equal(measures(adapted).actionErrors, 1)
    assert.deepEqual(measures(adapted).reusedWidths, [])
    assert.equal(measures(adapted).usage.calls, 4)
    assert(calls[18]?.includes("recorded control changed"))

    // The guest reviewer can cite another control even after the browser
    // has moved on. The untrusted hint cannot supply image coordinates.
    routes.reviewer!.push([
      "qa_finish",
      {
        text: "Help is in the way.",
        gaps: [],
        followUp: [],
        quality: [
          {
            checkpoint: "blank",
            title: "Help is over the primary action",
            expected: "The primary action is reachable.",
            actual: "Help covers part of Save.",
            impact: "A click may open Help.",
            element: { role: "button", name: "Help" },
          },
        ],
      },
    ])
    routes.reporter!.push(["qa_finish", { text: "Check the Help position." }])
    const marked = await start(replay(retest.id), { previous: retest.id }).done
    const observedHelp = marked.rows.find((row) => row.check === "reviewer")
    const checkpoint = marked.rows.find((row) => row.id === "blank" && row.check === "agent")
    assert(
      observedHelp?.regions?.length && checkpoint?.regions?.length,
      JSON.stringify([marked.rows, marked.events]),
    )
    assert.equal(observedHelp.evidence, checkpoint.evidence)
    assert.notDeepEqual(observedHelp.regions, checkpoint.regions)
    const given = handoff(marked)
      .findings.flatMap((g) => g.observations)
      .find((o) => o.ref === "reviewer/blank@320")
    assert.deepEqual(given?.evidence?.regions, observedHelp.regions)

    const meaning = "The save action has a Spanish accessible name such as “Guardar”."
    const translated = await plan({
      target: "sample",
      goal: meaning,
      widths: [390],
      usePi: true,
      agentPlan: {
        strategy: "Inspect the control.",
        steps: ["Read the button name."],
        checkpoints: [
          { id: "button-name", title: "Spanish name", expected: "A Spanish action", requirement: meaning },
        ],
      },
    })
    const interpretation = "Save is English. The request allowed any Spanish wording for the action."
    routes.executor!.push(
      ["qa_checkpoint", { id: "button-name", selector: "#save", state: "accessible-name" }],
      ["qa_finish", { summary: "I read the name." }],
    )
    routes.reviewer!.push([
      "qa_finish",
      {
        text: "Checked the language.",
        wording: [
          {
            checkpoint: "button-name",
            quote: "Save",
            conclusion: "contradicts",
            explanation: interpretation,
          },
          {
            checkpoint: "unrelated",
            quote: "Save",
            conclusion: "supports",
            explanation: "No such observation.",
          },
        ],
      },
    ])
    routes.reporter!.push(["qa_finish", { text: "The control had an English accessible name." }])
    const readName = await start(translated).done
    const checkedName = getRun(readName.id).rows.find((row) => row.id === "button-name")!
    assert.equal(checkedName.status, "review")
    assert.equal(readName.verdict, "review")
    assert.equal(checkedName.wordingReview?.explanation, interpretation)
    assert.equal(checkedName.actual, "The accessible name was “Save”.")
    assert(calls.at(-1)?.includes(interpretation))
    const reviewedBrief = handoff(readName)
    const quoted = reviewedBrief.findings
      .flatMap((g) => g.observations)
      .find((o) => o.ref === "agent/button-name@390")
    assert.equal(quoted?.wordingReview?.conclusion, "contradicts")
    assert.equal(quoted?.advice, undefined)
    assert(report(readName).includes(interpretation))
    assert(markdown(reviewedBrief).includes(interpretation))
    await page.goto(ui.url + "/#runs/" + readName.id + "/agent%2Fbutton-name%40390")
    await page.getByText("AI review · Conflicts with the request", { exact: true }).waitFor()
    await page.getByText(interpretation, { exact: true }).waitFor()
    assert.equal(await page.getByText(/Check whether the wording/).count(), 0)
    const heading = page.locator(".finding-title").filter({ hasText: "Expected · Spanish name" })
    assert.equal(await heading.getAttribute("aria-expanded"), "true")
    await heading.click()
    await heading.getByText("Observed · The accessible name was “Save”.", { exact: true }).waitFor()
    await heading.getByText("AI review · Conflicts with the request", { exact: true }).waitFor()
    assert(report(readName).includes("Expected · Spanish name"))
    await assert.rejects(promote(readName.id, "no-width", { accepted: ["button-name"] }), /screen width/)
    await assert.rejects(
      promote(readName.id, "no-match", { width: 390, accepted: ["wrong"] }),
      /public wording/,
    )
    await page.getByRole("button", { name: "Save as regression" }).first().click()
    const approval = page.getByRole("dialog", { name: "Save as regression" })
    const option = approval.getByRole("checkbox", { name: /Accept “Save”/ })
    assert.equal(await option.isChecked(), false)
    await approval.getByText(/Save is English/).waitFor()
    await option.check()
    await approval.getByRole("button", { name: "Cancel" }).click()
    await page.getByRole("button", { name: "Save as regression" }).first().click()
    assert.equal(await option.isChecked(), false)
    await approval.getByRole("button", { name: "Cancel" }).click()
    const plainCopy = await promote(readName.id, "public-wording", { width: 390 })
    assert.equal(plainCopy.request.recording?.acceptedWording, undefined)
    assert.equal(getRun(readName.id).verdict, "review")

    const before = localUsage(0).usage.calls
    const saved = getRun(r.id)
    const explanation = "Save stayed enabled when the title was empty."
    routes.reporter!.push(["qa_finish", { text: explanation }])
    const refreshed = await summarize(r.id)
    assert.equal(refreshed.text, explanation)
    assert.equal(refreshed.usage.calls, 1)
    assert.equal(localUsage(0).usage.calls, before + 1)
    const last = JSON.parse(calls.at(-1)!)
    assert.equal(last.model, "reporter")
    assert.deepEqual(
      last.tools.map((tool: { function: { name: string } }) => tool.function.name),
      ["qa_finish"],
    )
    assert(!calls.at(-1)!.includes("Field notes"))
    assert.equal(withSummary(getRun(r.id)).updatedSummary, explanation)
    assert.deepEqual(getRun(r.id), saved)
    assert.deepEqual(handoff(getRun(r.id)), handoff(saved))
    assert.equal(withSummary({ ...saved, ended: "changed" }).updatedSummary, undefined)
    // An incomplete plan needs a human decision. Reading it twice does
    // not replan, and discarding it must invalidate the start token.
    const count = history().length
    routes.planner!.push([
      "qa_finish",
      {
        strategy: "Check for the entry fields.",
        steps: ["Check Title."],
        checkpoints: [{ id: "field", title: "Title", expected: "Visible.", requirement: "Title" }],
        gaps: ["The expected length has not been specified."],
      },
    ])
    await page.getByRole("navigation", { name: "Main" }).getByRole("link", { name: "Tests" }).click()
    await page.getByRole("button", { name: "Test a requirement", exact: true }).click()
    await button("Try a requirement").click()
    await page.getByLabel("What should we test?").fill("Check Title and its expected length.")
    await button("Plan and run").click()
    await button("Review plan").waitFor({ timeout: 15000 })
    const job = page.url().split("/").at(-1)!
    const token = await page.evaluate(async (id) => {
      const job = await (await fetch("/api/preparations/" + id)).json()
      return job.preview.token
    }, job)
    assert(token)
    await button("Review plan").click()
    await page.getByText("The expected length has not been specified.", { exact: false }).first().waitFor()
    await page.keyboard.press("Escape")
    await button("Discard plan").click()
    await page.getByText("Planning cancelled").waitFor()
    assert.equal(
      await page.evaluate(
        async (token) =>
          (
            await fetch("/api/start", {
              method: "POST",
              headers: {
                "Content-Type": "application/json",
                "X-QA-Key": document.querySelector<HTMLMetaElement>('meta[name="qa-key"]')!.content,
              },
              body: JSON.stringify({ token }),
            })
          ).status,
        token,
      ),
      400,
    )
    assert.equal(history().length, count)
    saveConfig(configSchema.parse({}))
    await assert.rejects(summarize(r.id), /Choose a reporter/)
    assert.equal(withSummary(getRun(r.id)).updatedSummary, explanation)
    assert.equal(localUsage(0).usage.calls, before + 2)
  },
)
