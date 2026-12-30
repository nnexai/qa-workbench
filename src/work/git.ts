import { spawnSync } from "node:child_process"
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, isAbsolute, join, relative, resolve } from "node:path"
import { InputError } from "../model.ts"
import { refName, type Control, type Patch, type Source } from "./types.ts"

// Use Git only as a local object reader. Do not fetch missing objects, run
// checkout hooks, smudge files, refresh the user's index or honor replacements.
function git(
  root: string,
  args: string[],
  input?: string | Buffer,
  maxBuffer = 8 * 1024 * 1024,
  deadline = Infinity,
) {
  if (Date.now() >= deadline) throw new InputError("Work budget exhausted while reading the Git tree.")
  const cmd = spawnSync(
    "git",
    ["--no-pager", "-c", "core.fsmonitor=false", "-c", "core.hooksPath=/dev/null", ...args],
    {
      cwd: root,
      env: {
        PATH: process.env.PATH,
        LANG: "C",
        GIT_NO_LAZY_FETCH: "1",
        GIT_TERMINAL_PROMPT: "0",
        GIT_ALLOW_PROTOCOL: "",
        GIT_CONFIG_GLOBAL: "/dev/null",
        GIT_CONFIG_NOSYSTEM: "1",
        GIT_CEILING_DIRECTORIES: dirname(resolve(root)),
        GIT_OPTIONAL_LOCKS: "0",
        GIT_NO_REPLACE_OBJECTS: "1",
      },
      input,
      timeout: Math.max(1, Math.min(15000, deadline - Date.now())),
      maxBuffer,
    },
  )
  if (cmd.status === 0 && !cmd.error) return cmd.stdout
}

export function repository(dir: string) {
  const root = git(dir, ["rev-parse", "--show-toplevel"])?.toString().trimEnd()
  if (!root || realpathSync(dir) !== realpathSync(root))
    throw new InputError("Choose the root directory of a local Git checkout.")
  return realpathSync(root)
}

function commit(root: string, ref: string) {
  refName.parse(ref)
  const id = git(root, ["rev-parse", "--verify", "--end-of-options", ref + "^{commit}"])
    ?.toString()
    .trim()
  if (!id || !/^[0-9a-f]{40}(?:[0-9a-f]{24})?$/.test(id))
    throw new InputError("Cannot resolve " + ref + " to a local commit. No fetch was attempted.")
  return id
}

export function source(root: string, ref: string): Source {
  if (repository(root) !== root) throw new InputError("The registered checkout moved.")
  const checkout = commit(root, "HEAD")
  const id = ref === "HEAD" ? checkout : commit(root, ref)
  const status = git(root, ["status", "--porcelain=v1", "--untracked-files=no", "--ignore-submodules=all"])
  if (!status) throw new InputError("Could not check the state of this checkout.")
  return { ref, commit: id, checkout, trackedChanges: !!status.length }
}

export function trackedFile(root: string, sha: string, name: string) {
  return git(root, ["cat-file", "blob", sha + ":" + name], undefined, 1024 * 1024)
}

// Use resolved commits (or the private patch tree) and no worktree files.
// In particular, keep the old and new sides of a rename. A deleted test
// must not disappear just because a different file took its place.
export function changedFiles(root: string, tree: string, base?: string) {
  const args = base
    ? [
        "diff-tree",
        "--no-commit-id",
        "-r",
        "--name-status",
        "-z",
        "--no-renames",
        "--no-ext-diff",
        "--no-textconv",
        "--ignore-submodules=none",
        base,
        tree,
        "--",
      ]
    : ["ls-tree", "-r", "--name-only", "-z", tree, "--"]
  const bytes = git(root, args, undefined, 2 * 1024 * 1024)
  if (!bytes) throw new InputError("Could not read the changed files locally within 2 MiB.")
  let names: string[]
  try {
    names = new TextDecoder("utf-8", { fatal: true }).decode(bytes).split("\0")
  } catch {
    throw new InputError("Cannot check a changed filename that is not valid UTF-8.")
  }
  if (names.pop() !== "") throw new InputError("Git returned an incomplete list of changed files.")
  if (!base) names = names.flatMap((name) => ["A", name])
  if (names.length % 2 || names.length > 8192)
    throw new InputError("Choose a smaller change range, up to 4096 files.")
  const entries: { path: string; removed: boolean }[] = []
  for (let i = 0; i < names.length; i += 2) {
    const status = names[i]!,
      path = names[i + 1]!
    if (!/^[ADMT]$/.test(status) || !path || path.length > 512 || /[\p{Cc}\p{Cf}]/u.test(path))
      throw new InputError("A changed filename or status could not be represented safely.")
    entries.push({ path, removed: status === "D" })
  }
  return entries
}

export function changeBase(root: string, sha: string, since?: string) {
  if (since !== undefined) return commit(root, since)
  // Looking at the commit header distinguishes a real initial commit from
  // a shallow checkout whose first parent is unavailable locally.
  const header = git(root, ["cat-file", "commit", sha])?.toString().split("\n\n", 1)[0]
  if (!header) throw new InputError("The commit history is unavailable locally.")
  const parent = /^parent ([a-f0-9]+)$/m.exec(header)?.[1]
  return parent ? commit(root, parent) : undefined
}

export function containsFile(root: string, tree: string, path: string) {
  return (
    git(root, ["cat-file", "-t", tree + ":" + path])
      ?.toString()
      .trim() === "blob"
  )
}

// Both IDs come from resolved Git snapshots. A missing parent (including a
// shallow checkout) cannot establish that this is a later revision.
export function advances(root: string, earlier: string, later: string) {
  return (
    earlier !== later &&
    !!git(root, ["merge-base", "--is-ancestor", refName.parse(earlier), refName.parse(later)])
  )
}

export const patchLimit = 2 * 1024 * 1024
export type PatchInput = { origin: Patch["origin"]; bytes: Buffer }

// Generate one ordinary unified diff against an exact, unique fragment.
// No writes to the project, no regular expressions or project-supplied code.
export function controlPatch(root: string, sha: string, c: Control): PatchInput {
  const tree = git(root, ["ls-tree", "-z", sha, "--", c.path])?.toString()
  const blob = trackedFile(root, sha, c.path)
  if (!tree || !/^100(?:644|755) blob /.test(tree) || !blob || blob.includes(0))
    throw new InputError("The control needs a regular UTF-8 source file up to 1 MiB.")
  const text = blob.toString("utf8")
  if (!Buffer.from(text).equals(blob)) throw new InputError("This source file is not UTF-8.")
  const start = text.indexOf(c.before)
  if (start < 0 || text.indexOf(c.before, start + 1) >= 0)
    throw new InputError("The expected source fragment is missing or ambiguous. Update this control.")
  const index = text.slice(0, start).split("\n").length - 1
  const lines = text.split("\n")
  const newline = text.endsWith("\n")
  if (newline) lines.pop()
  const from = Math.max(0, index - 3),
    to = Math.min(lines.length, index + 4)
  const range = from + 1 + "," + (to - from)
  const diff = ["--- a/" + c.path, "+++ b/" + c.path, "@@ -" + range + " +" + range + " @@"]
  for (let i = from; i < to; i++) {
    const line = lines[i]!
    const emit = (s: string) => {
      diff.push(s)
      if (!newline && i === lines.length - 1) diff.push("\\ No newline at end of file")
    }
    if (i === index) {
      emit("-" + line)
      emit("+" + line.replace(c.before, () => c.after))
    } else emit(" " + line)
  }
  return { origin: "file", bytes: Buffer.from(diff.join("\n") + "\n") }
}

export function trackedPatch(root: string, base: Source): PatchInput {
  if (base.checkout !== base.commit)
    throw new InputError("Local edits can only be tested against the checked-out commit. Choose --ref HEAD.")
  if (git(root, ["ls-files", "-u", "-z"])?.length !== 0)
    throw new InputError("Resolve the checkout's merge conflicts before testing local edits.")
  const bytes = git(
    root,
    [
      "diff",
      "--no-color",
      "--no-ext-diff",
      "--no-textconv",
      "--no-renames",
      "--src-prefix=a/",
      "--dst-prefix=b/",
      "--binary",
      base.commit,
      "--",
    ],
    undefined,
    patchLimit,
  )
  if (!bytes) throw new InputError("Could not read the tracked changes within the 2 MiB limit.")
  if (base.commit !== commit(root, "HEAD")) throw new InputError("The checkout changed. Try again.")
  return { origin: "tracked", bytes }
}

// Use a disposable bare repository with read access to the project's objects.
// Only its private index and object database receive writes. Project hooks,
// attributes and smudge filters cannot run a checkout on the host.
export function withPatch<T>(
  root: string,
  sha: string,
  bytes: Buffer,
  visit: (repo: string, tree: string, files: number) => T,
  deadline = Infinity,
  parent = tmpdir(),
) {
  if (!bytes.length) throw new InputError("No changes to test. Untracked files are excluded.")
  if (bytes.length > patchLimit || bytes.includes(0) || bytes.includes("\nGIT binary patch"))
    throw new InputError("Choose a text patch of at most 2 MiB.")
  const objects = git(
    root,
    ["rev-parse", "--path-format=absolute", "--git-path", "objects"],
    undefined,
    undefined,
    deadline,
  )
    ?.toString()
    .replace(/\n$/, "")
  if (!objects || !isAbsolute(objects) || /[\r\n]/.test(objects))
    throw new InputError("Cannot locate the project's Git objects.")
  const dir = mkdtempSync(join(parent, "qa-index-"))
  try {
    const run = (args: string[], input?: Buffer) => git(dir, args, input, undefined, deadline)
    if (
      !run([
        "init",
        "-q",
        "--bare",
        "--template=",
        "--object-format=" + (sha.length === 64 ? "sha256" : "sha1"),
      ])
    )
      throw new InputError("Cannot create the temporary Git index.")
    writeFileSync(join(dir, "objects/info/alternates"), objects + "\n", { mode: 0o600, flag: "wx" })
    if (
      !run(["read-tree", sha]) ||
      !run(["apply", "--cached", "--whitespace=nowarn", "--no-unsafe-paths"], bytes)
    )
      throw new InputError("The patch could not be applied cleanly to the selected commit.")
    const tree = run(["write-tree"])?.toString().trim()
    const changed = run(["diff", "--cached", "--no-renames", "--name-only", "-z", sha, "--"])
    if (!tree || !/^[a-f0-9]{40}(?:[a-f0-9]{24})?$/.test(tree) || !changed?.length)
      throw new InputError("The patch produced no testable changes.")
    return visit(dir, tree, changed.toString().split("\0").length - 1)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

function within(root: string, name: string) {
  const path = relative(root, resolve(root, name))
  return !!path && path !== ".." && !path.startsWith("../") && !isAbsolute(path)
}

// Reconstruct the committed bytes rather than copying a checkout or applying
// export-ignore and export-subst. A symlink is never used as a parent directory.
export function materialize(
  root: string,
  sha: string,
  dest: string,
  deadline = Infinity,
  ready = () => true,
  input?: { tree: string; bytes: Buffer },
) {
  if (repository(root) !== root) throw new InputError("The registered checkout moved.")
  if (commit(root, sha) !== sha) throw new InputError("The pinned commit is no longer available.")
  if (input)
    return withPatch(
      root,
      sha,
      input.bytes,
      (repo, tree) => {
        if (tree !== input.tree) throw new InputError("The trial patch produced a different source tree.")
        writeTree(repo, tree, dest, deadline, ready)
      },
      deadline,
      dirname(dest),
    )
  writeTree(root, sha, dest, deadline, ready)
}

function writeTree(root: string, sha: string, dest: string, deadline: number, ready: () => boolean) {
  const listing = git(root, ["ls-tree", "-rlz", sha], undefined, undefined, deadline)
  if (!listing) throw new InputError("Could not list the pinned Git tree.")
  const entries = listing
    .toString()
    .split("\0")
    .filter(Boolean)
    .map((line) => {
      const parts = /^(100644|100755|120000) blob ([a-f0-9]+) +(\d+)\t(.+)$/s.exec(line)
      if (!parts) throw new InputError("Use a complete local Git tree without submodules.")
      const [, mode, oid, size, name] = parts
      if (
        !within(dest, name!) ||
        name!.split("/").some((x) => ["", ".", "..", ".git"].includes(x)) ||
        name!.includes("\uFFFD")
      )
        throw new InputError("The project contains an unsupported file path.")
      return { mode, oid: oid!, size: Number(size), name: name! }
    })
  if (entries.length > 50000 || entries.reduce((sum, e) => sum + e.size, 0) > 512 * 1024 * 1024)
    throw new InputError("The Git tree exceeds the local limit of 50,000 files or 512 MiB.")
  mkdirSync(dest, { mode: 0o700 })
  const links: [string, string][] = []
  for (let i = 0; i < entries.length;) {
    if (!ready()) throw new InputError("Stopped while reading the project.")
    let n = 0
    const from = i
    while (i < entries.length && i - from < 2000 && n < 8 * 1024 * 1024) n += entries[i++]!.size + 128
    const files = entries.slice(from, i)
    const raw = git(root, ["cat-file", "--batch"], files.map((e) => e.oid + "\n").join(""), n, deadline)
    if (!raw) throw new InputError("Some blobs are missing from the local checkout.")
    let offset = 0
    for (const { name, mode, size, oid } of files) {
      const header = oid + " blob " + size + "\n"
      if (
        raw.toString("ascii", offset, offset + header.length) !== header ||
        raw[offset + header.length + size] !== 10
      )
        throw new InputError("Git returned an incomplete file. Check the local object database.")
      offset += header.length
      const data = raw.subarray(offset, offset + size)
      offset += size + 1
      const p = join(dest, name)
      mkdirSync(dirname(p), { recursive: true, mode: 0o700 })
      if (mode === "120000") {
        const to = data.toString()
        if (isAbsolute(to) || !within(dest, resolve(dirname(p), to)))
          throw new InputError("This project links outside its checkout.")
        links.push([to, p])
      } else {
        writeFileSync(p, data, { mode: mode === "100755" ? 0o700 : 0o600, flag: "wx" })
      }
    }
  }
  for (const [target, link] of links) symlinkSync(target, link)
}

const oid = /^[0-9a-f]{40}(?:[0-9a-f]{24})?$/
// Newest first, including the selected revision. Sixteen midpoint probes
// can cover at most 2^16 edges. Ignore a merge's other parents.
export function ancestors(root: string, later: string) {
  if (!oid.test(later)) throw new InputError("Choose a full commit ID.")
  if (repository(root) !== root) throw new InputError("The registered checkout moved.")
  const history = git(root, ["rev-list", "--first-parent", "--max-count=65537", later, "--"])
    ?.toString()
    .trim()
    .split("\n")
  if (!history || history[0] !== later || history.some((sha) => !oid.test(sha)))
    throw new InputError("The local first-parent history is unavailable.")
  return history
}

// The search walks the bounded interval oldest first, including both ends.
export function firstParents(root: string, earlier: string, later: string) {
  if (!oid.test(earlier) || earlier.length !== later.length || earlier === later)
    throw new InputError("Choose two distinct full commit IDs.")
  const history = ancestors(root, later)
  const index = history.indexOf(earlier)
  if (index < 1)
    throw new InputError(
      "The passing reference must be on the local first-parent history within 65,536 commits. No fetch was attempted.",
    )
  return history.slice(0, index + 1).reverse()
}
