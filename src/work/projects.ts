import { createHash } from "node:crypto"
import { existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, realpathSync, rmSync } from "node:fs"
import { homedir } from "node:os"
import { basename, join, resolve } from "node:path"
import { z } from "zod"
import { configDir, read, root, withLocalEdit, write } from "../local.ts"
import { InputError, key } from "../model.ts"
import { androidRegistration, notificationCheck, ignoredPause } from "./android-device.ts"
import { checkAssignments } from "./clauses.ts"
import { inspectChanges } from "./changes.ts"
import { repository, source, trackedFile, trackedPatch, withPatch, type PatchInput } from "./git.ts"
import { registerNumpy } from "./pointtake-numpy.ts"
import { unittestChecks } from "./python.ts"
import { checkRecipe, detectedScripts } from "./recipe-drift.ts"
import {
  orderSchema,
  profileSchema,
  projectSchema,
  type CheckSpec,
  type Profile,
  type Project,
  type WorkPlan,
} from "./types.ts"

const dir = join(configDir, "projects")
const pathFor = (id: string) => join(dir, key.parse(id) + ".json")
export const recipes = join(root, "examples", "projects")
export const hash = (data: string | Buffer) => createHash("sha256").update(data).digest("hex")

export function project(id: string): Project {
  const name = pathFor(id)
  if (!existsSync(name))
    throw new InputError("Project not found. Register a local checkout with qa project add.")
  try {
    const p = projectSchema.parse(read(name))
    if (p.id === id) return p
  } catch {
    // Don't expose the contents of a damaged local profile.
  }
  throw new InputError("Cannot read the installed project " + id + ". Check its profile.")
}

function executableOnPath(name: string) {
  return process.env.PATH?.split(":")
    .map((bin) => join(bin, name))
    .find((p) => existsSync(p))
}
function nodeFor(major: number) {
  const nvm = join(homedir(), ".nvm", "versions", "node")
  const candidates = [
    "/usr/bin/node-" + major,
    ...(existsSync(nvm)
      ? readdirSync(nvm)
          .filter((v) => v.startsWith("v" + major + "."))
          .sort((a, b) => b.localeCompare(a, "en", { numeric: true }))
          .map((v) => join(nvm, v, "bin", "node"))
      : []),
  ]
  return candidates.find((p) => existsSync(p))
}
function frozenFixtures(directory: string) {
  const fixtures: Record<string, string> = {}
  let total = 0
  for (const name of readdirSync(directory).sort()) {
    if (!/\.(?:mjs|py|dart|sh)$/.test(name)) continue
    const file = join(directory, name)
    const stat = lstatSync(file)
    total += stat.size
    if (!stat.isFile() || total > 512 * 1024)
      throw new InputError("Use regular fixture scripts totaling at most 512 KiB.")
    fixtures[name] = readFileSync(file, "utf8")
  }
  return fixtures
}

export function projectInfo(p: Project) {
  const { fixtures, ...info } = p
  return {
    ...info,
    profile: { ...p.profile, controls: p.profile.controls?.map(({ before, after, ...c }) => c) },
    fixtures:
      fixtures &&
      Object.entries(fixtures).map(([name, text]) => ({
        name,
        sha256: hash(text),
        bytes: Buffer.byteLength(text),
      })),
  }
}

function detect(
  root: string,
  commit: string,
): Pick<Project, "recipe" | "profile" | "detectedScripts" | "detectedUnittest"> {
  const file = (name: string) => trackedFile(root, commit, name)
  const pkg = file("package.json")
  let manifest
  try {
    manifest = pkg && JSON.parse(pkg.toString())
  } catch {
    throw new InputError("The committed package.json is invalid. Inspect it or supply a custom profile.")
  }
  const name = manifest?.name
  const flutter = file("pubspec.yaml")?.toString()
  let recipe: string | undefined
  if (name === "onlink-v5" && file("test/network-next-door.e2e.mjs") && file("test/eastport-return.test.mjs"))
    recipe = "onlink"
  else if (name === "qa-workbench") recipe = "workbench"
  else if (name === "dynamite-deluxe" && file("scripts/run-playtest.mjs")) recipe = "dynamite"
  else if (name === "md-search" && file("bun.lock") && file("src/cli/index-cmd.ts")) recipe = "md-search"
  else if (file("pointtake.py") && file("annotations.py") && file("tests/workflow.py")) recipe = "pointtake"
  else if (file("factory/checks/preview.py") && file("factory/test_specifications.py")) recipe = "factory"
  else if (/^name:\s*timekeeper\s*$/m.test(flutter ?? "")) recipe = "timekeeper"
  else if (file("backend/package.json")?.includes('"family-week-planner-backend"')) recipe = "planner"
  if (recipe) {
    const profile = profileSchema.parse(read(join(recipes, recipe, "project.json")))
    const controls = join(recipes, recipe, "controls.json")
    if (existsSync(controls)) profile.controls = read(controls) as Profile["controls"]
    const changes = join(recipes, recipe, "changes.json")
    if (existsSync(changes)) profile.changes = read(changes) as Profile["changes"]
    return { recipe, profile: profileSchema.parse(profile) }
  }
  let checks: unknown[]
  let scripts: Project["detectedScripts"]
  let detectedUnittest: true | undefined
  if (typeof manifest?.scripts?.test === "string" && manifest.scripts.test.trim()) {
    scripts = detectedScripts(manifest.scripts)
    const test = manifest.scripts.test.trim()
    const simple = !manifest.scripts.pretest && !manifest.scripts.posttest
    // Preserve the full npm lifecycle for scripts, shell logic and options
    // we cannot translate exactly. Never claim case counts for an exit check.
    const nodeTest =
      simple &&
      /^node --test(?: [\w./*-]+)*$/.test(test) &&
      test
        .split(" ")
        .slice(2)
        .every((arg: string) => !arg.startsWith("-") && !arg.startsWith("/"))
    const vitest = simple && /^vitest(?: run)?$/.test(test)
    checks = [
      {
        id: "test",
        title: nodeTest
          ? "Node tests"
          : vitest
            ? "Vitest suite"
            : "The package test command exits successfully",
        command: nodeTest
          ? ["node", "--test", "--test-reporter=tap", ...test.split(" ").slice(2)]
          : vitest
            ? ["node", "node_modules/vitest/vitest.mjs", "run", "--reporter=json"]
            : ["npm", "test"],
        report: nodeTest ? "tap" : vitest ? "vitest" : "exit",
        ...(file("package-lock.json") && existsSync(join(root, "node_modules")) ? { modules: ["."] } : {}),
      },
    ]
  } else if (flutter?.includes("sdk: flutter")) {
    checks = [
      {
        id: "test",
        title: "Flutter tests",
        report: "flutter",
        flutter: true,
        setup: [["flutter", "pub", "get", "--offline", "--enforce-lockfile"]],
        command: ["flutter", "test", "--no-pub", "--machine"],
      },
    ]
  } else if (file("pyproject.toml") || file("setup.py")) {
    checks = unittestChecks(root, commit)
    detectedUnittest = true
  } else
    throw new InputError("No matching test recipe. Use qa project --schema and supply --file PROFILE.json.")
  return {
    profile: profileSchema.parse({
      format: "qa.project/v1",
      name: basename(root),
      description: detectedUnittest
        ? "Runs Python unittest only. Use a custom profile to cover standalone pytest functions."
        : undefined,
      checks,
    }),
    detectedScripts: scripts,
    detectedUnittest,
  }
}

export function inspectProject(
  path: string,
  options: {
    id?: string
    profile?: unknown
    controls?: unknown
    ref?: string
    node?: string
    bun?: string
    flutter?: string
    pub?: string
    numpy?: string
    fixtures?: string
    android?: boolean
  } = {},
) {
  const root = repository(resolve(path))
  const ref = options.ref ?? "HEAD"
  const snapshot = source(root, ref)
  const {
    profile,
    recipe,
    detectedScripts: scripts,
    detectedUnittest,
  } = options.profile === undefined
    ? detect(root, snapshot.commit)
    : { profile: profileSchema.parse(options.profile) }
  if (options.numpy !== undefined && recipe !== "pointtake")
    throw new InputError("--numpy is only available for the built-in Pointtake recipe.")
  const numpy = options.numpy === undefined ? undefined : registerNumpy(options.numpy, profile)
  if (options.android) {
    if (recipe !== "timekeeper")
      throw new InputError("The Android phone is available only for the built-in Timekeeper recipe.")
    profile.checks.push(notificationCheck)
    profile.controls = [...(profile.controls ?? []), ignoredPause]
  }
  if (options.controls !== undefined) {
    if (!Array.isArray(options.controls) || !options.controls.length)
      throw new InputError("Supply a nonempty JSON array of deliberate faults with --controls.")
    // Keep auto-detection, fixture bytes and drift checks. The complete
    // profile below validates names, check links and source substitutions.
    profile.controls = [...(profile.controls ?? []), ...options.controls]
  }
  const usesFlutter = profile.checks.some((c) => c.flutter)
  const tool = usesFlutter && executableOnPath("flutter")
  const sdk = usesFlutter
    ? (options.flutter ?? (tool ? realpathSync(tool).replace(/\/bin\/flutter$/, "") : undefined))
    : undefined
  const node = options.node ?? (profile.nodeMajor ? nodeFor(profile.nodeMajor) : undefined)
  const bun = options.bun ?? (profile.checks.some((c) => c.bun) ? executableOnPath("bun") : undefined)
  const id =
    options.id ??
    basename(root)
      .toLowerCase()
      .replace(/[^a-z0-9-]+/g, "-")
  if (recipe && options.fixtures) throw new InputError("Use --fixtures with a custom --file profile.")
  const folder = recipe ? join(recipes, recipe) : options.fixtures
  const fixtures = folder ? frozenFixtures(folder) : undefined
  if (fixtures && recipe === "timekeeper" && !options.android) delete fixtures["android-build.sh"]
  return {
    project: projectSchema.parse({
      root,
      id,
      ref,
      profile,
      recipe,
      numpy,
      detectedScripts: scripts,
      detectedUnittest,
      fixtures,
      android: options.android ? androidRegistration(root, snapshot.commit) : undefined,
      node: node && resolve(node),
      bun: bun && resolve(bun),
      flutter: sdk && resolve(sdk),
      pub: usesFlutter
        ? resolve(options.pub ?? process.env.PUB_CACHE ?? join(homedir(), ".pub-cache"))
        : undefined,
      installed: new Date().toISOString(),
    }),
    snapshot,
  }
}

export function installProject(p: Project, replace = false) {
  mkdirSync(dir, { recursive: true, mode: 0o700 })
  const file = pathFor(p.id)
  withLocalEdit(file, "this project", () => {
    if (existsSync(file) && !replace)
      throw new InputError("That project already exists. Inspect the new profile before using --replace.")
    write(file, projectSchema.parse(p))
  })
}
export function forgetProject(id: string) {
  const p = project(id)
  withLocalEdit(pathFor(id), "this project", () => {
    if (project(id).installed !== p.installed) throw new InputError("Project setup changed. Check it again.")
    rmSync(pathFor(id))
  })
  return { id, removed: true, kept: "Checkout and work history" }
}

export function checkInfo({
  id,
  title,
  timeout,
  report,
  artifacts,
  replayArtifact,
  minimum,
  cases,
  keywords,
}: CheckSpec) {
  return { id, title, timeout, report, artifacts, replayArtifact, minimum, cases, keywords }
}
const registrationFile = /^[a-z][a-z0-9-]{0,47}\.json$/
// The browser polls the catalog frequently. Pick a home without opening
// project profiles, accessing Git or starting a work queue on every poll.
export function hasProjects() {
  try {
    return existsSync(dir) && readdirSync(dir).some((name) => registrationFile.test(name))
  } catch {
    return false
  }
}
export function projectList() {
  const projects = []
  const unavailable = []
  for (const filename of existsSync(dir) ? readdirSync(dir).sort() : []) {
    if (!registrationFile.test(filename)) continue
    const id = filename.slice(0, -5)
    try {
      const { ref, profile } = project(id)
      projects.push({
        id,
        ref,
        name: profile.name,
        description: profile.description,
        checks: profile.checks.map(checkInfo),
        defaults: profile.defaults,
      })
    } catch {
      unavailable.push(id)
    }
  }
  return { projects, unavailable }
}

// A queued command must not inherit changed permissions, a different checkout
// or an edited browser harness. Installation time isn't part of the test.
export function fingerprint(p: Project) {
  const { installed, ...config } = p
  // Controls propose separate patch trials. They cannot change an ordinary
  // check's commands, mounts or verdict and have their own fingerprints.
  const { controls, ...profile } = p.profile
  return hash(JSON.stringify({ ...config, profile }))
}

export function prepareWork(
  raw: unknown,
  change?: PatchInput | "tracked",
): { plan: WorkPlan; input?: PatchInput } {
  const order = orderSchema.parse(raw)
  const p = project(order.project)
  checkAssignments(order, p.profile)
  const selected = order.checks ?? p.profile.defaults ?? p.profile.checks.map((c) => c.id)
  const ids = new Set(selected)
  for (const link of order.criteria?.flatMap((a) => a.checks ?? []) ?? []) {
    const [id, name] = link.split("/")
    if (name && !p.profile.checks.find((c) => c.id === id)?.cases?.some((t) => t.id === name))
      throw new InputError("Choose a registered case. Unknown link · " + link)
    ids.add(id!)
  }
  if ([...ids].some((id) => !p.profile.checks.some((c) => c.id === id)))
    throw new InputError("Choose registered checks from this project's profile.")
  const gaps = order.criteria?.filter((a) => !a.checks?.length).map((a) => a.text) ?? []
  const candidate = source(p.root, order.ref ?? p.ref)
  if (change && order.against)
    throw new InputError("Patch trials are already compared with their base commit. Omit --against.")
  const input = change === "tracked" ? trackedPatch(p.root, candidate) : change
  if (input && order.since)
    throw new InputError("Patch trials already select files relative to the base commit. Omit --since.")
  if (input && p.profile.changes && !order.checks && !order.criteria) order.affected = true
  const affected = order.affected || order.since
  let changes: WorkPlan["changes"]
  const reference = input ? { ...candidate } : order.against ? source(p.root, order.against) : undefined
  if (!input && reference && reference.commit === candidate.commit)
    throw new InputError("Choose a different commit for the reference run.")
  if (input) {
    const { bytes, origin } = input
    candidate.patch = withPatch(p.root, candidate.commit, bytes, (repo, tree, files) => {
      checkRecipe(p, tree, "patch trial", repo)
      if (affected) changes = inspectChanges(p, order, ids, candidate.commit, undefined, { root: repo, tree })
      return { origin, tree, files, size: bytes.length, sha256: hash(bytes) }
    })
  } else {
    checkRecipe(p, candidate.commit, "candidate")
    if (affected) changes = inspectChanges(p, order, ids, candidate.commit, reference?.commit)
  }
  for (const group of changes?.added ?? []) ids.add(group.check)
  const checks = p.profile.checks.filter((c) => ids.has(c.id)).map(checkInfo)
  if (reference) checkRecipe(p, reference.commit, "reference")
  const plan: WorkPlan = {
    order,
    project: p.profile.name,
    title: order.title ?? p.profile.name,
    profile: fingerprint(p),
    source: candidate,
    reference,
    changes,
    checks,
    gaps,
    omitted: p.profile.checks.filter((c) => !ids.has(c.id)).map((c) => c.id),
  }
  // Bind a reviewed plan to its exact work and inputs. A change to the
  // unrelated local checkout does not invalidate a pinned remote-tracking ref.
  plan.stamp = hash(
    JSON.stringify([
      plan.order,
      plan.profile,
      candidate.commit,
      candidate.patch?.sha256,
      reference?.commit,
      ...(changes ? [changes] : []),
    ]),
  )
  return { plan, input }
}

export function planWork(raw: unknown) {
  return prepareWork(raw).plan
}

export function projectSchemaDocument() {
  return z.toJSONSchema(profileSchema, { io: "input" })
}
