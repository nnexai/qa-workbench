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
import { labView, startReview, cancelReview, reviewPacket } from "./lab.ts"
import { rateLab } from "./lab-store.ts"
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
import { hasCase, config, getRun, init, loadCase, root, runPath, saveConfig } from "./local.ts"
import {
  InputError,
  explain,
  httpUrl,
  key,
  modelsSchema,
  roleSchema,
  profileSchema,
  recipeSchema,
  widths,
  type Catalog,
  type Plan,
} from "./model.ts"
import { environments, frozen, plan, resolve, revision, sampleRequest } from "./plan.ts"
import { readScratch, runtimes, scratchFiles, preparedFiles } from "./scratch.ts"
import { hasPi, piDefault } from "./pi.ts"
import { localUsage } from "./meter.ts"
import { changeSummary } from "./insights.ts"
import { Preparations } from "./preparation.ts"
import { visualJob } from "./visual-job.ts"
import { beginBatch, previewBatch } from "./batch.ts"
import { caseHistory } from "./case-history.ts"
import { editMarker, getMarker } from "./marker.ts"
import { active, cancel, changes, history, removeRun, replay, start, promote } from "./run.ts"
import { allowOrigin, pendingOrigin } from "./redirect.ts"
import { report } from "./report.ts"
import { handoff, withScreenshots } from "./handoff.ts"
import { collectionHandoff, exportArchive, exportMarkdown, type ExportReport } from "./collection-handoff.ts"

const envDraft = z.strictObject({
  name: key,
  url: httpUrl,
  description: z.string().max(200).optional(),
  widths: widths.optional(),
  locale: z.string().optional(),
  timezone: z.string().optional(),
  ready: z.string().optional(),
  allowModels: z.boolean().optional(),
  allowScripts: z.boolean().optional(),
  resources: z
    .array(
      httpUrl.refine(
        (s) => URL.canParse(s) && new URL(s).origin === s,
        "Enter an exact resource origin without a path or trailing slash.",
      ),
    )
    .max(12)
    .optional(),
  readPaths: profileSchema.shape.readPaths,
  agentWritePaths: profileSchema.shape.agentWritePaths,
  agentCommitPaths: profileSchema.shape.agentCommitPaths,
  commitOrigins: profileSchema.shape.commitOrigins,
  screenshots: z.boolean().optional(),
})
function newEnvironment(raw: unknown) {
  const { name, ...input } = envDraft.parse(raw)
  const c = config()
  if (environments(c).some((e) => e.name === name)) throw new InputError("That name is already in use.")
  const env = profileSchema.parse(input)
  try {
    new Intl.DateTimeFormat(env.locale, { timeZone: env.timezone }).format()
  } catch {
    throw new InputError("Check the locale and time zone.")
  }
  c.environments[name] = env
  saveConfig(c)
  return { name }
}
function permissions(raw: unknown) {
  const { name, ...updates } = envDraft
    .pick({
      name: true,
      allowModels: true,
      allowScripts: true,
      resources: true,
      readPaths: true,
      agentWritePaths: true,
      agentCommitPaths: true,
      commitOrigins: true,
      screenshots: true,
    })
    .parse(raw)
  const c = config()
  if (!Object.hasOwn(c.environments, name)) throw new InputError("Choose a local environment.")
  c.environments[name] = profileSchema.parse({ ...c.environments[name], ...updates })
  saveConfig(c)
  return { name }
}
function addJourney(raw: unknown) {
  const { target, name, journey } = z
    .strictObject({ target: key, name: key, journey: recipeSchema })
    .parse(raw)
  const c = config()
  const profile = c.environments[target]
  if (!profile) throw new InputError("Choose a local environment.")
  if (journey.module || !journey.steps)
    throw new InputError("Use a list of steps in the web app. Register trusted modules on disk.")
  if (name in profile.recipes) throw new InputError("That journey already exists.")
  profile.recipes[name] = journey
  environments(c)
  saveConfig(c)
  return { name }
}
async function body(req: IncomingMessage): Promise<unknown> {
  const chunks: Buffer[] = []
  let size = 0
  for await (const chunk of req) {
    size += chunk.length
    if (size > 65536) throw new InputError("Request too large.")
    chunks.push(chunk)
  }
  return JSON.parse(Buffer.concat(chunks).toString("utf8"))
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

function json(res: ServerResponse, data: unknown, status = 200) {
  res.writeHead(status, { "Content-Type": "application/json; charset=utf-8" })
  res.end(JSON.stringify(data))
}

type Pending = { plan: Plan; previous?: string; saved?: string; reviewVersion?: string; expires: number }
export async function serve(port: number, signIn = new SignIn()) {
  if (!Number.isInteger(port) || port < 0 || port > 65535) throw new InputError("Invalid port.")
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
    "/app.css": ["text/css; charset=utf-8", readFileSync(join(root, "web/app.css"))],
    "/mark.svg": ["image/svg+xml", readFileSync(join(root, "web/mark.svg"))],
  }
  const previews = new Map<string, Pending>()
  let url = ""
  let current: ReturnType<typeof start> | undefined
  let batch: Awaited<ReturnType<typeof beginBatch>> | undefined
  function remember(p: Plan, previous?: string, saved?: string, reviewVersion?: string) {
    for (const [token, item] of previews)
      if (item.expires < Date.now()) {
        previews.delete(token)
        preparations.consumed(token)
      }
    if (previews.size >= 120) {
      const oldest = previews.keys().next().value!
      previews.delete(oldest)
      preparations.consumed(oldest)
    }
    const token = randomUUID()
    previews.set(token, { plan: p, previous, saved, reviewVersion, expires: Date.now() + 900000 })
    return token
  }
  function launch(task: ReturnType<typeof start>) {
    current = task
    void task.done
      .catch(() => console.error("Could not finalize run. Check disk access."))
      .finally(() => {
        if (task === current) current = undefined
      })
    return task.id
  }
  const preparations: Preparations = new Preparations(remember, (p, ids) =>
    launch(start(p, { collections: ids })),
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
      if (!res.headersSent) json(res, { error: explain(e) }, 400)
      else res.end()
    })
  })
  async function handle(req: IncomingMessage, res: ServerResponse) {
    if (req.headers.host !== new URL(url).host || (req.headers.origin && req.headers.origin !== url))
      return json(res, { error: "Local requests only." }, 403)
    const path = new URL(req.url || "/", url).pathname
    if (req.method === "GET" && Object.hasOwn(assets, path)) {
      const [type, data] = assets[path]!
      res.writeHead(200, { "Content-Type": type })
      res.end(data)
      return
    }
    const header = req.headers["x-qa-key"] === apiKey
    if (!header && !(req.method === "GET" && req.headers["sec-fetch-site"] === "same-origin"))
      return json(res, { error: "Refresh the local app." }, 403)
    if (req.method === "GET") {
      if (path === "/api/usage") return json(res, localUsage(Date.now() - 30 * 86_400_000))
      if (path === "/api/lab") {
        const filter = new URL(req.url!, url).searchParams.get("collection")
        const ids = filter === null ? undefined : new Set(getCollection(filter).runs)
        return json(res, labSummary(history().filter((r) => !ids || ids.has(r.id))))
      }
      const preparing = path.match(/^\/api\/preparations\/([0-9a-f-]+)$/)
      if (preparing) return json(res, preparations.get(preparing[1]!))
      const download = path.match(
        /^\/api\/collections\/([a-z0-9-]+)\/(brief\.md|findings\.json|handoff\.zip|evidence\.zip)$/,
      )
      const snapshot = new URL(req.url!, url).searchParams.get("snapshot")
      if (download) {
        const b = collectionHandoff(getCollection(download[1]!), history())
        return attachment(res, b, download[2]!, "collection", snapshot)
      }
      const stats = path.match(/^\/api\/collections\/([a-z0-9-]+)\/metrics\.json$/)
      if (stats) {
        const group = getCollection(stats[1]!)
        const ids = new Set(group.runs)
        const recent = history()
          .filter((r) => r.ended && ids.has(r.id))
          .slice(0, 30)
        return json(res, aggregate(recent.map((r) => getRun(r.id))))
      }
      if (path === "/api/catalog") {
        const c = config()
        const runs = history()
        const saved = caseHistory(runs)
        const piModel = pi ? piDefault() : undefined
        const data: Catalog = {
          environments: environments(c),
          cases: saved.cases,
          unavailableCases: saved.unavailable,
          collections: collections().map((group) => ({ ...group, status: saved.status(group) })),
          planning: preparations.planning,
          runs,
          active: active(),
          models: c.models,
          pi,
          runtimes: runtimes(),
          defaultModel: pi ? (c.runnerModel ?? piModel) : undefined,
          runnerModel: c.runnerModel,
          piModel,
          exampleRequest: sampleRequest,
        }
        return json(res, data)
      }
      const match = path.match(/^\/api\/runs\/([0-9a-f-]+)(?:\/([a-z0-9.-]+))?$/)
      if (!match) return json(res, { error: "Unknown resource." }, 404)
      const [, id, asset] = match
      if (asset === "lab") return json(res, labView(id!))
      if (asset === "lab-evidence") return json(res, reviewPacket(id!))
      const run = getRun(id!)
      if (asset === "evaluation-status") return json(res, evaluationHint(run))
      if (!asset) return json(res, withScreenshots(withSummary(run)))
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
    if (
      req.method !== "POST" ||
      req.headers.origin !== url ||
      !header ||
      !req.headers["content-type"]?.startsWith("application/json")
    )
      return json(res, { error: "Invalid local request." }, 403)
    const raw = await body(req)
    if (path === "/api/mark") return json(res, editMarker(raw))
    if (path === "/api/lab/rate") {
      rateLab(raw)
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
    if (path === "/api/launch") return json(res, preparations.launch(raw), 202)
    if (path === "/api/stop-planning") {
      const { id } = z.strictObject({ id: z.uuidv4() }).parse(raw)
      const token = await preparations.cancel(id)
      if (token) previews.delete(token)
      return json(res, { ok: true })
    }
    if (path === "/api/collections") return json(res, editCollection(raw))
    if (path === "/api/batch/preview") {
      const { id, revision } = z.strictObject({ id: key, revision: z.uuidv4() }).parse(raw)
      return json(res, await previewBatch(id, revision))
    }
    if (path === "/api/batch") {
      const input = z
        .strictObject({
          id: key,
          revision: z.uuidv4(),
          tests: z
            .array(z.strictObject({ name: key, updated: z.iso.datetime(), previous: z.uuidv4().optional() }))
            .min(1),
          recheck: z.boolean().optional(),
          allowModels: z.boolean(),
        })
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
    if (path === "/api/plan") {
      const input = z
        .strictObject({
          input: z.unknown().optional(),
          values: z.unknown().optional(),
          survey: z.boolean().optional(),
          allowCommit: z.boolean().optional(),
          previous: z.string().optional(),
          saved: key.optional(),
        })
        .parse(raw)
      if ([input.input !== undefined, !!input.previous, !!input.saved].filter(Boolean).length !== 1)
        throw new InputError("Choose one test source.")
      if (input.values !== undefined && input.input === undefined)
        throw new InputError("One-run data needs a new request.")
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
        p = await plan(saved?.request ?? input.input, config(), controller.signal, {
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
        token: remember(p, input.previous, input.saved, review?.updated),
        plan: p,
        update: review?.name,
      })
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
      } = z
        .strictObject({
          token: z.string().uuid(),
          allowCommit: z.boolean().optional(),
          allowSimulation: z.boolean().optional(),
          fresh: z.boolean().optional(),
          name: key.optional(),
          overwrite: z.boolean().optional(),
          collections: selection.optional(),
        })
        .parse(raw)
      const preview = previews.get(token)
      if (!preview || preview.expires < Date.now())
        throw new InputError("The plan expired or was already used. Preview it again.")
      if (path === "/api/save") {
        if (!name) throw new InputError("Name your saved test.")
        if (overwrite) {
          const p = preview.plan
          if (!preview.reviewVersion || name !== preview.saved)
            throw new InputError("Open the saved test to review its changed setup before updating it.")
          if (p.coverageGaps.length || p.revision !== revision(resolve(p.target), p.checks, p))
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
          ids,
          preview.previous ? { run: preview.previous } : preview.saved ? { test: preview.saved } : undefined,
          overwrite ? preview.reviewVersion : undefined,
        )
        preview.saved = saved.name
        preview.reviewVersion = undefined
        return json(res, { name: saved.name })
      }
      const plannedRetest = preview.plan.retestFrom
      if (fresh) delete preview.plan.retestFrom
      try {
        current = start(preview.plan, {
          allowCommit,
          allowSimulation,
          previous: preview.previous,
          saved: preview.saved,
          collections: ids,
        })
      } catch (error) {
        if (plannedRetest) preview.plan.retestFrom = plannedRetest
        throw error
      }
      const id = launch(current)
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
      const { id, name, ...options } = z
        .strictObject({
          id: z.uuid(),
          name: key,
          width: z.number().int().positive().optional(),
          accepted: z.array(key).optional(),
          agent: z.boolean().optional(),
        })
        .parse(raw)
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
    if (path === "/api/models") {
      const c = config()
      if (raw && typeof raw === "object" && "models" in raw) {
        const settings = z
          .strictObject({
            models: modelsSchema,
            runnerModel: roleSchema.shape.model.nullable(),
          })
          .parse(raw)
        c.runnerModel = settings.runnerModel ?? undefined
        c.models = settings.models
      } else c.models = modelsSchema.parse(raw)
      saveConfig(c)
      return json(res, c.models)
    }
    json(res, { error: "Unknown operation." }, 404)
  }
  server.listen(port, "127.0.0.1")
  await once(server, "listening")
  const bound = server.address()
  if (!bound || typeof bound === "string") throw new InputError("Could not bind the local interface.")
  url = "http://127.0.0.1:" + bound.port
  return {
    url,
    async close() {
      const task = current
      const group = batch
      server.close()
      server.closeAllConnections()
      for (const task of reviews) task.stop()
      await Promise.allSettled([...reviews].map((task) => task.done))
      await signIn.close()
      await preparations.close()
      if (group) {
        group.stop()
        await group.done.catch(() => {})
      }
      if (task) {
        task.stop()
        await task.done.catch(() => {})
      }
    },
  }
}
