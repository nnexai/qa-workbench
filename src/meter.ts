import { appendFileSync, existsSync, mkdirSync, readFileSync, readdirSync } from "node:fs"
import { join } from "node:path"
import { createHash } from "node:crypto"
import { dataDir, root } from "./local.ts"
import { breakdown, usageTotals, type Span } from "./metrics.ts"

const ledger = join(dataDir, "usage")
// Preview calls can cost tokens even when a plan is discarded or fails. Keep
// only numerical receipts, model configuration and opaque IDs in this ledger.
export function receipt(span: Span) {
  if (span.kind !== "model") return
  mkdirSync(ledger, { recursive: true, mode: 0o700 })
  const file = join(ledger, new Date(span.at).toISOString().slice(0, 7) + ".jsonl")
  appendFileSync(file, JSON.stringify(span) + "\n", { mode: 0o600 })
}
export function localUsage(since: number) {
  const entries: Span[] = []
  let unreadable = 0
  if (existsSync(ledger))
    for (const file of readdirSync(ledger).filter((f) => /^\d{4}-\d\d\.jsonl$/.test(f))) {
      const lines = readFileSync(join(ledger, file), "utf8").split("\n")
      for (const line of lines) {
        if (!line) continue
        try {
          const entry = JSON.parse(line)
          if (entry.kind === "model" && entry.at >= since) entries.push(entry)
        } catch {
          unreadable++
        }
      }
    }
  return {
    since: new Date(since).toISOString(),
    unreadable,
    usage: usageTotals(entries),
    roles: breakdown(entries).map(({ role, usage, modelMs }) => ({ role, usage, modelMs })),
    models: [...new Set(entries.map((s) => s.model))].map((model) => ({
      model,
      usage: usageTotals(entries.filter((s) => s.model === model)),
    })),
  }
}
export function runtimeVersion() {
  const hash = createHash("sha256")
  for (const name of readdirSync(join(root, "src")).sort()) {
    if (/\.(ts|mjs|cjs|py)$/.test(name)) hash.update(name).update(readFileSync(join(root, "src", name)))
  }
  hash.update(readFileSync(join(root, "package-lock.json")))
  return hash.digest("hex").slice(0, 16)
}
