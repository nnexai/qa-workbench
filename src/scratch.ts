import {
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  lstatSync,
  renameSync,
  writeFileSync,
} from "node:fs"
import { createInterface } from "node:readline"
import { spawn, spawnSync } from "node:child_process"
import { randomUUID } from "node:crypto"
import { join } from "node:path"
import { z } from "zod"
import { receipt } from "./meter.ts"
import type { Span, RecordSpan } from "./metrics.ts"
import { root, runPath, read, write } from "./local.ts"
import { InputError, explain, type Activity, type Role, type Plan } from "./model.ts"
import { tool, type RoleTool, LimitReached, RoleStop } from "./pi.ts"

const fileKey = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_.-]{0,89}$/)
const managed = new Set([
  "qa.py",
  "qa.cjs",
  "history.json",
  "entry.json",
  "request.json",
  "plan.json",
  "checks.json",
  "page.json",
  "actions.json",
  "review.json",
  "final-review.json",
  "result.json",
  "report.md",
])
const maxFile = 256 * 1024
const maxTotal = 2 * 1024 * 1024
const maxFiles = 88
const mapToList = (files: Record<string, string>) =>
  Object.entries(files)
    .map(([name, value]) => ({ name, bytes: Buffer.byteLength(value) }))
    .sort((a, b) => a.name.localeCompare(b.name))
function checkLimits(files: Record<string, string>) {
  const list = mapToList(files)
  if (
    list.length > maxFiles ||
    list.some((f) => f.bytes > maxFile) ||
    list.reduce((sum, f) => sum + f.bytes, 0) > maxTotal
  )
    throw new InputError("Scratch space limit reached. Use fewer or smaller files.")
}
function sandboxCommand() {
  const helper = join(root, "src/sandbox.py")
  if (
    process.platform === "darwin" &&
    existsSync("/usr/bin/sandbox-exec") &&
    existsSync("/usr/bin/python3")
  ) {
    return ["/usr/bin/python3", "-ISB", helper, process.execPath]
  }
  if (process.platform !== "linux" || !existsSync("/usr/bin/bwrap") || !existsSync("/usr/bin/python3")) return
  const node = existsSync("/usr/bin/node") ? "/usr/bin/node" : process.execPath
  return [
    "/usr/bin/bwrap",
    "--unshare-all",
    "--unshare-user",
    "--disable-userns",
    "--die-with-parent",
    "--new-session",
    "--cap-drop",
    "ALL",
    "--clearenv",
    "--setenv",
    "PATH",
    "/usr/bin",
    "--setenv",
    "LANG",
    "C.UTF-8",
    "--hostname",
    "qa",
    "--ro-bind",
    "/usr/lib",
    "/usr/lib",
    "--ro-bind-try",
    "/usr/lib64",
    "/usr/lib64",
    "--ro-bind",
    "/usr/bin/python3",
    "/usr/bin/python3",
    "--ro-bind",
    node,
    "/usr/bin/node",
    "--ro-bind",
    helper,
    "/runner.py",
    "--symlink",
    "usr/lib",
    "/lib",
    "--symlink",
    "usr/lib64",
    "/lib64",
    "--proc",
    "/proc",
    "--dev",
    "/dev",
    "--size",
    "16777216",
    "--tmpfs",
    "/tmp",
    "--chdir",
    "/tmp",
    "/usr/bin/python3",
    "-ISB",
    "/runner.py",
  ]
}
let supported: string[] | undefined
export function runtimes() {
  if (supported) return supported
  const command = sandboxCommand()
  supported = []
  if (command) {
    for (const [language, name, body] of [
      ["Python", "test.py", "print('ok')"],
      ["JavaScript", "test.mjs", "console.log('ok')"],
    ] as const) {
      const probe = spawnSync(command[0]!, command.slice(1), {
        env: { LANG: "C.UTF-8", PATH: "/usr/bin:/bin" },
        timeout: 3500,
        input: JSON.stringify({ name, files: { [name]: body } }) + "\n",
        encoding: "utf8",
      })
      try {
        const result = JSON.parse(probe.stdout).result
        if (probe.status === 0 && result.exit === 0 && result.stdout.trim() === "ok") supported.push(language)
      } catch {
        /* Missing interpreter or denied isolation. Leave the runtime disabled. */
      }
    }
  }
  return supported
}
type ScriptResult = { exit: number; stdout: string; stderr: string; files: Record<string, string> }
type Dispatch = (raw: unknown) => Promise<unknown>
export async function runScript(
  name: string,
  files: Record<string, string>,
  signal?: AbortSignal,
  dispatch?: Dispatch,
): Promise<ScriptResult> {
  fileKey.parse(name)
  if (managed.has(name) || !/\.(py|m?js)$/.test(name) || !Object.hasOwn(files, name))
    throw new InputError("Choose a saved .py, .js or .mjs script.")
  checkLimits(files)
  for (const key of Object.keys(files)) fileKey.parse(key)
  const command = sandboxCommand()
  if (!command) throw new InputError("Isolated scripts are unavailable on this machine.")
  const error = new InputError(
    "The isolated script could not run. Check the sandbox and runtime installation.",
  )
  signal?.throwIfAborted()
  const helpers = dispatch
    ? Object.fromEntries(
        ["qa.py", "qa.cjs"].map((key) => [key, readFileSync(join(root, "src", key), "utf8")]),
      )
    : {}
  const child = spawn(command[0]!, command.slice(1), {
    env: { LANG: "C.UTF-8", PATH: "/usr/bin:/bin" },
    signal,
    timeout: dispatch ? 155_000 : 14000,
    killSignal: "SIGKILL",
    stdio: ["pipe", "pipe", "ignore"],
  })
  const done = new Promise<number | null>((resolve) => {
    child.once("error", () => resolve(null))
    child.once("close", resolve)
  })
  const stream = createInterface({ input: child.stdout, crlfDelay: Infinity })
  child.stdin.on("error", () => {})
  child.stdin.write(JSON.stringify({ name, files: { ...files, ...helpers }, interactive: !!dispatch }) + "\n")
  let output: ScriptResult | undefined,
    actions = 0
  try {
    for await (const line of stream) {
      if (line.length > 6 * 1024 * 1024) throw error
      const packet = JSON.parse(line)
      if ("action" in packet && dispatch) {
        if (++actions > 220) throw new LimitReached("Script requested too many actions.")
        signal?.throwIfAborted()
        try {
          const reply = await dispatch(packet.action)
          child.stdin.write(JSON.stringify({ value: reply }) + "\n")
        } catch (e) {
          if (e instanceof RoleStop || signal?.aborted) throw e
          child.stdin.write(JSON.stringify({ error: explain(e).slice(0, 512) }) + "\n")
        }
      } else if (packet.result && !output) {
        output = packet.result as ScriptResult
        for (const key of Object.keys(helpers)) delete output.files[key]
        checkLimits(output.files)
      } else throw error
    }
    const code = await done
    signal?.throwIfAborted()
    if (code !== 0 || !output) throw error
    return output
  } finally {
    child.stdin.end()
    if (child.exitCode === null) child.kill("SIGKILL")
    await done
  }
}

export const scratchDir = (id: string) => join(runPath(id), "scratch")
export function scratchFiles(id: string) {
  const path = scratchDir(id)
  if (!existsSync(path) || !lstatSync(path).isDirectory()) return []
  return readdirSync(path, { withFileTypes: true })
    .filter((f) => f.isFile() && fileKey.safeParse(f.name).success)
    .map((f) => ({ name: f.name, bytes: lstatSync(join(path, f.name)).size }))
    .filter((f) => f.bytes <= maxFile)
    .sort((a, b) => a.name.localeCompare(b.name))
}
export function readScratch(id: string, name: string) {
  if (!scratchFiles(id).some((f) => f.name === name)) throw new InputError("No such scratch file.")
  return readFileSync(join(scratchDir(id), name), "utf8")
}

export type DraftEvents = {
  span?: RecordSpan
  activity?: (a: Activity) => void
  files?: (files: ReturnType<typeof mapToList>) => void
}
// Preview files stay in memory until a plan actually starts. Never run the model in this directory.
const drafts = new WeakMap<Plan, Scratch>()
export function keepDraft(plan: Plan, scratch: Scratch) {
  drafts.set(plan, scratch)
}
export function preparedFiles(plan: Plan) {
  const files = drafts.get(plan)?.files
  if (!files) return
  const prepared = Object.entries(files).filter(([name]) => !managed.has(name))
  return prepared.length ? Object.fromEntries(prepared) : undefined
}
export function restoreDraft(plan: Plan, id: string) {
  const file = join(runPath(id), "prepared.json")
  if (!plan.agent || !existsSync(file) || !lstatSync(file).isFile()) return
  const scratch = new Scratch(String)
  scratch.seed(read(file))
  scratch.log({
    role: "planner",
    tool: "reuse",
    description: "Restored the original test plan and prepared files.",
  })
  keepDraft(plan, scratch)
}
export function startDraft(id: string, plan: Plan) {
  const draft = drafts.get(plan)
  if (draft) {
    const inputs = preparedFiles(plan)
    if (inputs) write(join(runPath(id), "prepared.json"), inputs)
    draft.attach(id)
  }
  return { activity: draft?.activity ?? [], trace: draft?.trace ?? [] }
}

export class Scratch {
  files: Record<string, string> = Object.create(null)
  activity: Activity[] = []
  trace: Span[] = []
  span = (span: Span) => {
    receipt(span)
    this.trace.push(span)
    this.events.span?.(span)
  }
  private dir?: string
  private events: DraftEvents
  private runs = 0
  private clean: (s: string) => string
  readonly cleanBrief: (s: string) => string
  constructor(clean: (s: string) => string, cleanBrief = clean, events: DraftEvents = {}) {
    this.events = events
    this.cleanBrief = cleanBrief
    this.clean = clean
  }
  seed(inputs: Record<string, string>) {
    for (const [name, value] of Object.entries(inputs)) {
      if (typeof value !== "string") throw new InputError("Invalid prepared file.")
      this.write(name, value)
    }
  }
  attach(id: string, events: DraftEvents = {}) {
    this.events = events
    const path = scratchDir(id)
    mkdirSync(path, { recursive: true, mode: 0o700 })
    if (!lstatSync(path).isDirectory()) throw new InputError("Invalid scratch directory.")
    for (const f of scratchFiles(id)) this.files[f.name] = readScratch(id, f.name)
    this.dir = path
    for (const [name, value] of Object.entries(this.files)) this.save(name, value)
    this.changed()
  }
  private save(name: string, value: string) {
    if (!this.dir) return
    const tmp = join(this.dir, "." + randomUUID())
    writeFileSync(tmp, value, { flag: "wx", mode: 0o600 })
    renameSync(tmp, join(this.dir, name))
  }
  private changed() {
    this.events.files?.(this.list())
  }
  list() {
    return mapToList(this.files)
  }
  log(a: Omit<Activity, "at">) {
    const row = { ...a, at: Date.now(), description: this.clean(a.description).slice(0, 320) }
    this.activity.push(row)
    this.events.activity?.(row)
  }
  write(name: string, value: string, system = false) {
    fileKey.parse(name)
    if (!system && managed.has(name))
      throw new InputError("This runner file is read-only. Choose a different name.")
    if (value.includes("\0")) throw new InputError("Use a text file.")
    const next = { ...this.files, [name]: value }
    checkLimits(next)
    if (
      !system &&
      (Object.keys(next).length > maxFiles - managed.size ||
        this.list()
          .filter((f) => !managed.has(f.name) && f.name !== name)
          .reduce((n, f) => n + f.bytes, Buffer.byteLength(value)) >
          768 * 1024)
    )
      throw new InputError("Keep agent files under 768 KB in total.")
    this.files[name] = value
    this.save(name, value)
    this.changed()
  }
  put(name: string, data: unknown) {
    const value = typeof data === "string" ? data : JSON.stringify(data, null, 2)
    if (Buffer.byteLength(value) > maxFile)
      this.write(name, JSON.stringify({ truncated: true, excerpt: value.slice(0, 48000) }), true)
    else this.write(name, value, true)
  }
  tools(role: Role, scripts: boolean, signal?: AbortSignal, width?: number): RoleTool[] {
    const tools = [
      tool(
        "files",
        "List the shared scratch files. Paths are relative to this run only.",
        z.strictObject({}),
        () => this.list(),
      ),
      tool(
        "read",
        "Read a text file from shared scratch space. Use offset to read more.",
        z.strictObject({ name: fileKey, offset: z.number().int().min(0).optional() }),
        ({ name, offset = 0 }) => {
          if (!Object.hasOwn(this.files, name)) throw new InputError("File missing. List files first.")
          this.log({ role, tool: "read", description: "Read " + name, width })
          const redact = ["request.json", "plan.json", "checks.json", "result.json"].includes(name)
            ? this.cleanBrief
            : this.clean
          const body = redact(this.files[name]!)
          return {
            content: body.slice(offset, offset + 12000),
            more: body.length > offset + 12000,
          }
        },
      ),
      tool(
        "write",
        "Save a short text file for the next role or a script. Only simple filenames with extensions. Runner files are read-only.",
        z.strictObject({ name: fileKey, content: z.string().max(64000) }),
        ({ name, content }) => {
          this.write(name, /\.(py|m?js)$/.test(name) ? content : this.clean(content))
          this.log({ role, tool: "write", description: "Wrote " + name, width })
          return { name, saved: true }
        },
      ),
    ]
    if (scripts && runtimes().length)
      tools.push(
        tool(
          "script",
          "Run Python 3 (.py) or Node (.mjs or .js) on a copy of the shared scratch directory. Supply code to create the file or omit code to run an existing script. Standard library only, no network or browser access. New text files are kept on success. Use page.json, checks.json and plan.json as data.",
          z.strictObject({ name: fileKey, code: z.string().max(48000).optional() }),
          async ({ name, code }) => {
            return this.script({ role, name, code, signal, width })
          },
        ),
      )
    return tools
  }
  async script(options: {
    role: Role
    name: string
    code?: string
    signal?: AbortSignal
    width?: number
    dispatch?: Dispatch
  }) {
    const { role, name, code, signal, width, dispatch } = options
    if (++this.runs > 30) throw new LimitReached("Script budget reached.")
    if (!/\.(py|m?js)$/.test(name)) throw new InputError("Use .py, .mjs or .js.")
    if (!runtimes().includes(name.endsWith(".py") ? "Python" : "JavaScript"))
      throw new InputError("That language is unavailable here. Available: " + runtimes().join(", "))
    if (code !== undefined) this.write(name, code)
    if (dispatch) this.log({ role, tool: "browser_script", description: "Started " + name, width })
    const result = await runScript(name, this.files, signal, dispatch)
    const changed: string[] = []
    if (result.exit === 0) {
      for (const [key, value] of Object.entries(result.files)) {
        if (managed.has(key) || this.files[key] === value) continue
        this.write(key, this.clean(value))
        changed.push(key)
      }
    }
    const diagnostic =
      result.exit === 0
        ? ""
        : result.stderr
            .split("\n")
            .reverse()
            .find((line) => /^[\w.]+(?:Error|Exception):|^Script timed out/.test(line))
            ?.slice(0, 200)
    this.log({
      role,
      tool: "script",
      description:
        "Ran " +
        name +
        " · exit " +
        result.exit +
        (diagnostic ? " · " + diagnostic : "") +
        (changed.length ? " · wrote " + changed.join(", ") : ""),
      width,
      error: result.exit !== 0,
    })
    return {
      exit: result.exit,
      stdout: this.clean(result.stdout).slice(0, 5000),
      stderr: this.clean(result.stderr).slice(0, 2000),
      changed,
    }
  }
}
