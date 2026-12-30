import { apkHeader } from "../src/android/apk-input.ts"

/** No readable answer arrived. The host may or may not have finished. */
export class Unanswered extends Error {}

/** Set inBody for details that are too large or private for a header. They go in front of the file. */
export async function sendApk<T>(step: string, file: File, input: object, signal: AbortSignal, inBody = false) {
  const text = JSON.stringify(input)
  const details = new TextEncoder().encode(text)
  const res = await fetch("/api/android/import/" + step, {
    method: "POST",
    signal,
    body: inBody ? new Blob([details, file]) : file,
    headers: {
      "Content-Type": "application/octet-stream",
      "X-QA-Key": document.querySelector<HTMLMetaElement>('meta[name="qa-key"]')!.content,
      [apkHeader]: inBody ? String(details.length) : encodeURIComponent(text),
    },
  }).catch(() => {
    throw new Unanswered("The APK could not be sent. If the file changed or moved, choose it again.")
  })
  const data = await res.json().catch(() => {
    throw new Unanswered("The answer from Workbench was interrupted. Try again.")
  })
  if (!res.ok) throw new Error(data.error || "Request failed.")
  return data as T
}

export const apkSize = (size: number) => Math.max(0.1, size / 1024 ** 2).toFixed(1) + " MB"
