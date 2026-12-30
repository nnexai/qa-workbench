import { temp } from "./support.ts"
import { test } from "node:test"
import assert from "node:assert/strict"
import { join } from "node:path"
import { existsSync, readFileSync, writeFileSync, rmSync } from "node:fs"
import { spawnSync } from "node:child_process"
import { setTimeout as delay } from "node:timers/promises"
import { config, init, getRun, runPath, root, saveConfig, write } from "../src/local.ts"
import { history, start, removeRun } from "../src/run.ts"
import { plan } from "../src/plan.ts"
import { configSchema } from "../src/model.ts"
import { editMarker } from "../src/marker.ts"
import { labView, reviewPacket, startReview, cancelReview } from "../src/lab.ts"
import { groundedOpinion, evidenceFile } from "../src/lab-evidence.ts"
import { evaluationHint, labSummary } from "../src/lab-summary.ts"
import { latestOpinions } from "../src/lab-types.ts"
import { rateLab } from "../src/lab-store.ts"
import { localUsage } from "../src/meter.ts"
import { serve } from "../src/server.ts"
import { launch } from "../src/browser.ts"

init()
const target = "calendar"
const file = join(temp, "personal-input.json")
const wire = join(temp, "model-input")
const callStarted = join(temp, "slow-call-started")
process.env.PATH = temp + ":" + process.env.PATH
// A deterministic Pi transport exercises the real model boundary, including
// the tool list, stdin, process cancellation, receipts and invalid replies.
writeFileSync(
  join(temp, "pi"),
  `#!/usr/bin/env node
if(process.argv.includes("--version"))process.exit(0)
const fs = require("node:fs")
const tools=JSON.parse(process.env.QA_ROLE_TOOLS)
if(tools.length!==1||tools[0].name!=="qa_finish"||!process.argv.includes("--no-builtin-tools"))process.exit(3)
const packet=fs.readFileSync(0,"utf8")
const model=process.argv[process.argv.indexOf("--model")+1]
fs.appendFileSync(${JSON.stringify(wire)},packet+"\\n")
process.send({kind:"call-start",at:Date.now()},err=>{
  if(!err&&model==="test/slow")fs.writeFileSync(${JSON.stringify(callStarted)},"started")
})
if(model==="test/slow")setTimeout(()=>process.exit(2),15000)
else {
  process.send({kind:"usage",at:Date.now(),ms:30,firstTokenMs:4,stop:"toolUse",usage:{input:120,output:12,cost:{total:0.012,totalFromProvider:true}}})
  if(model==="test/bad")process.stdout.write(JSON.stringify({conclusion:"met",reason:"A guess",evidence:["unknown"],concerns:[]}))
  else{
    process.on("message",m=>process.exit(m.terminate?0:4))
    const result={conclusion:model==="test/different"?"met":"unclear",reason:"The count alone cannot show whether every item was confirmed.",evidence:["sources/count@run"],concerns:[{description:"Check the statuses.",requirement:"both confirmed"}]}
    setTimeout(()=>process.send({name:"qa_finish",id:"call",params:result}),60)
  }
}
`,
  { mode: 0o700 },
)
async function example() {
  writeFileSync(file, JSON.stringify([{ state: "private-canary" }, { state: "cancelled" }]))
  saveConfig(
    configSchema.parse({
      models: {
        reviewer: { model: "test/first" },
        executor: { model: "test/different" },
        planner: { model: "test/bad" },
        reporter: { model: "test/slow" },
      },
      environments: {
        [target]: {
          allowModels: true,
          sources: {
            list: {
              kind: "file",
              file,
              title: "Published calendar",
              format: "json",
              note: "Never include this private note in the review",
            },
          },
        },
      },
    }),
  )
  const p = await plan({
    target,
    goal: "Expect two entries, both confirmed.",
    probes: [{ id: "count", title: "Two entries", read: { source: "list", op: "count", value: 2 } }],
  })
  const r = await start(p).done
  assert.equal(r.verdict, "pass")
  return r.id
}
function request(id: string, via = "reviewer") {
  const view = labView(id)
  return {
    id,
    ...view.choices.find((c) => c.via === via),
    revision: view.revision,
    evidenceHash: view.evidence!.hash,
    promptHash: view.promptHash,
  }
}
const original = (id: string) => readFileSync(join(runPath(id), "run.json"), "utf8")

test("blind reviews use identical evidence, keep private notes out of the model, and leave the verdict immutable", async () => {
  const id = await example()
  const run = getRun(id)
  run.notes.reviewer = "OriginalReviewCanary"
  run.notes.reporter = "OriginalReportCanary"
  run.rows.push({
    ...run.rows[0]!,
    check: "reviewer",
    id: "opinion",
    actual: "PriorOpinionCanary",
    quality: true,
    source: "observation",
  })
  run.rows[0]!.wordingReview = { conclusion: "unclear", explanation: "PriorOpinionCanary" }
  write(join(runPath(id), "run.json"), run)
  editMarker({ id, title: "MarkerCanary", note: "PrivateNoteCanary" })
  const initial = original(id)
  const prompt = reviewPacket(id)
  assert.equal(prompt.packet.observations.length, 1)
  assert(!JSON.stringify(prompt.packet).includes("PriorOpinionCanary"))
  const schema = groundedOpinion(prompt.packet)
  const sound = {
    conclusion: "unclear",
    reason: "We only counted rows.",
    evidence: ["sources/count@run"],
    concerns: [],
  }
  assert(schema.safeParse(sound).success)
  assert(!schema.safeParse({ ...sound, evidence: ["made-up"] }).success)
  assert(!schema.safeParse({ ...sound, conclusion: "met", evidence: [] }).success)
  const claimsOnly = {
    ...prompt.packet,
    observations: prompt.packet.observations.map((o) => ({ ...o, kind: "observation" as const })),
  }
  assert(!groundedOpinion(claimsOnly).safeParse({ ...sound, conclusion: "met" }).success)
  assert(!schema.safeParse({ ...sound, concerns: [{ description: "More", requirement: "a car" }] }).success)
  assert(!schema.safeParse({ ...sound, concerns: [{ description: "More", ref: "made-up" }] }).success)
  assert(
    !groundedOpinion({ ...prompt.packet, omitted: 1 }).safeParse({ ...sound, conclusion: "met" }).success,
  )
  const before = localUsage(0).usage
  const draft = request(id)
  assert.throws(() => startReview({ ...draft, model: "outside/profile" }), /changed/)
  assert.throws(() => startReview({ ...draft, evidenceHash: "0".repeat(64) }), /changed/)
  const a = startReview(draft)
  assert.throws(() => startReview(draft), /changed/)
  assert.throws(() => startReview(request(id)), /already running/)
  const old = labView(id)
  rateLab({ id, revision: old.revision, subject: "run", rating: "incomplete", note: "FeedbackCanary" })
  assert.throws(
    () => rateLab({ id, revision: old.revision, subject: "run", rating: "misleading" }),
    /changed/,
  )
  assert.throws(
    () =>
      rateLab({ id, revision: labView(id).revision, subject: "review", review: a.review, rating: "helpful" }),
    /completed/,
  )
  const one = await a.done
  assert.equal(one.status, "complete")
  assert.equal(one.answer?.conclusion, "unclear")
  assert.equal(one.usage.total, 132)
  assert.equal(one.usage.usd, 0.012)
  assert.equal(labView(id).feedback?.note, "FeedbackCanary")
  assert(labView(id).evidence?.frozen)
  rateLab({
    id,
    revision: labView(id).revision,
    subject: "review",
    review: one.id,
    rating: "helpful",
    note: "PrivateJudgmentCanary",
  })
  rmSync(file)
  const two = await startReview(request(id, "executor")).done
  assert.equal(two.answer?.conclusion, "met")
  assert.equal(two.evidenceHash, one.evidenceHash)
  const attempt = await startReview(request(id, "planner")).done
  assert.equal(attempt.status, "error")
  assert.equal(attempt.usage.total, 132)
  assert.equal(attempt.answer, undefined)
  const after = localUsage(0).usage
  assert.equal(after.total - before.total, 396)
  const seen = readFileSync(wire, "utf8").trim().split("\n")
  assert.equal(seen.length, 3)
  assert.equal(new Set(seen).size, 1)
  assert.equal(seen[0], JSON.stringify(prompt.packet))
  assert.doesNotMatch(
    seen.join(""),
    /canary|personal-input|private note|verdict|\.json|scratch|account|cancelled"\s*:\s*true/i,
  )
  assert.equal(original(id), initial)
  const summary = labSummary(history().filter((r) => r.id === id))
  assert.equal(summary.compared, 1)
  assert.equal(summary.disagreed, 1)
  assert.equal(summary.ratings.incomplete, 1)
  assert.equal(summary.models.find((m) => m.model === "test/first")?.ratings.helpful, 1)
  assert.doesNotMatch(JSON.stringify(summary), /Canary/)
  rateLab({ id, revision: labView(id).revision, subject: "run", rating: null })
  assert.equal(labView(id).feedback, undefined)
  const conflict = evaluationHint(getRun(id))
  assert.match(conflict!.text, /disagree/)
  assert.equal(conflict!.detail, one.answer!.reason)
  assert.doesNotMatch(JSON.stringify(conflict), /Canary/)
  const stale = { ...one, model: "test/old", evidenceHash: "old" }
  const otherPrompt = { ...one, model: "test/earlier", promptHash: "old" }
  const retry = { ...one, id: "retry" }
  assert.deepEqual(latestOpinions([one, two, stale, otherPrompt, retry], one.evidenceHash, one.promptHash), [
    retry,
    two,
  ])
  rateLab({ id, revision: labView(id).revision, subject: "review", review: two.id, rating: "missed-issue" })
  assert.match(evaluationHint(getRun(id))!.text, /A reviewer found missing evidence/)
  rateLab({ id, revision: labView(id).revision, subject: "review", review: one.id, rating: "too-strict" })
  assert.equal(evaluationHint(getRun(id)), null)
  const cfg = config()
  cfg.environments[target]!.allowModels = false
  saveConfig(cfg)
  assert.match(labView(id).unavailable!, /disabled/)
  assert.throws(() => reviewPacket(id), /disabled/)
  assert.throws(() => startReview({ ...draft, revision: labView(id).revision }), /disabled/)
  assert.equal(labView(id).reviews.length, 3)
})

test("cancellation, tampered packets and deletion during review never fabricate a decision or resurrect a run", async () => {
  const id = await example()
  const a = startReview(request(id, "reporter"))
  // Cancel an in-flight call. Starting the child can itself take hundreds
  // of milliseconds on a busy machine or inside the project runner.
  const deadline = Date.now() + 5000
  while (!existsSync(callStarted) && Date.now() < deadline) await delay(10)
  cancelReview({ id, review: a.review })
  const stopped = await a.done
  assert.ok(existsSync(callStarted), "The slow model did not start its call before cancellation.")
  assert.equal(stopped.status, "cancelled")
  assert.equal(stopped.answer, undefined)
  assert.equal(stopped.usage.calls, 1)
  assert.equal(stopped.usage.metered, 0)
  assert.throws(() => cancelReview({ id, review: a.review }), /no longer/)
  const frozen = JSON.parse(readFileSync(evidenceFile(id), "utf8"))
  frozen.packet.observations[0].observed = "replacement"
  write(evidenceFile(id), frozen)
  assert.match(labView(id).unavailable!, /changed/)
  assert.throws(() => reviewPacket(id), /changed/)
  rmSync(evidenceFile(id))
  assert.match(labView(id).unavailable!, /missing/)
  assert.throws(() => reviewPacket(id), /missing/)
  const two = await example()
  const b = startReview(request(two, "reporter"))
  removeRun(two)
  await assert.rejects(b.done, /Run not found/)
  assert(!existsSync(runPath(two)))
})

test("CLI exposes separate machine-readable decisions and guards against stale and invalid ratings", async () => {
  const id = await example()
  const cli = (args: string[], code = 0) => {
    const call = spawnSync(process.execPath, ["src/cli.ts", "lab", ...args, "--json"], {
      cwd: root,
      env: process.env,
      encoding: "utf8",
    })
    assert.equal(call.status, code, call.stdout + call.stderr)
    return JSON.parse(call.stdout)
  }
  assert.equal(cli(["show", id]).format, "qa.lab/v1")
  assert.equal(cli(["evidence", id]).packet.observations[0].ref, "sources/count@run")
  const job = cli(["review", id, "--via", "executor"])
  assert.equal(job.review.answer.conclusion, "met")
  const feedback = cli([
    "rate",
    id,
    "missed-issue",
    "--review",
    job.review.id,
    "--note",
    "Only counted events",
  ])
  assert.equal(feedback.reviews[0].feedback.rating, "missed-issue")
  cli(["rate", id, "helpful"], 2)
  cli(["rate", id, "useful", "--revision", "null"], 2)
  cli(["rate", id, "misleading"])
  const stats = cli(["list", "--target", target])
  assert(stats.ratings.misleading > 0)
  cli(["review", id, "--via", "a-random-model"], 2)
  cli(["review", id, "--via", "planner"], 2)
  assert.equal(cli(["show", id]).verdict, "pass")
})

test(
  "phone UI requests a review on the server, survives reload and links evidence back to the original check",
  { timeout: 30000 },
  async (t) => {
    const id = await example()
    const app = await serve(0)
    const browser = await launch()
    t.after(async () => {
      await browser.close()
      await app.close()
    })
    const page = await browser.newPage({ viewport: { width: 320, height: 845 } })
    page.setDefaultTimeout(7500)
    const button = (name: string) => page.getByRole("button", { name, exact: true })
    const errors: string[] = []
    page.on("pageerror", (e) => errors.push(e.message))
    await page.goto(app.url + "/#runs/" + id)
    await button("Evaluate").click()
    await page.getByText("What will the model see?", { exact: true }).click()
    await page.getByLabel("Review input").waitFor()
    await button("Missing evidence").click()
    await button("Save rating").click()
    await page.getByText("Saved locally", { exact: true }).waitFor()
    const launched = page.waitForResponse((r) => r.url().endsWith("/api/lab/review"))
    await button("Review evidence").click()
    assert.equal((await launched).status(), 202)
    await page.reload()
    await page.goto(app.url + "/#runs/" + id + "/evaluate")
    const review = page.locator(".lab-opinion").first()
    await review.getByText("Needs more evidence", { exact: true }).waitFor()
    assert(
      await review.evaluate(
        (n) =>
          !!(
            n.compareDocumentPosition(document.querySelector(".lab-picker")!) &
            Node.DOCUMENT_POSITION_FOLLOWING
          ),
      ),
    )
    assert.equal(labView(id).reviews.length, 1)
    assert.equal(labView(id).feedback?.rating, "incomplete")
    await review.getByRole("button", { name: "Helpful", exact: true }).click()
    await review.getByRole("button", { name: "Save rating", exact: true }).click()
    await review.getByText("Saved locally", { exact: true }).waitFor()
    await button("Replan from request").click()
    assert.equal(await page.locator("#requirement").inputValue(), getRun(id).plan.goal)
    await button("Cancel").click()
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth), 0)
    await review.locator("a.lab-reference").first().click()
    await page.locator(".finding.expanded").first().waitFor()
    assert(locationFor(page.url()).includes("sources/count@run"))
    rateLab({ id, revision: labView(id).revision, subject: "run", rating: null })
    await page.reload()
    await page
      .locator(".evaluation-alert")
      .getByText(/The count alone cannot show/)
      .waitFor()
    await button("See evaluation").click()
    await review.getByText("Needs more evidence", { exact: true }).waitFor()
    await review.getByRole("button", { name: "Too strict", exact: true }).click()
    await review.getByRole("button", { name: "Save rating", exact: true }).click()
    await button("Replan from request").waitFor({ state: "detached" })
    assert.deepEqual(errors, [])
  },
)

function locationFor(url: string) {
  return decodeURIComponent(new URL(url).hash)
}
