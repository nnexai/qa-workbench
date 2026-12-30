import { spawn } from "node:child_process"
import { createHash, randomUUID } from "node:crypto"
import { constants, closeSync, fstatSync, openSync, readSync } from "node:fs"
import { join } from "node:path"
import { parse as csv } from "csv-parse/sync"
import { adapterDir } from "./local.ts"
import { mediaType, type Source, type SourceInfo } from "./evidence-spec.ts"
import { InputError, type Profile } from "./model.ts"
import { DuplicateField, parseJson } from "./request-json.ts"

export const maxBytes = 1_048_576
const timeout = 8_000
const limitMessage = "The source exceeded the 1 MiB evidence limit."
// Fetch can return undecoded bytes for unknown codings. In particular,
// Node 22's bundled Undici 6 passes zstd through even when zlib supports it.
const decodedCodings = new Set(["br", "gzip", "x-gzip", "deflate"])
if (Number.parseInt(process.versions.undici ?? "0", 10) >= 7) decodedCodings.add("zstd")
type ResponseInfo = { status?: number; mediaType?: string; ms?: number }
type Payload = ResponseInfo & { bytes: Buffer; format: "json" | "text" | "csv" }
export type Snapshot = ResponseInfo & {
  format: Payload["format"]
  id: string
  at: string
  bytes?: number
  document: () => unknown
}

export function sources(profile: Profile, builtin = false): Record<string, Source> {
  if (builtin) return {}
  return {
    ...(profile.url
      ? {
          entry: {
            kind: "http" as const,
            path: "",
            title: "Target URL",
            note: "The exact supplied URL, using an independent guest GET.",
          },
        }
      : {}),
    ...profile.sources,
  }
}

export function describeSources(profile: Profile, builtin = false): SourceInfo[] {
  return Object.entries(sources(profile, builtin)).map(([name, s]) => ({
    name,
    title: s.title,
    kind: s.kind,
    format: s.kind === "adapter" ? "json" : s.format,
    note: s.note,
    showValues: !!s.showValues,
  }))
}

// Files are live evidence, not copied into a plan. Never follow a final
// symlink or block on a FIFO. Check the descriptor after opening the file.
export function readBoundedFile(path: string): Buffer {
  let fd: number | undefined
  try {
    fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
    const stat = fstatSync(fd)
    if (!stat.isFile()) throw new InputError("The configured source is not a regular file.")
    if (stat.size > maxBytes) throw new InputError(limitMessage)
    const bytes = Buffer.alloc(stat.size)
    let offset = 0
    while (offset < bytes.length) {
      const n = readSync(fd, bytes, offset, bytes.length - offset, null)
      if (!n) break
      offset += n
    }
    const after = fstatSync(fd)
    if (offset !== bytes.length || after.size !== stat.size || after.mtimeMs !== stat.mtimeMs)
      throw new InputError("The file changed while it was being read. Wait for the export to finish.")
    return bytes
  } catch (e) {
    if (e instanceof InputError) throw e
    throw new InputError("The source file could not be opened. Check its location and permissions.")
  } finally {
    if (fd !== undefined) closeSync(fd)
  }
}

function installedModule(source: Extract<Source, { kind: "adapter" }>) {
  try {
    return readBoundedFile(join(adapterDir, source.module))
  } catch {
    throw new InputError("A trusted source adapter is unavailable. Check the local adapters folder.")
  }
}

// Include the exact single-file adapter implementation in approval and replay
// identity. A changed data document, on the other hand, is what we want to measure.
export function adapterVersion(source: Source) {
  if (source.kind === "adapter") return createHash("sha256").update(installedModule(source)).digest("hex")
}

export function responseFormat(format: Payload["format"] | undefined, mime?: string): Payload["format"] {
  return format ?? (mime === "text/csv" ? "csv" : /[+/]json$/.test(mime ?? "") ? "json" : "text")
}

async function http(
  source: Extract<Source, { kind: "http" }>,
  profile: Profile,
  signal: AbortSignal,
): Promise<Payload> {
  if (!profile.url) throw new InputError("This environment has no site address.")
  const base = new URL(profile.url)
  const url = source.path ? new URL(source.path, base.origin) : base
  if (url.origin !== base.origin) throw new InputError("The evidence address is outside the configured site.")
  // This is a new guest read. It gets neither Chrome cookies nor the account
  // storage, and never follows a redirect to another page or origin.
  const start = performance.now()
  const response = await fetch(url, {
    method: "GET",
    credentials: "omit",
    redirect: "manual",
    cache: "no-store",
    signal,
  })
  const header = response.headers.get("content-type") ?? ""
  // Fetch joins repeated header lines with a comma. A quoted parameter can
  // also contain a comma, which is not an additional media type.
  const multiple = header.replace(/"(?:\\.|[^"\\])*"/g, "").includes(",")
  const mime = multiple ? undefined : mediaType(header.split(";", 1)[0]!)
  const format = responseFormat(source.format, mime)
  const parts: Buffer[] = []
  let count = 0
  if (response.body) {
    const reader = response.body.getReader()
    try {
      const coding = response.headers.get("content-encoding")?.trim().toLowerCase()
      if (coding && coding !== "identity" && !coding.split(",").every((c) => decodedCodings.has(c.trim())))
        throw new InputError("The response used an unsupported content encoding.")
      if (Number(response.headers.get("content-length")) > maxBytes) throw new InputError(limitMessage)
      while (true) {
        const { value, done } = await reader.read()
        if (done) break
        count += value.byteLength
        if (count > maxBytes) throw new InputError(limitMessage)
        parts.push(Buffer.from(value))
      }
    } catch (e) {
      await reader.cancel().catch(() => {})
      throw e
    }
  }
  // fetch resolves at headers. Count the decoded stream through its final byte,
  // excluding UTF-8 conversion, document parsing and the individual comparisons.
  const ms = Math.ceil(performance.now() - start)
  return { bytes: Buffer.concat(parts, count), format, status: response.status, mediaType: mime, ms }
}

// A local adapter is trusted code installed by the workspace owner. It runs
// once, with no request text, agent arguments, auth files or inherited secrets
// supplied by the runner. It emits one JSON value, never a QA verdict.
function adapter(
  source: Extract<Source, { kind: "adapter" }>,
  signal: AbortSignal,
  approved?: string,
): Promise<Payload> {
  const code = installedModule(source)
  if (!approved || createHash("sha256").update(code).digest("hex") !== approved)
    throw new InputError("The source adapter changed after planning. Review a new plan.")
  signal.throwIfAborted()
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, ["--input-type=module", "-"], {
      cwd: adapterDir,
      detached: true,
      env: { PATH: process.env.PATH, LANG: "en_US.UTF-8" },
      stdio: ["pipe", "pipe", "ignore"],
    })
    let done = false
    const chunks: Buffer[] = []
    let count = 0
    function finish(error?: string) {
      if (done) return
      done = true
      signal.removeEventListener("abort", stop)
      if (child.pid) {
        try {
          process.kill(-child.pid, "SIGKILL")
        } catch {
          /* No remaining processes in this group. */
        }
      }
      if (error) reject(new InputError(error))
      else resolve({ bytes: Buffer.concat(chunks), format: "json" })
    }
    const stop = () => finish("The adapter did not complete within its time budget.")
    signal.addEventListener("abort", stop, { once: true })
    child.stdin.on("error", () => {})
    child.stdout.on("data", (buf: Buffer) => {
      count += buf.length
      if (count > maxBytes) finish(limitMessage)
      else chunks.push(buf)
    })
    child.once("error", () => finish("The local adapter could not start."))
    child.once("close", (code) =>
      finish(code === 0 ? undefined : "The local adapter exited without a successful result."),
    )
    child.stdin.end(code)
  })
}

export function decode({ bytes, format }: Payload): unknown {
  try {
    const text = new TextDecoder("utf-8", { fatal: true }).decode(bytes)
    if (format === "text") return text
    if (format === "json") return parseJson(text)
    let header = false
    const rows = csv(text, {
      columns(names: string[]) {
        if (
          !names.length ||
          names.length > 256 ||
          names.some((n) => !n.trim() || Object.hasOwn(Object.prototype, n) || n === "prototype") ||
          new Set(names).size !== names.length
        )
          throw new Error()
        header = true
        return names
      },
      skip_empty_lines: true,
      max_record_size: 64 * 1024,
      on_record: (r: unknown, ctx: { records: number }) => {
        if (ctx.records > 10000) throw new Error()
        return r
      },
    })
    if (!header) throw new Error()
    return rows
  } catch (e) {
    if (e instanceof DuplicateField)
      throw new InputError("The JSON source repeated a field name in one object.")
    throw new InputError(
      format === "csv"
        ? "Could not read the CSV. Use unique headers and consistent columns."
        : "The source did not return valid UTF-8 " + (format === "json" ? "JSON." : "text."),
    )
  }
}

// A registered Android debug build may consume the exact JSON octets. Do
// not round-trip numbers through JS or pass any response headers or cookies.
export async function readGuestJson(profile: Profile, source: Extract<Source, { kind: "http" }>, signal: AbortSignal) {
  const scope = AbortSignal.any([signal, AbortSignal.timeout(timeout)])
  scope.throwIfAborted()
  const data = await http(source, profile, scope)
  scope.throwIfAborted()
  if (data.status !== 200 || data.format !== "json" || !/[+/]json$/.test(data.mediaType ?? "") ||
      data.bytes.length > 256 * 1024)
    throw new InputError("The Android endpoint must return HTTP 200 and at most 256 KiB of JSON.")
  decode(data)
  return data.bytes
}

export async function readSource(
  profile: Profile,
  source: Source,
  signal: AbortSignal,
  approved?: string,
): Promise<Snapshot> {
  const deadline = AbortSignal.timeout(timeout)
  const scope = AbortSignal.any([signal, deadline])
  scope.throwIfAborted()
  try {
    const data: Payload =
      source.kind === "http"
        ? await http(source, profile, scope)
        : source.kind === "file"
          ? { bytes: readBoundedFile(source.file), format: source.format, status: undefined }
          : await adapter(source, scope, approved)
    scope.throwIfAborted()
    let parsed: unknown
    let invalid: unknown
    return {
      id: randomUUID(),
      at: new Date().toISOString(),
      status: data.status,
      ms: data.ms,
      bytes: data.status === undefined ? undefined : data.bytes.length,
      mediaType: data.mediaType,
      format: data.format,
      document() {
        if (invalid) throw invalid
        if (parsed === undefined) {
          try {
            parsed = decode(data)
          } catch (e) {
            invalid = e
            throw e
          }
        }
        return parsed
      },
    }
  } catch (e) {
    signal.throwIfAborted()
    if (deadline.aborted) throw new InputError("The source did not respond within eight seconds.")
    if (e instanceof InputError) throw e
    throw new InputError("The source could not be reached. Check the target and its availability.")
  }
}
