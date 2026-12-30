import { spawn, spawnSync } from "node:child_process"
import {
  accessSync,
  constants,
  existsSync,
  lstatSync,
  mkdtempSync,
  opendirSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  realpathSync,
  rmSync,
  statSync,
  statfsSync,
  writeFileSync,
} from "node:fs"
import { homedir, tmpdir } from "node:os"
import { dirname, join, relative, resolve } from "node:path"
import { isDeepStrictEqual } from "node:util"
import { chrome } from "../browser.ts"
import { root } from "../local.ts"
import { InputError } from "../model.ts"
import { checkBunInstall } from "./bun.ts"
import { androidBuildBindings } from "./android-tools.ts"
import { needsPhone, phoneBindings, requirePhone } from "./android-device.ts"
import { cleanDirectory } from "./cleanup.ts"
import { numpyBindings } from "./pointtake-numpy.ts"
import type { CheckSpec, Project } from "./types.ts"

const bwrap = "/usr/bin/bwrap"
const tools = [bwrap, "/usr/bin/python3", "/usr/bin/git"]
export const isolated = () => process.platform === "linux" && tools.every((file) => existsSync(file))

// Checking for the bwrap executable alone misses hosts that cannot create
// user namespaces, and versions without temporary overlay support.
export function isolationProbe() {
  if (!isolated())
    return { available: false, issue: "Project checks need Linux, Git, Python 3 and bubblewrap." }
  const dir = mkdtempSync(join(tmpdir(), "qa-isolation-"))
  try {
    const probe = spawnSync(
      bwrap,
      [
        "--unshare-all",
        "--die-with-parent",
        "--new-session",
        "--clearenv",
        "--ro-bind",
        "/usr",
        "/usr",
        ...["/lib", "/lib64"].filter(existsSync).flatMap((lib) => ["--ro-bind", lib, lib]),
        "--overlay-src",
        dir,
        "--tmp-overlay",
        "/example",
        "--",
        "/usr/bin/true",
      ],
      { env: { PATH: "/usr/bin:/bin", LANG: "C.UTF-8" }, timeout: 3500 },
    )
    return probe.status === 0
      ? { available: true }
      : {
          available: false,
          issue: "This host cannot create private bubblewrap namespaces and temporary overlays.",
        }
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

// Dependencies are the only paths taken from the working tree. Never follow
// a symlink outside it or quietly use packages for a different lockfile.
function modules(p: Project, tree: string, dir: string, bun = false) {
  const local = resolve(p.root, dir, "node_modules")
  if (bun) {
    checkBunInstall(join(tree, dir), local)
    return local
  }
  const target = join(tree, dir, "package-lock.json")
  try {
    if (
      realpathSync(local) !== local ||
      !lstatSync(local).isDirectory() ||
      realpathSync(target) !== target ||
      !lstatSync(target).isFile()
    )
      throw new Error()
    const file = join(local, ".package-lock.json")
    if (!lstatSync(file).isFile()) throw new Error()
    const installed = JSON.parse(readFileSync(file, "utf8")).packages
    const pinned = JSON.parse(readFileSync(target, "utf8")).packages
    if (pinned[""]) {
      const source = JSON.parse(readFileSync(join(tree, dir, "package.json"), "utf8"))
      for (const section of ["dependencies", "devDependencies", "optionalDependencies", "peerDependencies"])
        if (!isDeepStrictEqual(source[section] ?? {}, pinned[""][section] ?? {})) throw new Error()
    }
    const mismatch = Object.keys(installed).some((k) => {
      const actual = installed[k],
        expected = pinned[k]
      if (
        !expected ||
        actual.version !== expected.version ||
        actual.integrity !== expected.integrity ||
        actual.link !== expected.link ||
        (!actual.integrity && actual.resolved !== expected.resolved)
      )
        return true
      // Local workspace package entries refer to the committed tree. Only
      // examine installed package files strictly inside the module mount.
      if (!k.startsWith("node_modules/")) return false
      const folder = resolve(p.root, dir, k)
      if (!folder.startsWith(local + "/")) return true
      if (actual.link) {
        if (realpathSync(dirname(folder)) !== dirname(folder)) return true
        const path = readlinkSync(folder)
        const target = resolve(dirname(folder), path)
        return (
          path.startsWith("/") ||
          !target.startsWith(p.root + "/") ||
          target !== resolve(p.root, dir, actual.resolved) ||
          !statSync(join(tree, relative(p.root, target), "package.json"), { throwIfNoEntry: false })?.isFile()
        )
      }
      const manifest = join(folder, "package.json")
      if (realpathSync(manifest) !== manifest || !lstatSync(manifest).isFile()) return true
      const data = JSON.parse(readFileSync(manifest, "utf8"))
      return (
        data.version !== expected.version || data.name !== (expected.name ?? k.split("node_modules/").at(-1))
      )
    })
    const missing = Object.keys(pinned).some((k) => k && !pinned[k].optional && !installed[k])
    if (mismatch || missing) throw new Error()
  } catch {
    throw new InputError("Install dependencies matching the committed npm lockfile in " + dir + ".")
  }
  return local
}

function executable(path: string | undefined, name: string) {
  try {
    if (path && statSync(path).isFile()) {
      accessSync(path, constants.X_OK)
      return realpathSync(path)
    }
  } catch {}
  throw new InputError("The configured " + name + " executable is unavailable.")
}

function namespace(artifacts: string, temporaryGiB = 2) {
  if (!isolated())
    throw new InputError(
      "Project checks require Linux, bubblewrap, Git and Python 3. No host command was run.",
    )
  const args = [
    "--unshare-all",
    "--die-with-parent",
    "--new-session",
    "--clearenv",
    "--hostname",
    "qa",
    "--ro-bind",
    "/usr",
    "/usr",
    "--proc",
    "/proc",
    "--dev",
    "/dev",
    "--size",
    String(temporaryGiB * 1024 ** 3),
    "--tmpfs",
    "/tmp",
    "--dir",
    "/tmp/home",
    "--dir",
    "/run",
    "--dir",
    "/tools",
    "--bind",
    artifacts,
    "/proofs",
  ]
  for (const dir of [
    "/bin",
    "/sbin",
    "/lib",
    "/lib64",
    "/etc/fonts",
    "/etc/ld.so.cache",
    "/etc/localtime",
    "/etc/hosts",
    "/etc/nsswitch.conf",
    "/etc/alternatives",
  ])
    if (existsSync(dir)) args.push("--ro-bind", dir, dir)
  return args
}

function sandbox(
  p: Project,
  check: CheckSpec,
  tree: string,
  artifacts: string,
  output?: string,
  replay?: string,
) {
  const args = namespace(artifacts)
  args.push(
    "--overlay-src",
    tree,
    "--tmp-overlay",
    "/work",
    "--ro-bind",
    join(root, "src/work/launch.py"),
    "/bench/launch.py",
  )
  const env: Record<string, string> = {
    PATH: "/tools:/usr/bin:/bin",
    HOME: "/tmp/home",
    TMPDIR: "/tmp",
    LANG: "C.UTF-8",
    USER: "qa",
    LOGNAME: "qa",
    TZ: "UTC",
    CI: "true",
    NO_COLOR: "1",
    QA_ARTIFACTS: "/proofs",
    npm_config_offline: "true",
  }
  if (replay) {
    env.QA_REPLAY_INPUT = "/bench/replay.json"
    args.push("--ro-bind", replay, env.QA_REPLAY_INPUT)
  }
  if (p.recipe === "pointtake" && check.id === "fast" && p.numpy) numpyBindings(p.numpy, args, env)
  if (p.node) {
    args.push("--ro-bind", executable(p.node, "Node"), "/tools/node")
  } else if (p.profile.nodeMajor)
    throw new InputError("Register this project with Node " + p.profile.nodeMajor + ".")
  if (check.bun) args.push("--ro-bind", executable(p.bun, "Bun"), "/tools/bun")
  if (check.browser) {
    const browser = executable(chrome(), "Chrome")
    const folder = dirname(browser)
    if (!browser.startsWith("/usr/")) {
      // Only a dedicated browser distribution may be mounted here.
      if (!existsSync(join(folder, "locales")) || !existsSync(join(folder, "icudtl.dat")))
        throw new InputError("Choose a standalone Chromium installation for isolated project tests.")
      args.push("--ro-bind", folder, "/browser")
    }
    env.CHROME = env.CHROME_BIN = browser.startsWith("/usr/")
      ? browser
      : join("/browser", relative(folder, browser))
    env.NODE_PATH = "/bench/node_modules"
    for (const name of ["playwright-core", "csv-parse"])
      args.push("--ro-bind", join(root, "node_modules", name), "/bench/node_modules/" + name)
  }
  if (p.fixtures)
    args.push(
      "--ro-bind",
      join(dirname(tree), "fixtures"),
      p.recipe ? "/bench/examples/projects/" + p.recipe : "/bench/fixtures",
    )
  for (const dir of check.modules ?? []) {
    const src = modules(p, tree, dir, check.bun)
    args.push("--overlay-src", src, "--tmp-overlay", join("/work", dir, "node_modules"))
  }
  if (check.flutter) {
    if (
      !p.flutter ||
      !p.pub ||
      !existsSync(join(p.flutter, "bin", "flutter")) ||
      !existsSync(join(p.flutter, "bin/cache/dart-sdk/bin/dart")) ||
      !existsSync(join(p.flutter, "packages/flutter_tools/pubspec.yaml")) ||
      !existsSync(join(p.pub, "hosted")) ||
      ["/", homedir()].includes(realpathSync(p.flutter)) ||
      ["/", homedir()].includes(realpathSync(p.pub))
    )
      throw new InputError("Install Flutter and cache the locked packages before running this check.")
    args.push("--overlay-src", realpathSync(p.flutter), "--tmp-overlay", "/sdk", "--dir", "/pub")
    // Keep pub credentials, active roots and unrelated Git projects out.
    // Flutter's tool workspace also pins two public Git packages.
    const cache = realpathSync(p.pub)
    const expose = (part: string) => {
      const path = join(cache, part)
      if (existsSync(path) && realpathSync(path) === path)
        args.push("--overlay-src", path, "--tmp-overlay", join("/pub", part))
    }
    expose("hosted")
    expose("hosted-hashes")
    for (const dir of ["git", "git/cache"]) {
      const base = join(cache, dir)
      if (existsSync(base) && realpathSync(base) === base)
        for (const name of readdirSync(base))
          if (/^(goldens|skills)-[a-f0-9]{40}$/.test(name)) expose(dir + "/" + name)
    }
    Object.assign(env, {
      PATH: "/sdk/bin:" + env.PATH,
      FLUTTER_ROOT: "/sdk",
      PUB_CACHE: "/pub",
      FLUTTER_SUPPRESS_ANALYTICS: "true",
      DART_SUPPRESS_ANALYTICS: "true",
    })
  }
  const androidBuild = needsPhone(p, check)
  if (androidBuild) {
    androidBuildBindings(requirePhone(p), tree, args, env)
    if (output) args.push("--bind", output, "/out")
  }
  for (const [k, v] of Object.entries({ ...check.env, ...env })) args.push("--setenv", k, v)
  args.push(
    "--chdir",
    join("/work", check.cwd ?? "."),
    "--",
    "/usr/bin/python3",
    "-ISB",
    "/bench/launch.py",
    JSON.stringify({
      setup: check.setup ?? [],
      command: check.command,
      node: p.profile.nodeMajor,
      androidBuild,
    }),
  )
  return args
}

// Resolve the same bindings as a real check, without executing any project
// command. One missing SDK should not hide a second, usable check.
export function checkBindings(p: Project, spec: CheckSpec, tree: string) {
  sandbox(p, spec, tree, "/proofs")
  const cwd = join(tree, spec.cwd ?? ".")
  if (!statSync(cwd, { throwIfNoEntry: false })?.isDirectory())
    throw new InputError("The check's working directory is missing on this revision.")
}

export type Execution = {
  exit: number | null
  signal?: string
  blocked?: string
  setup: string
  stdout: string
  stderr: string
}
const maxBytes = 8 * 1024 * 1024

// Bound an accidental stream of test artifacts before import. This samples
// the private output tree, so keep the scan itself small and never follow
// links. The independent, stricter import limits still apply at completion.
function outputLimit(dir: string, maxMiB = 64) {
  const disk = statfsSync(dir)
  if (disk.bavail * disk.bsize < 256 * 1024 ** 2)
    return "Less than 256 MiB of space is available for project evidence."
  const folders = [dir]
  let count = 0,
    size = 0
  while (folders.length) {
    const path = folders.pop()!
    const folder = opendirSync(path)
    try {
      for (let file = folder.readSync(); file; file = folder.readSync()) {
        if (++count > 240) return "Too many temporary evidence files."
        const name = join(path, file.name)
        const stat = lstatSync(name, { throwIfNoEntry: false })
        if (stat?.isDirectory()) folders.push(name)
        else if (stat?.isFile()) size += stat.size
        if (size > maxMiB * 1024 ** 2) return "Temporary project output exceeded " + maxMiB + " MiB."
      }
    } finally {
      folder.closeSync()
    }
  }
}

export async function execute(
  p: Project,
  check: CheckSpec,
  tree: string,
  artifacts: string,
  signal: AbortSignal,
  budget: number,
  replay?: string,
): Promise<Execution> {
  const duration = Math.min(budget, check.timeout * 1000)
  if (!needsPhone(p, check))
    return isolatedCommand(sandbox(p, check, tree, artifacts, undefined, replay), artifacts, signal, duration)
  if (check.replayArtifact) throw new InputError("Device checks cannot replay a local artifact.")

  const end = Date.now() + duration
  const temp = mkdtempSync(join(dirname(artifacts), "mobile-"))
  try {
    const assembly = mkdtempSync(join(temp, "output-"))
    const details = mkdtempSync(join(temp, "build-"))
    const build = await isolatedCommand(
      sandbox(p, check, tree, details, assembly),
      details,
      signal,
      end - Date.now(),
      assembly,
    )
    if (build.blocked || build.exit !== 0)
      return {
        ...build,
        blocked: build.blocked ?? "The offline debug build did not complete. Inspect its log.",
      }
    const report = join(details, "build.txt")
    const stat = lstatSync(report, { throwIfNoEntry: false })
    if (!stat?.isFile() || stat.nlink !== 1 || !stat.size || stat.size > 65536)
      return { ...build, blocked: "The build did not produce its signing and version report." }
    writeFileSync(join(artifacts, "build.txt"), readFileSync(report), { flag: "wx", mode: 0o600 })
    const passwd = join(temp, "passwd")
    writeFileSync(passwd, `qa:x:${process.getuid!()}:${process.getgid!()}:Workbench:/tmp/home:/bin/bash\n`, {
      flag: "wx",
      mode: 0o600,
    })
    const phone = namespace(artifacts, 12)
    phone.push(...phoneBindings(p, join(assembly, "app.apk"), passwd))
    const result = await isolatedCommand(phone, artifacts, signal, end - Date.now())
    return { ...result, setup: [build.setup, build.stdout, build.stderr, result.setup].join("\n") }
  } finally {
    cleanDirectory(temp)
  }
}

async function isolatedCommand(
  args: string[],
  artifacts: string,
  signal: AbortSignal,
  budget: number,
  assembly?: string,
): Promise<Execution> {
  const issue = outputLimit(artifacts)
  if (issue) throw new InputError(issue)
  if (signal.aborted || budget <= 0) throw new InputError("Execution stopped before this check started.")
  const child = spawn(bwrap, args, {
    cwd: "/",
    env: { PATH: "/usr/bin:/bin", LANG: "C.UTF-8" },
    stdio: ["ignore", "pipe", "pipe"],
  })
  let size = 0
  let blocked: string | undefined
  function stop(reason: string) {
    if (blocked) return
    blocked = reason
    // Killing the namespace supervisor also kills its PID 1 and descendants.
    child.kill("SIGKILL")
  }
  const abort = () => stop("Check cancelled.")
  signal.addEventListener("abort", abort, { once: true })
  const timer = setTimeout(() => stop("Check exceeded its time budget."), budget)
  const watch = setInterval(() => {
    try {
      const issue = outputLimit(artifacts) ?? (assembly && outputLimit(assembly, 160))
      if (issue) stop(issue)
    } catch {
      /* A temporary output path may have just been renamed. */
    }
  }, 250)
  function capture(stream: NodeJS.ReadableStream) {
    const chunks: Buffer[] = []
    stream.on("data", (chunk: Buffer) => {
      size += chunk.length
      if (size > maxBytes) stop("Check output exceeded 8 MiB. The report is incomplete.")
      else chunks.push(chunk)
    })
    return () => Buffer.concat(chunks).toString()
  }
  const out = capture(child.stdout)
  const err = capture(child.stderr)
  const { exit, cause } = await new Promise<{ exit: number | null; cause: NodeJS.Signals | null }>((done) => {
    child.once("error", () => {
      blocked = "The isolated check could not start."
    })
    child.once("close", (exit, cause) => done({ exit, cause }))
  })
  clearTimeout(timer)
  clearInterval(watch)
  signal.removeEventListener("abort", abort)
  const log = err()
  const marker = "\0qa:started\0"
  const split = log.indexOf(marker)
  if (split < 0) blocked ??= "Isolated setup did not finish. Inspect the preparation log."
  if (log.includes("\0qa:missing\0")) blocked ??= "The configured command could not start."
  if (cause || exit === null) blocked ??= "Check interrupted before reporting a result."
  return {
    exit,
    signal: cause ?? undefined,
    blocked,
    stdout: out(),
    setup: split < 0 ? log : log.slice(0, split),
    stderr: split < 0 ? "" : log.slice(split + marker.length),
  }
}
