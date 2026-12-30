import { Worker } from "node:worker_threads"
import { z } from "zod"
import { InputError, key } from "./model.ts"
import { previewImport, saveImport, type ImportPreview } from "./openapi-import.ts"
import { tooLarge, webLimits } from "./openapi-limits.ts"
import { serverPathNote, type Contract } from "./openapi.ts"

const documentLimit = webLimits.mebibytes * 1024 ** 2
/** Escaping quotes and line breaks can double the document inside the request. */
export const openapiBody = 2 * documentLimit + 128 * 1024
const seconds = 10
const shownFields = 40

const input = z.strictObject({
  target: key,
  /** The text of the chosen file. A path or an address is never accepted. */
  document: z.string(),
  basePath: z.string().max(1024).optional(),
  prefix: key.optional(),
  paths: z.array(z.string().max(1024)).min(1).optional(),
})
const saving = z.strictObject({ input, expect: z.string().regex(/^[0-9a-f]{64}$/) })

// A small document can still describe a very large contract. Read it beside
// the server, so that other pages keep working and a slow one can be stopped.
let pending = 0
async function readDocument(document: string, basePath: string | undefined, signal: AbortSignal) {
  if (pending >= 2) throw new InputError("Other documents are being read. Try again shortly.")
  signal.throwIfAborted()
  const worker = new Worker(new URL("./openapi-worker.ts", import.meta.url), {
    workerData: { document, basePath },
    execArgv: [],
  })
  pending++
  const abort = () => void worker.terminate()
  signal.addEventListener("abort", abort, { once: true })
  const timer = setTimeout(abort, seconds * 1000)
  try {
    return await new Promise<Contract>((resolve, reject) => {
      worker.once("message", (m) => (m.error ? reject(new InputError(m.error)) : resolve(m.result)))
      worker.once("error", () => reject(new InputError("The document could not be read. Nothing was saved.")))
      worker.once("exit", () =>
        reject(new InputError("The document is too complex to read here. Nothing was saved. Remove the parts you do not test, or run qa openapi in a terminal.")),
      )
    })
  } finally {
    clearTimeout(timer)
    signal.removeEventListener("abort", abort)
    await worker.terminate()
    pending--
  }
}

async function options({ document, ...rest }: z.infer<typeof input>, signal: AbortSignal) {
  if (Buffer.byteLength(document) > documentLimit) throw new InputError(tooLarge(rest.target))
  if (rest.paths && rest.paths.length > webLimits.endpoints)
    throw new InputError("Choose up to " + webLimits.endpoints + " endpoints at a time.")
  return { ...rest, contract: await readDocument(document, rest.basePath, signal) }
}

// The stamp covers the full preview. Only what the page shows is shortened.
function present(preview: ImportPreview): ImportPreview {
  return {
    ...preview,
    notes: preview.notes.map((n) =>
      n === serverPathNote
        ? "The document lists a server with a path. Servers are ignored. Enter that path as the base path if this site needs it."
        : n,
    ),
    selected: preview.selected?.map((row) => ({
      ...row,
      notes: row.notes.map((n) =>
        n.fields && n.fields.length > shownFields
          ? { ...n, fields: n.fields.slice(0, shownFields), count: n.fields.length }
          : n,
      ),
    })),
  }
}

/** Review or save an import. Each request brings the document, which is never stored. */
export async function openapiPost(path: string, raw: unknown, signal: AbortSignal) {
  if (path === "/api/openapi/review") return present(await previewImport(await options(input.parse(raw), signal)))
  if (path !== "/api/openapi/save") throw new InputError("Unknown operation.")
  const { input: reviewed, expect } = saving.parse(raw)
  const read = await options(reviewed, signal)
  // A closed page has not seen the result. Leave the workspace as it was.
  signal.throwIfAborted()
  const { environment, selected = [] } = await saveImport(read, expect)
  return {
    environment,
    tests: selected.map(({ path, test, state }) => ({ path, test, saved: state === "new" })),
  }
}
