import { parseArgs } from "node:util"
import { history } from "./run.ts"
import { init } from "./local.ts"
import { getCollection } from "./collections.ts"
import { InputError } from "./model.ts"
import { labView, reviewPacket, startReview, cancelReview } from "./lab.ts"
import { rateLab, resolveLab } from "./lab-store.ts"
import { labSummary } from "./lab-summary.ts"
import { live } from "./live.ts"

export const usage = `  qa lab show ID                     Read ratings and completed second opinions
  qa lab evidence ID                 Show the redacted input to a second reviewer
  qa lab review ID [--via ROLE] [--background [--port N]]
  qa lab rate ID RATING [--note TEXT]
  qa lab rate ID RATING --review REVIEW-ID [--note TEXT]
  qa lab resolve ID                   Accept the evidence after checking it
  qa lab reopen ID                    Return feedback to the review list
  qa lab cancel ID --review REVIEW-ID
  qa lab list [--collection ID] [--target ENV]

ID can be latest. Test ratings: useful, incomplete, misleading, blocked.
Review ratings: helpful, too-strict, missed-issue, unsupported. Use clear to remove.
Only review contacts Pi and may cost money. --via selects the model and thinking
from reviewer, executor, planner or reporter. All receive the same review task.
List includes open human feedback in followUp. Resolve keeps the rating and note.
Use --revision VALUE with review, rate, resolve or reopen to guard against concurrent edits.
Output is JSON. No action reopens the original application.`
export async function labCommand(args: string[]) {
  const { values: v, positionals: p } = parseArgs({
    args,
    allowPositionals: true,
    options: {
      json: { type: "boolean" },
      help: { type: "boolean", short: "h" },
      via: { type: "string" },
      background: { type: "boolean" },
      port: { type: "string" },
      review: { type: "string" },
      note: { type: "string" },
      revision: { type: "string" },
      collection: { type: "string" },
      target: { type: "string" },
    },
  })
  if (v.help || !p.length) return console.log(usage)
  const [action, run, value] = p
  function output(data: unknown) {
    console.log(JSON.stringify(data, null, 2))
  }
  function only(count: number, ...keys: string[]) {
    if (p.length !== count || Object.keys(v).some((k) => k !== "json" && !keys.includes(k)))
      throw new InputError(usage)
  }
  init()
  if (action === "list") {
    only(1, "collection", "target")
    const ids = v.collection !== undefined ? new Set(getCollection(v.collection).runs) : undefined
    return output(
      labSummary(
        history().filter((r) => (!ids || ids.has(r.id)) && (v.target === undefined || v.target === r.target)),
      ),
    )
  }
  const id = run === "latest" ? history().find((r) => r.ended)?.id : run
  if (!id) throw new InputError("Choose a completed run or latest.")
  if (action === "evidence") {
    only(2)
    return output(reviewPacket(id))
  }
  if (action === "show") {
    only(2)
    return output(labView(id))
  }
  if (action === "cancel") {
    only(2, "review")
    cancelReview({ id, review: v.review })
    return output(labView(id))
  }
  const view = labView(id)
  const revision = v.revision === "null" ? null : (v.revision ?? view.revision)
  if (action === "resolve" || action === "reopen") {
    only(2, "revision")
    resolveLab({ id, revision, resolved: action === "resolve" })
    return output(labView(id))
  }
  if (action === "rate") {
    only(3, "review", "note", "revision")
    const common = { id, revision, rating: value === "clear" ? null : value, note: v.note }
    rateLab(
      v.review !== undefined
        ? { ...common, subject: "review", review: v.review }
        : { ...common, subject: "run" },
    )
    return output(labView(id))
  }
  if (action !== "review") throw new InputError(usage)
  only(2, "via", "revision", "background", "port")
  if (v.port && !v.background) throw new InputError("Use --port with --background.")
  if (view.unavailable || !view.evidence)
    throw new InputError(view.unavailable ?? "This run has no evidence to review.")
  const candidate = v.via !== undefined ? view.choices.find((c) => c.via === v.via) : view.choices[0]
  if (!candidate) throw new InputError("Choose a configured role from qa lab show.")
  const input = {
    id,
    ...candidate,
    revision,
    evidenceHash: view.evidence.hash,
    promptHash: view.promptHash,
  }
  if (v.background) return output(await (await live(v.port))("lab/review", input))
  const job = startReview(input)
  const stop = () => job.stop()
  process.once("SIGINT", stop)
  process.once("SIGTERM", stop)
  try {
    const item = await job.done
    output({ format: "qa.lab.review/v1", id, review: item })
    if (item.status !== "complete") process.exitCode = item.status === "cancelled" ? 130 : 2
  } finally {
    process.off("SIGINT", stop)
    process.off("SIGTERM", stop)
  }
}
