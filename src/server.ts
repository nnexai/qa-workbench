import { emulatorHost } from "./android/emulator/profile.ts"
import { registerService } from "./live.ts"
import { gzipSync } from "node:zlib"
import { activeVerification } from "./verify/records.ts"
import { DuplicateField, parseJson } from "./request-json.ts"
import { workGet, workPost } from "./work/http.ts"
import { hasProjects } from "./work/projects.ts"
import { verificationGet, verificationPost } from "./verify/http.ts"
import { stabilityApi } from "./stability/http.ts"
import { editorGet, editorPost } from "./android/editor.ts"
import { discoveryApi } from "./android/discovery-api.ts"
import { apkImporter } from "./android/apk-import.ts"
import { cleanupGet, cleanupPost } from "./android/cleanup-http.ts"
import { doctorApi } from "./android/doctor-http.ts"
import { firstCheckPost } from "./first-check.ts"
import { promoteAndVerify } from "./promote-verify.ts"
import { reusePost } from "./reuse.ts"
import { openapiBody, openapiPost } from "./openapi-http.ts"
import { readinessGet, readinessPost } from "./readiness.ts"
import { supervise } from "./work/dispatch.ts"
import { SkillSetupRequest } from "./skills.ts"
import { catalog, setModels } from "./workspace.ts"
import { addJourney, newEnvironment, permissions } from "./environment-setup.ts"
import { editSkill } from "./skill-setup.ts"
import { createServer, type IncomingMessage, type ServerResponse } from "node:http"
import { once } from "node:events"
import { createHash, randomUUID } from "node:crypto"
import { lstatSync, readFileSync } from "node:fs"
import { join } from "node:path"
import { build } from "esbuild"
import { withSummary } from "./reporter.ts"
import { removeEntry, saveData } from "./setup.ts"
import { addSiteSource, removeSource } from "./source-setup.ts"
import { contractBinding, observeContract } from "./contract.ts"
import { measureStrength, planStrength } from "./api-strength.ts"
import { labView, startReview, cancelReview, reviewPacket } from "./lab.ts"
import { rateLab, resolveLab } from "./lab-store.ts"
import { evaluationHint, labSummary } from "./lab-summary.ts"
import { SignIn } from "./sign-in.ts"
import { saveLogin } from "./credential-setup.ts"
import { z } from "zod"
import { aggregate } from "./metrics.ts"
import {
  collections,
  editCollection,
  selection,
  storeTest,
  forgetTest,
  getCollection,
} from "./collections.ts"
import { hasCase, config, getRun, init, loadCase, root, runPath } from "./local.ts"
import { InputError, explain, key, type Plan } from "./model.ts"
import { frozen, parse, plan, resolvePlan, revision } from "./plan.ts"
import { readScratch, scratchFiles, preparedFiles } from "./scratch.ts"
import { hasPi } from "./pi.ts"
import { localUsage } from "./meter.ts"
import { changeSummary } from "./insights.ts"
import { Preparations } from "./preparation.ts"
import { visualJob } from "./visual-job.ts"
import { planJourney, readPage, type Edit } from "./journey-run.ts"
import { findLists } from "./page-api-finder.ts"
import { beginBatch, previewBatch } from "./batch.ts"
import { editMarker, getMarker } from "./marker.ts"
import { cancel, changes, history, removeRun, replay, start, promote } from "./run.ts"
import { allowOrigin, pendingOrigin } from "./redirect.ts"
import { report } from "./report.ts"
import { checkPlan, checkRequest } from "./verify-as.ts"
import { follow, followup, originalRun } from "./verify-intent.ts"
import { handoff, withScreenshots } from "./handoff.ts"
import {
  collectionHandoff,
  exportArchive,
  exportMarkdown,
  savedTestsHandoff,
  type ExportReport,
} from "./collection-handoff.ts"

async function body(req: IncomingMessage, limit = 65536): Promise<unknown> {
  const chunks: Buffer[] = []
  let size = 0
  for await (const chunk of req) {
    size += chunk.length
    if (size > limit) throw new InputError("Request too large.")
    chunks.push(chunk)
  }
  try {
    return parseJson(Buffer.concat(chunks).toString("utf8"))
  } catch (e) {
    if (e instanceof DuplicateField) throw new InputError(e.message)
    throw e
  }
}
function attachment(
  res: ServerResponse,
  b: ExportReport,
  asset: string,
  filename: string,
  snapshot: string | null,
) {
  const hash = createHash("sha256").update(JSON.stringify(b)).digest("hex")
  if (snapshot !== null && snapshot !== hash)
    return json(res, { error: "The results changed. Reopen the export to review them." }, 409)
  const isZip = asset.endsWith(".zip")
  const bytes = isZip
    ? exportArchive(b, asset === "evidence.zip")
    : asset === "brief.md"
      ? exportMarkdown(b)
      : JSON.stringify(b, null, 2) + "\n"
  res.setHeader("X-QA-Snapshot", hash)
  res.setHeader("Content-Disposition", `attachment; filename="qa-${filename}-${asset}"`)
  res.setHeader(
    "Content-Type",
    isZip ? "application/zip" : asset === "brief.md" ? "text/markdown; charset=utf-8" : "application/json",
  )
  res.end(bytes)
}

// A client must explicitly offer gzip. Keep the uncompressed representation
// for clients that disable it or don't declare any supported encodings.
function acceptsGzip(header = "") {
  return header.split(",").some((coding) => {
    const match = /^\s*gzip\s*(?:;\s*q\s*=\s*(0(?:\.\d{0,3})?|1(?:\.0{0,3})?))?\s*$/i.exec(coding)
    return !!match && Number(match[1] ?? 1) > 0
  })
}

function json(res: ServerResponse, data: unknown, status = 200) {
  res.writeHead(status, { "Content-Type": "application/json; charset=utf-8" })
  res.end(JSON.stringify(data))
}
/** The body is always built, so a 304 is as current as a full response. */
function jsonIfChanged(req: IncomingMessage, res: ServerResponse, data: unknown) {
  const text = JSON.stringify(data)
  const tag = `"${createHash("sha256").update(text).digest("base64")}"`
  res.setHeader("ETag", tag)
  if (req.headers["if-none-match"] === tag) {
    res.writeHead(304)
    res.end()
    return
  }
  res.writeHead(200, { "Content-Type": "application/json; charset=utf-8" })
  res.end(text)
}

type Pending = {
  plan: Plan
  previous?: string
  saved?: string
  reviewVersion?: string
  /** An edited journey can replace only the version its author opened. */
  edit?: Edit
  expires: number
  collections?: string[]
  /** Save the finished run under this name and replay it once. */
  verifyAs?: string
}
export function checkedPort(port: number) {
  if (!Number.isInteger(port) || port < 0 || port > 65535) throw new InputError("Invalid port.")
  return port
}

export async function serve(port: number, signIn = new SignIn()) {
  checkedPort(port)
  init()
  const apiKey = randomUUID(),
    pi = hasPi()
  const reviews = new Set<ReturnType<typeof startReview>>()
  const files = await build({
    entryPoints: [join(root, "web/main.tsx")],
    bundle: true,
    format: "esm",
    write: false,
    jsx: "automatic",
    jsxImportSource: "preact",
    minify: true,
    target: "es2022",
    logLevel: "silent",
  })
  const assets: Record<string, [string, string | Uint8Array]> = {
    "/": [
      "text/html; charset=utf-8",
      readFileSync(join(root, "web/index.html"), "utf8").replace("__KEY__", apiKey),
    ],
    "/app.js": ["text/javascript; charset=utf-8", files.outputFiles[0]!.contents],
    "/app.css": ["text/css; charset=utf-8", ["app", "projects", "intake", "verify", "api-test", "phone-editor", "android", "deployment-history", "phone-diff", "suite", "journey", "first-check", "readiness", "page-api", "stability", "api-strength", "runs", "reuse", "navigation", "saved"]
      .map((name) => readFileSync(join(root, "web/" + name + ".css"), "utf8")).join("\n")],
    "/mark.svg": ["image/svg+xml", readFileSync(join(root, "web/mark.svg"))],
  }
  // Compress only the static bundles. The HTML has a per-server key and
  // dynamic responses can contain private workspace data.
  const bundles = new Map<string, Buffer>()
  const previews = new Map<string, Pending>()
  const stability = stabilityApi()
  const discovery = discoveryApi()
  const setup = doctorApi()
  // Off unless the owner of this installation opts in when starting it.
  const importer = process.env.QA_WORKBENCH_APK_IMPORT === "1" ? apkImporter(discovery) : undefined
  let url = ""
  let current: ReturnType<typeof start> | undefined
  let batch: Awaited<ReturnType<typeof beginBatch>> | undefined
  function expire() {
    for (const [token, item] of previews)
      if (item.expires < Date.now()) {
        previews.delete(token)
        preparations.consumed(token)
      }
  }
  function remember(p: Plan, metadata: Omit<Pending, "plan" | "expires"> = {}) {
    expire()
    if (previews.size >= 120) {
      const oldest = previews.keys().next().value!
      previews.delete(oldest)
      preparations.consumed(oldest)
    }
    const token = randomUUID()
    previews.set(token, { plan: p, ...metadata, expires: Date.now() + 900000 })
    return token
  }
  // Saving and replaying a run belongs to the server. No page can start,
  // repeat or lose it.
  const closing = new AbortController()
  const followups = new Set<Promise<void>>()
  function launch(task: ReturnType<typeof start>, verifyAs?: string) {
    current = task
    void task.done
      .catch(() => console.error("Could not finalize run. Check disk access."))
      .finally(() => {
        if (task === current) current = undefined
      })
    if (verifyAs) {
      const work = follow(task, verifyAs, closing.signal)
      followups.add(work)
      void work.finally(() => followups.delete(work))
    }
    return task.id
  }
  const preparations: Preparations = new Preparations(
    (p, ids, verifyAs) => remember(p, { collections: ids, verifyAs }),
    (p, ids, verifyAs) => launch(start(p, { collections: ids }), verifyAs),
  )
  const server = createServer((req, res) => {
    res.setHeader("Cache-Control", "no-store")
    res.setHeader("X-Content-Type-Options", "nosniff")
    res.setHeader("X-Frame-Options", "DENY")
    res.setHeader("Cross-Origin-Resource-Policy", "same-origin")
    res.setHeader("Referrer-Policy", "no-referrer")
    res.setHeader(
      "Content-Security-Policy",
      "default-src 'self'; connect-src 'self'; img-src 'self' data:; style-src 'self' 'unsafe-inline'; frame-ancestors 'none'; base-uri 'none'; object-src 'none'; form-action 'none'",
    )
    void handle(req, res).catch((e) => {
      if (!res.headersSent)
        json(res, { error: explain(e), setup: e instanceof SkillSetupRequest ? e.setup : undefined }, 400)
      else res.end()
    })
  })
  async function handle(req: IncomingMessage, res: ServerResponse) {
    if (req.headers.host !== new URL(url).host || (req.headers.origin && req.headers.origin !== url))
      return json(res, { error: "Local requests only." }, 403)
    const path = new URL(req.url || "/", url).pathname
    if (req.method === "GET" && Object.hasOwn(assets, path)) {
      const [type, data] = assets[path]!
      if (path === "/app.js" || path === "/app.css") {
        res.setHeader("Vary", "Accept-Encoding")
        if (acceptsGzip(req.headers["accept-encoding"])) {
          const compressed = bundles.get(path) ?? gzipSync(data, { level: 4 })
          bundles.set(path, compressed)
          res.writeHead(200, { "Content-Type": type, "Content-Encoding": "gzip" })
          res.end(compressed)
          return
        }
      }
      res.writeHead(200, { "Content-Type": type })
      res.end(data)
      return
    }
    const header = req.headers["x-qa-key"] === apiKey
    if (!header && !(req.method === "GET" && req.headers["sec-fetch-site"] === "same-origin"))
      return json(res, { error: "Refresh the local app." }, 403)
    if (req.method === "GET") {
      if (path === "/api/android") {
        const { androidList } = await import("./android/registry.ts")
        return json(res, { ...androidList(), host: emulatorHost() })
      }
      if (path === "/api/android/apps") {
        const { androidApps } = await import("./android/apps.ts")
        return json(res, { ...androidApps(), host: emulatorHost(), ...(importer && { apkImport: true }) })
      }
      if (path === "/api/android/cleanup" || path.startsWith("/api/android/cleanup/"))
        return json(res, cleanupGet(path))
      if (path === "/api/android/editor" || path.startsWith("/api/android/editor/"))
        return json(res, editorGet(path))
      if (path.startsWith("/api/readiness/")) return json(res, await readinessGet(path))
      if (path === "/api/verify" || path.startsWith("/api/verify/")) return await verificationGet(path, res)
      if (path.startsWith("/api/stability/")) return await stability.get(path, res)
      if (path === "/api/work" || path.startsWith("/api/work/"))
        return workGet(path, res, (data) => jsonIfChanged(req, res, data))
      if (path === "/api/usage") return json(res, localUsage(Date.now() - 30 * 86_400_000))
      if (path === "/api/lab") {
        const filter = new URL(req.url!, url).searchParams.get("collection")
        const ids = filter === null ? undefined : new Set(getCollection(filter).runs)
        return json(res, labSummary(history().filter((r) => !ids || ids.has(r.id))))
      }
      const preparing = path.match(/^\/api\/preparations\/([0-9a-f-]+)$/)
      if (preparing) return json(res, preparations.get(preparing[1]!))
      const download = path.match(
        /^\/api\/collections\/([a-z0-9-]+)\/(saved\/)?(brief\.md|findings\.json|handoff\.zip|evidence\.zip)$/,
      )
      const snapshot = new URL(req.url!, url).searchParams.get("snapshot")
      if (download) {
        const group = getCollection(download[1]!)
        const saved = !!download[2]
        const b = saved ? savedTestsHandoff(group) : collectionHandoff(group, history())
        return attachment(res, b, download[3]!, saved ? "saved-tests" : "collection", snapshot)
      }
      const stats = path.match(/^\/api\/collections\/([a-z0-9-]+)\/metrics\.json$/)
      if (stats) {
        const group = getCollection(stats[1]!)
        const ids = new Set(group.runs)
        const recent = history()
          .filter((r) => r.ended && ids.has(r.id))
          .slice(0, 30)
        return json(res, aggregate(recent.map((r) => getRun(r.id)), recent))
      }
      if (path === "/api/catalog")
        return jsonIfChanged(req, res, {
          ...catalog(preparations.planning, pi),
          localProjects: hasProjects(),
          checking: activeVerification(),
          // A tab opened before a restart can still read same-origin data,
          // but cannot submit. Tell it early, without disclosing the new key.
          restarted: !header && req.headers["x-qa-key"] ? true : undefined,
        })
      if (path === "/api/state") {
        expire()
        return json(res, {
          catalog: catalog(preparations.planning, pi),
          sessions: preparations.sessions,
          signIn: signIn.status,
          reviews: Array.from(reviews, ({ id, review }) => ({ id, review })),
          batch: batch?.id,
          previews: Array.from(previews, ([token, { expires, plan, saved, previous }]) => ({
            token,
            expires,
            target: plan.target,
            saved,
            previous,
          })),
        })
      }
      const pending = path.match(/^\/api\/previews\/([0-9a-f-]+)$/)
      if (pending) {
        expire()
        const token = pending[1]!
        const view = previews.get(token)
        if (!view) throw new InputError("The plan expired or was already used. Preview it again.")
        const { plan, expires, previous, saved, reviewVersion, collections, verifyAs } = view
        return json(res, {
          token,
          plan,
          expires,
          previous,
          saved,
          collections,
          update: reviewVersion ? saved : undefined,
          verifyAs,
        })
      }
      const replayed = path.match(/^\/api\/original-run\/([0-9a-f-]+)$/)
      if (replayed) return json(res, originalRun(replayed[1]!) ?? null)
      const match = path.match(/^\/api\/runs\/([0-9a-f-]+)(?:\/([a-z0-9.-]+))?$/)
      if (!match) return json(res, { error: "Unknown resource." }, 404)
      const [, id, asset] = match
      if (asset === "lab") return json(res, labView(id!))
      if (asset === "lab-evidence") return json(res, reviewPacket(id!))
      const run = getRun(id!)
      if (asset === "evaluation-status") return json(res, evaluationHint(run))
      if (!asset) return json(res, withScreenshots(withSummary(run)))
      if (asset === "verify-as") return json(res, (await followup(run)) ?? null)
      if (asset === "comparison") return json(res, changeSummary(run) ?? null)
      if (asset === "visual" || asset === "differences.png") {
        const params = new URL(req.url!, url).searchParams
        const before = z.uuidv4().parse(params.get("before"))
        const overlay =
          asset === "differences.png" ? z.string().min(1).max(400).parse(params.get("check")) : undefined
        const controller = new AbortController()
        res.once("close", () => controller.abort())
        const result = await visualJob(before, id!, controller.signal, overlay)
        if (result instanceof Uint8Array) {
          res.setHeader("Content-Type", "image/png")
          res.end(result)
          return
        }
        return json(res, result)
      }
      if (asset === "scratch") {
        const name = new URL(req.url!, url).searchParams.get("name")
        return json(res, name ? { name, content: readScratch(id!, name) } : scratchFiles(id!))
      }
      if (asset === "pending") return json(res, { origin: pendingOrigin(id!)?.origin })
      if (asset === "events") {
        const controller = new AbortController()
        res.on("close", () => controller.abort())
        res.writeHead(200, { "Content-Type": "text/event-stream", Connection: "keep-alive" })
        const hashes = {}
        for await (const snapshot of changes(id!, controller.signal)) {
          res.write("data: " + JSON.stringify(withScreenshots(snapshot, hashes)) + "\n\n")
        }
        res.end()
        return
      }
      if (["brief.md", "findings.json", "handoff.zip", "evidence.zip"].includes(asset))
        return attachment(res, handoff(run), asset, id!.slice(0, 8), snapshot)
      if (asset === "report.html" || asset === "result.json") {
        const html = asset === "report.html"
        res.setHeader(
          "Content-Disposition",
          `attachment; filename="qa-${id!.slice(0, 8)}.${html ? "html" : "json"}"`,
        )
        res.setHeader("Content-Type", html ? "text/html; charset=utf-8" : "application/json")
        res.end(html ? report(withSummary(run), getMarker(run.id)?.correction) : JSON.stringify(run, null, 2))
        return
      }
      if (/^shot-\d+\.png$/.test(asset) && run.rows.some((r) => r.evidence === asset)) {
        const file = join(runPath(id!), asset)
        if (!lstatSync(file, { throwIfNoEntry: false })?.isFile())
          return json(res, { error: "Screenshot no longer available." }, 404)
        res.setHeader("Content-Type", "image/png")
        res.end(readFileSync(file))
        return
      }
      return json(res, { error: "Unknown file." }, 404)
    }
    const upload = importer && path.startsWith("/api/android/import/")
    if (
      req.method !== "POST" ||
      req.headers.origin !== url ||
      !header ||
      !req.headers["content-type"]?.startsWith(upload ? "application/octet-stream" : "application/json")
    )
      return json(res, { error: "Invalid local request." }, 403)
    if (upload) {
      const request = new AbortController()
      res.once("close", () => {
        if (!res.writableEnded) request.abort()
      })
      return json(res, await importer.post(path, req, request.signal))
    }
    // A verification file can hold several briefs. Allow its 256 KiB and
    // the small envelope that pins the reviewed selection.
    const verificationInput = path === "/api/verify/plan" || path === "/api/verify/start"
    // A private trial can carry one base64-encoded patch of up to 2 MiB.
    const contractInput = path === "/api/openapi/review" || path === "/api/openapi/save"
    const bodyLimit =
      path === "/api/work/trial" ? 3 * 1024 * 1024 : verificationInput ? 260 * 1024 : contractInput ? openapiBody : undefined
    const raw = await body(req, bodyLimit)
    if (path.startsWith("/api/verify/")) return json(res, await verificationPost(path, raw))
    if (path.startsWith("/api/stability/")) return json(res, await stability.post(path, raw))
    if (path.startsWith("/api/first-check/")) return json(res, await firstCheckPost(path, raw))
    if (path.startsWith("/api/reuse/")) return json(res, await reusePost(path, raw))
    if (contractInput) {
      const request = new AbortController()
      res.once("close", () => {
        if (!res.writableEnded) request.abort()
      })
      return json(res, await openapiPost(path, raw, request.signal))
    }
    // Closing the page does not stop a cleanup that was already submitted.
    if (path === "/api/android/cleanup") return json(res, await cleanupPost(raw))
    if (path === "/api/android/doctor" || path.startsWith("/api/android/editor/") || path.startsWith("/api/android/discovery/")) {
      const request = new AbortController()
      res.once("close", () => {
        if (!res.writableEnded) request.abort()
      })
      if (path === "/api/android/doctor") {
        // A page can ask to see each phase of the sample. Until the first one,
        // a refusal or a result is still an ordinary JSON response.
        const send = (event: object) => {
          if (request.signal.aborted) return
          if (!res.headersSent) res.writeHead(200, { "Content-Type": "text/event-stream" })
          res.write("data: " + JSON.stringify(event) + "\n\n")
        }
        const live = req.headers.accept === "text/event-stream"
        const result = await setup.post(raw, request.signal, live ? (progress) => send({ progress }) : undefined)
        if (!res.headersSent) return json(res, result)
        send({ result })
        res.end()
        return
      }
      const post = path.startsWith("/api/android/discovery/") ? discovery.post : editorPost
      return json(res, await post(path, raw, request.signal))
    }
    if (path.startsWith("/api/readiness/")) {
      const request = new AbortController()
      res.once("close", () => {
        if (!res.writableEnded) request.abort()
      })
      return json(res, await readinessPost(path, raw, request.signal))
    }
    if (path.startsWith("/api/work/")) {
      const request = new AbortController()
      res.once("close", () => {
        if (!res.writableEnded) request.abort()
      })
      return json(res, await workPost(path, raw, request.signal))
    }
    if (path === "/api/page-api/find") {
      const request = new AbortController()
      res.once("close", () => {
        if (!res.writableEnded) request.abort()
      })
      return json(res, await findLists(raw, request.signal))
    }
    if (path === "/api/mark") return json(res, editMarker(raw))
    if (path === "/api/lab/rate") {
      rateLab(raw)
      return json(res, { ok: true })
    }
    if (path === "/api/lab/resolve") {
      resolveLab(raw)
      return json(res, { ok: true })
    }
    if (path === "/api/lab/review") {
      if (!pi) throw new InputError("Install Pi to request an independent review.")
      const task = startReview(raw)
      reviews.add(task)
      void task.done.catch(() => {}).finally(() => reviews.delete(task))
      return json(res, { review: task.review }, 202)
    }
    if (path === "/api/lab/cancel") {
      cancelReview(raw)
      return json(res, { ok: true })
    }
    if (path === "/api/discard") {
      const { token } = z.strictObject({ token: z.uuidv4() }).parse(raw)
      if (!previews.delete(token)) throw new InputError("That preview is no longer available.")
      preparations.consumed(token)
      return json(res, { ok: true })
    }
    if (path === "/api/launch") return json(res, preparations.launch(raw), 202)
    if (path === "/api/stop-planning") {
      const { id } = z.strictObject({ id: z.uuidv4() }).parse(raw)
      const token = await preparations.cancel(id)
      if (token) previews.delete(token)
      return json(res, { ok: true })
    }
    if (path === "/api/collections") return json(res, editCollection(raw))
    if (path === "/api/batch/preview") {
      const { id, revision, remaining } = z
        .strictObject({ id: key, revision: z.uuidv4(), remaining: z.boolean().optional() })
        .parse(raw)
      return json(res, await previewBatch(id, revision, { remaining }))
    }
    if (path === "/api/batch") {
      const fields = {
        id: key,
        revision: z.uuidv4(),
        recheck: z.boolean().optional(),
        remaining: z.boolean().optional(),
        allowModels: z.boolean(),
      }
      const input = z
        .union([
          z.strictObject({
            ...fields,
            tests: z
              .array(
                z.strictObject({ name: key, updated: z.iso.datetime(), previous: z.uuidv4().optional() }),
              )
              .min(1),
          }),
          z.strictObject({ ...fields, all: z.literal(true) }),
        ])
        .parse(raw)
      const task = await beginBatch(input)
      batch = task
      void task.done
        .catch(() => console.error("Could not finalize the batch. Check disk access."))
        .finally(() => {
          if (batch === task) batch = undefined
        })
      return json(res, { id: task.id }, 202)
    }
    if (path === "/api/stop-batch") {
      const { id } = z.strictObject({ id: z.uuidv4() }).parse(raw)
      if (batch?.id === id) batch.stop()
      else {
        const item = collections()
          .find((g) => g.batch?.id === id && !g.batch.ended && !g.batch.error)
          ?.batch?.items.find((i) => i.verdict === "running")
        if (!item?.run) throw new InputError("That batch is no longer active.")
        cancel(item.run)
      }
      return json(res, { ok: true })
    }
    if (path === "/api/journey/plan" || path === "/api/journey/read") {
      const request = new AbortController()
      res.once("close", () => {
        if (!res.writableEnded) request.abort()
      })
      if (path === "/api/journey/read") return json(res, await readPage(raw, request.signal))
      const { plan: p, edit } = await planJourney(raw, request.signal)
      return json(res, { token: remember(p, { edit }), plan: p })
    }
    if (path === "/api/plan") {
      const input = z
        .strictObject({
          input: z.unknown().optional(),
          values: z.unknown().optional(),
          survey: z.boolean().optional(),
          allowCommit: z.boolean().optional(),
          previous: z.string().optional(),
          saved: key.optional(),
          verifyAs: key.optional(),
        })
        .parse(raw)
      if ([input.input !== undefined, !!input.previous, !!input.saved].filter(Boolean).length !== 1)
        throw new InputError("Choose one test source.")
      if (input.values !== undefined && input.input === undefined)
        throw new InputError("One-run data needs a new request.")
      const { verifyAs } = input
      if (verifyAs && input.input === undefined) throw new InputError("Save and verify needs a new request.")
      const request = verifyAs
        ? checkRequest(parse(input.input), verifyAs, input.values, input.allowCommit)
        : input.input
      const saved = input.saved ? loadCase(input.saved) : undefined
      const controller = new AbortController()
      res.once("close", () => controller.abort())
      let p: Plan
      if (input.previous) {
        const original = getRun(input.previous).plan
        try {
          p = replay(input.previous)
        } catch (error) {
          if (!(error instanceof InputError) || !error.message.includes("changed")) throw error
          p = await plan(frozen(original), config(), controller.signal, {
            allowCommit: original.effect === "commit",
          })
          p.warnings.unshift(
            "The environment or recipe has changed. This is a new plan for the original checks. Review the destination, steps and permissions.",
          )
        }
      } else
        p = await plan(saved?.request ?? request, config(), controller.signal, {
          values: input.values,
          survey: input.survey,
          prepared: saved?.prepared,
          allowCommit: saved ? saved.requiresCommit : input.allowCommit,
        })
      if (controller.signal.aborted) return
      const review = saved && p.revision !== saved.revision ? saved : undefined
      if (review)
        p.warnings.unshift("This environment has changed since the test was saved. Review the new plan.")
      return json(res, {
        token: remember(p, {
          previous: input.previous,
          saved: input.saved,
          reviewVersion: review?.updated,
          verifyAs,
        }),
        plan: p,
        update: review?.name,
        verifyAs,
      })
    }
    if (path === "/api/contract/binding") return json(res, contractBinding(raw))
    if (path === "/api/contract/suggest") {
      const controller = new AbortController()
      res.once("close", () => controller.abort())
      return json(res, await observeContract(raw, controller.signal))
    }
    if (path === "/api/api-strength/plan") return json(res, await planStrength(raw))
    if (path === "/api/api-strength/measure") {
      const controller = new AbortController()
      res.once("close", () => controller.abort())
      return json(res, await measureStrength(raw, controller.signal))
    }
    if (path === "/api/start" || path === "/api/save") {
      const {
        token,
        allowCommit,
        allowSimulation,
        name,
        overwrite,
        fresh,
        collections: ids,
        verifyAs: kept,
      } = z
        .strictObject({
          token: z.string().uuid(),
          allowCommit: z.boolean().optional(),
          allowSimulation: z.boolean().optional(),
          fresh: z.boolean().optional(),
          name: key.optional(),
          overwrite: z.boolean().optional(),
          collections: selection.optional(),
          // A held request to save and verify can only be dropped explicitly.
          verifyAs: z.literal(false).optional(),
        })
        .parse(raw)
      const preview = previews.get(token)
      if (!preview || preview.expires < Date.now())
        throw new InputError("The plan expired or was already used. Preview it again.")
      if (path === "/api/save") {
        if (!name) throw new InputError("Name your saved test.")
        const p = preview.plan
        if (p.revision !== revision(resolvePlan(p), p.checks, p))
          throw new InputError("The setup changed. Preview the saved test again.")
        if (overwrite) {
          if (preview.edit ? name !== preview.edit.name : !preview.reviewVersion || name !== preview.saved)
            throw new InputError("Open the saved test to review its changed setup before updating it.")
          if (p.coverageGaps.length)
            throw new InputError(
              "The setup changed or a required check is missing. Preview the saved test again.",
            )
        }
        if (!overwrite && hasCase(name))
          throw new InputError("That test name already exists. Choose another.")
        const saved = storeTest(
          [
            name,
            frozen(preview.plan),
            preview.plan.revision,
            preparedFiles(preview.plan),
            preview.plan.effect === "commit",
          ],
          ids ?? preview.collections,
          preview.previous ? { run: preview.previous } : preview.saved ? { test: preview.saved } : undefined,
          overwrite ? (preview.edit?.updated ?? preview.reviewVersion) : null,
        )
        preview.edit = undefined
        preview.saved = saved.name
        preview.collections = ids ?? preview.collections
        preview.reviewVersion = undefined
        return json(res, { name: saved.name, updated: saved.updated })
      }
      const verifyAs = kept === false ? undefined : preview.verifyAs
      if (verifyAs) checkPlan(preview.plan, verifyAs)
      const plannedRetest = preview.plan.retestFrom
      if (fresh) delete preview.plan.retestFrom
      try {
        current = start(preview.plan, {
          allowCommit,
          allowSimulation,
          previous: preview.previous,
          saved: preview.saved,
          collections: ids ?? preview.collections,
        })
      } catch (error) {
        if (plannedRetest) preview.plan.retestFrom = plannedRetest
        throw error
      }
      const id = launch(current, verifyAs)
      previews.delete(token)
      preparations.consumed(token, id)
      return json(res, { id }, 202)
    }
    if (path === "/api/cancel" || path === "/api/remove") {
      const { id } = z.strictObject({ id: z.string() }).parse(raw)
      if (path === "/api/cancel") cancel(id)
      else removeRun(id)
      return json(res, { ok: true })
    }
    if (path === "/api/allow-origin") {
      const { id, origin } = z.strictObject({ id: z.string(), origin: z.string() }).parse(raw)
      allowOrigin(id, origin)
      return json(res, { ok: true })
    }
    if (path === "/api/unsave") {
      const { name } = z.strictObject({ name: key }).parse(raw)
      forgetTest(name)
      return json(res, { ok: true })
    }
    if (path === "/api/permissions") return json(res, permissions(raw))
    if (path === "/api/promote") {
      const { id, name, verify, ...options } = z
        .strictObject({
          id: z.uuid(),
          name: key,
          width: z.number().int().positive().optional(),
          accepted: z.array(key).optional(),
          agent: z.boolean().optional(),
          verify: z.literal(true).optional(),
        })
        .parse(raw)
      if (verify) {
        // Leaving the page never starts a replay. One that was accepted keeps
        // its own report, like any other detached verification.
        const request = new AbortController()
        res.once("close", () => {
          if (!res.writableEnded) request.abort()
        })
        const { saved, verification } = await promoteAndVerify(id, name, options, request.signal)
        return json(res, { name: saved.name, verification })
      }
      const saved = await promote(id, name, options)
      return json(res, { name: saved.name })
    }
    if (path === "/api/environments") return json(res, newEnvironment(raw))
    if (path === "/api/journeys") return json(res, addJourney(raw))
    if (path === "/api/skill") return json(res, editSkill(raw))
    if (path === "/api/test-data") return json(res, saveData(raw))
    if (path === "/api/sources") return json(res, addSiteSource(raw))
    if (path === "/api/sources/remove") return json(res, removeSource(raw))
    if (path === "/api/test-setup/remove") return json(res, removeEntry(raw))
    if (path === "/api/sign-in/open") return json(res, await signIn.open(raw))
    if (path === "/api/sign-in/credentials") return json(res, await saveLogin(raw))
    if (path === "/api/sign-in/save") return json(res, await signIn.save(raw))
    if (path === "/api/sign-in/cancel") {
      const { id } = z.strictObject({ id: z.uuidv4() }).parse(raw)
      await signIn.cancel(id)
      return json(res, { ok: true })
    }
    if (path === "/api/models") return json(res, setModels(raw))
    json(res, { error: "Unknown operation." }, 404)
  }
  server.listen(port, "127.0.0.1")
  await once(server, "listening")
  const bound = server.address()
  if (!bound || typeof bound === "string") throw new InputError("Could not bind the local interface.")
  url = "http://127.0.0.1:" + bound.port
  let unregister: () => void
  try {
    unregister = registerService(bound.port, apiKey)
  } catch (e) {
    server.close()
    throw e
  }
  // Previously submitted work belongs to the queue. Closing this UI does
  // not cancel it, and interrupted attempts are never silently repeated.
  const stopSupervising = supervise()
  return {
    url,
    async close() {
      stopSupervising()
      closing.abort()
      const group = batch
      unregister()
      server.close()
      server.closeAllConnections()
      for (const task of reviews) task.stop()
      await Promise.allSettled([...reviews].map((task) => task.done))
      await signIn.close()
      await preparations.close()
      await stability.close()
      await discovery.close()
      await setup.close()
      await importer?.close()
      if (group) {
        group.stop()
        await group.done.catch(() => {})
      }
      // Planning may have started this run while the steps above were closing.
      const task = current
      if (task) {
        task.stop()
        await task.done.catch(() => {})
      }
      // Let a save that already began record its outcome. A replay that was
      // accepted keeps its own report, like any other verification.
      await Promise.all(followups)
    },
  }
}
