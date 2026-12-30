import type { ServerResponse } from "node:http"
import { z } from "zod"
import { readScreen } from "../android/evidence.ts"
import { collections } from "../collections.ts"
import { InputError } from "../model.ts"
import { projectList } from "../work/projects.ts"
import { makeBundle, verifyPackage } from "./bundle.ts"
import { brief } from "./brief.ts"
import { followups } from "./followups.ts"
import { background, open, prepareJob } from "./jobs.ts"
import { junit } from "./junit.ts"
import { previewVerification } from "./plan.ts"
import { historySubjects, releaseHistory, subjectSchema } from "./release-history.ts"
import { comparePhones, journeyIndex } from "./phone-diff.ts"
import { phoneMask, phonePixels } from "./phone-pixels.ts"
import { forget, latestRecords, record, repeatsOf, requestStop } from "./records.ts"

function index() {
  const { projects, unavailable } = projectList()
  return {
    projects: projects.map(({ id, name, ref, checks, defaults }) => ({
      id,
      name,
      ref,
      checks: checks.map(({ id, title }) => ({ id, title })),
      defaults: defaults ?? checks.map((c) => c.id),
    })),
    unavailable,
    collections: collections().map(({ id, title, tests }) => ({ id, title, count: tests.length })),
    recent: latestRecords(),
  }
}
export type Index = ReturnType<typeof index>

// The shared loopback API has already checked the origin and local key.
// This interface never takes a file path, runner credentials or patch bytes.
export async function verificationGet(path: string, res: ServerResponse) {
  function json(data: unknown) {
    res.setHeader("Content-Type", "application/json; charset=utf-8")
    res.end(JSON.stringify(data))
  }
  if (path === "/api/verify") return json(index())
  if (path === "/api/verify/history") return json(historySubjects())
  const history = /^\/api\/verify\/history\/([a-z]+)\/([a-z0-9-]+)$/.exec(path)
  if (history) return json(releaseHistory(subjectSchema.parse({ kind: history[1], id: history[2] })))
  // Two journeys share step numbers. The short form without a name only works
  // for a report with one journey, so an image never stands in for another.
  const phone = /^\/api\/verify\/([0-9a-f-]+)(?:\/journeys\/([a-z0-9-]+))?\/(images\/\d\d\.png|phone-diff(?:\/(?:screens|\d\d\.png))?)$/.exec(path)
  const id = phone && z.uuidv4().parse(phone[1])
  const journey = phone?.[2]
  const [resource, part] = phone?.[3]!.split("/") ?? []
  if (id && resource === "images") {
    const { result } = record(id)
    const item = result?.items[journeyIndex(result.items, journey)]
    const screen = item?.rows.find((r) => r.screen?.file === part)?.screen
    if (!item?.proof || !screen)
      throw new InputError("No matching Android screenshot.")
    const data = readScreen(id, item.proof.folder, screen)
    res.setHeader("Content-Type", "image/png")
    return res.end(data)
  }
  if (id) {
    if (!part) return json(comparePhones(id, journey).diff)
    const controller = new AbortController()
    res.once("close", () => controller.abort())
    if (part === "screens") return json((await phonePixels(id, controller.signal, false, journey)).screens)
    const mask = await phoneMask(id, part, controller.signal, journey)
    res.setHeader("Content-Type", "image/png")
    return res.end(mask)
  }
  const match =
    /^\/api\/verify\/([0-9a-f-]+)(?:\/(result\.json|brief\.md|junit\.xml|summary\.zip|evidence\.zip))?$/.exec(path)
  if (!match) throw new InputError("Unknown verification resource.")
  const report = z.uuidv4().parse(match[1]),
    asset = match[2]
  const { progress, verified, previousAvailable } = await open(report)
  if (!asset)
    return json({
      progress,
      result: verified?.result,
      previousAvailable,
      phoneRepeats: verified?.result.items.some((t) => t.android)
        ? repeatsOf(report).map(({ id, started }) => ({ id, started })) : undefined,
      followups: verified && followups(verified),
    })
  if (!verified) throw new InputError("A completed report is required for export.")
  const disposition = 'attachment; filename="qa-verify-' + report + "-" + asset + '"'
  if (asset === "brief.md") {
    res.setHeader("Content-Disposition", disposition)
    res.setHeader("Content-Type", "text/markdown; charset=utf-8")
    res.end(brief({ ...verified.result, followups: followups(verified) }))
    return
  }
  if (asset === "result.json") {
    res.setHeader("Content-Disposition", disposition)
    return json(verified.result)
  }
  if (asset === "junit.xml") {
    const { xml } = junit(verified)
    res.setHeader("Content-Disposition", disposition)
    res.setHeader("Content-Type", "application/xml; charset=utf-8")
    res.end(xml)
    return
  }
  const data = makeBundle(verified, asset === "summary.zip" ? "summary" : "evidence")
  const checked = verifyPackage(data)
  if (!checked.intact) throw new InputError(checked.reasons[0] ?? "Could not verify the exported report.")
  res.setHeader("Content-Disposition", disposition)
  res.setHeader("Content-Type", "application/zip")
  res.setHeader("X-QA-SHA256", checked.sha256)
  res.end(data)
}
export async function verificationPost(path: string, raw: unknown) {
  if (path === "/api/verify/plan") return previewVerification(raw)
  const repeat = z.strictObject({ repeat: z.uuidv4(), addControls: z.literal(true).optional(), release: z.string().max(128).optional() })
  if (path === "/api/verify/repeat") return prepareJob(repeat.parse(raw))
  if (path === "/api/verify/start") {
    const expect = z.string().regex(/^[0-9a-f]{64}$/)
    const approval = { expect, allowCommit: z.literal(true).optional() }
    const input = z
      .union([z.strictObject({ input: z.unknown(), ...approval }), repeat.extend(approval)])
      .parse(raw)
    return background(input)
  }
  const { id } = z.strictObject({ id: z.uuidv4() }).parse(raw)
  if (path === "/api/verify/stop") return requestStop(id)
  if (path === "/api/verify/remove") return forget(id)
  throw new InputError("Unknown verification operation.")
}
