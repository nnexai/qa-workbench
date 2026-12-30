import { createHash } from "node:crypto"
import { storeTest } from "./collections.ts"
import { setupKey } from "./data-selection.ts"
import type { Source } from "./evidence-spec.ts"
import { config, configPath, hasCase, loadCase, removeCase, saveConfig, withLocalEdit } from "./local.ts"
import { InputError, key, probeSchema, type Probe, type Profile, type Request } from "./model.ts"
import { readContract, type Contract, type Operation } from "./openapi.ts"
import type { ContractCheck, Note } from "./openapi-schema.ts"
import { frozen, isSample, plan } from "./plan.ts"
import { condition, probes } from "./scopes.ts"

export type ImportOptions = {
  target: string
  basePath?: string
  /** Start of each test name. The environment name by default. */
  prefix?: string
  /** Exact paths from the listing. Omit to list what can be imported. */
  paths?: string[] | "all"
  /** A local file, or a document that was already read with the same base path. */
} & ({ file: string } | { contract: Contract })
type Selected = {
  path: string
  test: string
  source: string
  newSource: boolean
  state: "new" | "saved" | "conflict"
  reason?: string
  checks: string[]
  notes: Note[]
}
export type ImportPreview = {
  format: "qa.openapi.preview/v1"
  environment: string
  origin: string
  document: Pick<Contract, "version" | "sha256">
  basePath?: string
  available: { path: string; checks: number }[]
  skipped: Contract["skipped"]
  otherMethods: number
  notes: string[]
  /** How many more endpoints this website can register. */
  room: number
  selected?: Selected[]
  /** Only present if every selected test can be saved. */
  stamp?: string
}
type Draft = {
  preview: ImportPreview
  profile: string
  sources: Record<string, Source>
  tests: { name: string; request: Request; revision: string }[]
}

const maxSources = 40
const digest = (text: string) => createHash("sha256").update(text).digest("hex")
function site(target: string) {
  const { environments } = config()
  const profile =
    key.safeParse(target).success && !isSample(target) && Object.hasOwn(environments, target)
      ? environments[target]
      : undefined
  if (!profile?.url) throw new InputError("Choose a registered website. See qa env list.")
  return profile
}

// Names depend on the document and never on the selection. A clash or a cut
// name gets a stable suffix so that a later import finds the same test.
function names(operations: Operation[], prefix = "") {
  const short = (path: string) => setupKey(prefix + path, "api")
  const uses = new Map<string, number>()
  for (const { path } of operations) uses.set(short(path), (uses.get(short(path)) ?? 0) + 1)
  return (path: string, distinct = false) => {
    const name = short(path)
    if (!distinct && uses.get(name) === 1 && name.length < 48 && name !== "entry") return name
    return name.slice(0, 41).replace(/-+$/, "") + "-" + digest(path).slice(0, 6)
  }
}

function probe(check: ContractCheck, index: number, source: string): Probe {
  if (check.op === "status" || check.op === "content-type")
    return {
      id: check.op === "status" ? "http-status" : "media-type",
      title: check.op === "status" ? "HTTP status" : "Content type",
      read: { source, ...check },
    }
  const field = (check.path ?? "") + (check.items ? "[]" + (check.items.path ?? "") : "")
  const title = (check.op === "type" ? "JSON type" : "Field exists") + (field ? " · " + field : "")
  return { id: "field-" + (index - 1), title: title.slice(0, 240), read: { source, ...check } }
}

function registerable(existing: Source | undefined, path: string) {
  return existing?.kind === "http" && existing.path === path && existing.format === "json" && !existing.showValues
}

function matches({ name, request, revision }: Draft["tests"][number]) {
  try {
    const saved = loadCase(name)
    return saved.revision === revision && JSON.stringify(saved.request) === JSON.stringify(request)
  } catch {
    return false
  }
}

async function draft(options: ImportOptions): Promise<Draft> {
  const { target, basePath, prefix = target, paths } = options
  const profile = site(target)
  key.parse(prefix)
  const cli = "file" in options
  const contract = cli ? readContract(options.file, basePath) : options.contract
  const current = profile.sources ?? {}
  const { version, sha256, operations, skipped, otherMethods, notes } = contract
  const preview: ImportPreview = {
    format: "qa.openapi.preview/v1",
    environment: target,
    origin: new URL(profile.url).origin,
    document: { version, sha256 },
    ...(basePath && { basePath }),
    available: operations.map(({ path, checks }) => ({ path, checks: checks.length })),
    skipped,
    otherMethods,
    notes,
    room: Math.max(0, maxSources - Object.keys(current).length),
  }
  const result: Draft = { preview, profile: JSON.stringify(profile), sources: {}, tests: [] }
  if (!paths) return result
  for (const path of paths === "all" ? [] : paths) {
    if (operations.some((op) => op.path === path)) continue
    const reason = skipped.find((s) => s.path === path)?.reason
    throw new InputError(
      reason
        ? path + " was skipped. " + reason + "."
        : cli
          ? "A selected path is not in the list of operations to import. Run the command without --paths to see them."
          : "A selected endpoint is no longer in the document. Choose the file again.",
    )
  }
  const chosen = paths === "all" ? operations : operations.filter((op) => paths.includes(op.path))
  if (!chosen.length) throw new InputError("The document has no operations to import.")

  const testName = names(operations, prefix)
  const sourceName = names(operations)
  const rows = chosen.map((op) => {
    const { path } = op
    const found = Object.keys(current).find((name) => registerable(current[name], path))
    let source = found ?? sourceName(path)
    if (!found && Object.hasOwn(current, source)) source = sourceName(path, true)
    const taken = !found && Object.hasOwn(current, source)
    if (!found && !taken)
      result.sources[source] = {
        kind: "http",
        path,
        format: "json",
        title: ("GET " + path).slice(0, 100),
        note: "Added from a local OpenAPI document.",
      }
    return { op, source, taken, newSource: !found, test: testName(path) }
  })
  const added = Object.keys(result.sources).length
  if (added > preview.room)
    throw new InputError(
      "This selection adds " + added + " endpoints. The website has room for " + preview.room +
        (cli ? ". Choose fewer paths with --paths." : ". Choose fewer endpoints."),
    )

  // Plan against the future setup in memory. The ordinary planner checks each
  // request and gives it the revision that the saved test must have later.
  const cfg = config()
  cfg.environments[target] = { ...profile, sources: { ...current, ...result.sources } }
  preview.selected = []
  for (const { op, source, taken, newSource, test } of rows) {
    const list = op.checks.map((check, i) => probeSchema.parse(probe(check, i, source)))
    const row: Selected = {
      path: op.path,
      test,
      source,
      newSource,
      state: "new",
      checks: list.map((p) => condition(p.read)),
      notes: op.notes,
    }
    preview.selected.push(row)
    if (taken) {
      Object.assign(row, { state: "conflict", reason: "Another source uses the name " + source + "." })
      continue
    }
    const p = await plan(
      {
        target,
        goal: "GET " + op.path + " must match the response contract from the imported OpenAPI document.",
        usePi: false,
        environmentData: false,
        probes: list,
      },
      cfg,
    )
    if (
      p.widths.length ||
      p.effect !== "inspect" ||
      p.coverageGaps.length ||
      Object.keys(p.models).length ||
      JSON.stringify(probes(p)) !== JSON.stringify(list)
    )
      throw new InputError("The plan did not match the imported request. Nothing was saved.")
    const request = frozen(p)
    if (!hasCase(test)) {
      result.tests.push({ name: test, request, revision: p.revision })
      continue
    }
    if (matches({ name: test, request, revision: p.revision })) row.state = "saved"
    else Object.assign(row, { state: "conflict", reason: "A different test with this name exists. It stays unchanged." })
  }
  if (preview.selected.every((row) => row.state !== "conflict"))
    preview.stamp = digest(JSON.stringify([preview, result.profile, result.sources, result.tests]))
  return result
}

/** List or preview an import. Reads local files only and saves nothing. */
export async function previewImport(options: ImportOptions) {
  return (await draft(options)).preview
}

/** Save exactly the reviewed selection, or leave the workspace as it was. */
export async function saveImport(options: ImportOptions, expect: string) {
  if (!options.paths) throw new InputError("Choose paths before saving.")
  const { preview, profile, sources, tests } = await draft(options)
  if (!preview.stamp) throw new InputError("The selection has a conflict. Nothing was saved. Preview it again.")
  if (preview.stamp !== expect)
    throw new InputError(
      "The document, the website or the saved tests changed after the preview. Nothing was saved. Preview it again.",
    )
  if (tests.length || Object.keys(sources).length) commit(preview.environment, profile, sources, tests)
  return preview
}

/** Save new tests, and any new sources, together or not at all. Shared with reuse.ts. */
export function commit(
  target: string,
  reviewed: string,
  sources: Draft["sources"],
  tests: Draft["tests"],
  recheck?: () => void,
) {
  // The section below is synchronous. Hold an interrupt until it has finished
  // so that Ctrl+C cannot leave some of the tests behind.
  const signals = ["SIGINT", "SIGTERM", "SIGHUP"] as const
  const hold = () => {}
  for (const s of signals) process.on(s, hold)
  try {
    withLocalEdit(configPath, "environments", () => {
      recheck?.()
      const before = config()
      const next = config()
      const profile = next.environments[target]
      if (JSON.stringify(profile) !== reviewed || !profile || tests.some((t) => hasCase(t.name)))
        throw new InputError("The website or the saved tests changed during the import. Nothing was saved.")
      try {
        if (Object.keys(sources).length) {
          profile.sources = { ...profile.sources, ...sources }
          saveConfig(next)
        }
        for (const t of tests) storeTest([t.name, t.request, t.revision], undefined, undefined, null)
      } catch (error) {
        // None of these names existed a moment ago. Keep a test that another
        // process saved with different content under the same name.
        for (const t of tests) if (matches(t)) removeCase(t.name)
        if (Object.keys(sources).length) saveConfig(before)
        throw error
      }
    })
  } finally {
    // A pending signal arrives after this synchronous section.
    setImmediate(() => signals.forEach((s) => process.off(s, hold)))
  }
}
