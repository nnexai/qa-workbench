import { unzipSync, zipSync } from "fflate"
import { InputError } from "./model.ts"
import { parseJson } from "./request-json.ts"

export type Files = Record<string, Uint8Array>
export const bundleLimit = 96 * 1024 * 1024
export const fileLimit = 8 * 1024 * 1024
export const maxFiles = 8192

// One reproducible, uncompressed ZIP layout. Reject compressed input before
// inflation and check local headers as well as payloads when reading it back.
export function pack(files: Files) {
  const data = zipSync(files, { level: 0, mtime: new Date(2000, 0, 1) })
  return Buffer.from(data.buffer, data.byteOffset, data.byteLength)
}

export function unpack(buffer: Buffer, safeName: (s: string) => boolean) {
  if (buffer.length > bundleLimit || buffer.length < 22) throw new InputError("Invalid bundle size.")
  const seen = new Set<string>()
  let total = 0
  const files = unzipSync(buffer, {
    filter: (f) => {
      total += f.originalSize
      if (
        f.compression ||
        f.attrs ||
        f.size !== f.originalSize ||
        f.size <= 0 ||
        f.size > fileLimit ||
        total > bundleLimit ||
        !safeName(f.name) ||
        seen.has(f.name) ||
        seen.size >= maxFiles
      )
        throw new InputError("Unsupported, duplicate or oversized ZIP entry.")
      seen.add(f.name)
      return true
    },
  })
  const json = (path: string) => parseJson(new TextDecoder("utf-8", { fatal: true }).decode(files[path]))
  function checkHeaders() {
    if (!buffer.equals(pack(files))) throw new InputError("The original ZIP headers or checksums changed.")
  }
  return { files, seen, json, checkHeaders }
}
