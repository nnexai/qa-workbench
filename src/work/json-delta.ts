import { parseJson } from "../request-json.ts"

export const jsonLimit = 256 * 1024
type Row = { path: string; left?: string; right?: string }
export type JsonDelta = { rows: Row[]; notice?: string }

// Small, local explanation only. The exact byte comparison and original
// evidence stay authoritative even if two parsed values look identical.
export function jsonDelta(a: string, b: string): JsonDelta {
  const rows: Row[] = []
  const cut = (s: string) => (s.length <= 240 ? s : s.slice(0, 230) + "…")
  const preview = (v: unknown) => {
    if (v === undefined) return
    if (typeof v === "number" && (!Number.isFinite(v) || (Number.isInteger(v) && !Number.isSafeInteger(v))))
      return "Number outside the safe range · see original"
    if (Object.is(v, -0)) return "-0"
    if (Array.isArray(v)) return "Array (" + v.length + ")"
    if (v && typeof v === "object") return "Object (" + Object.keys(v).length + " fields)"
    return cut(JSON.stringify(v))
  }
  const fields = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object"
  let seen = 0,
    limited = false
  function visit(path: string, left: unknown, right: unknown, level: number) {
    if (limited) return
    if (++seen > 6000 || level > 24 || path.length > 500 || rows.length === 50) {
      limited = true
      return
    }
    if (Object.is(left, right)) return
    if (fields(left) && fields(right) && Array.isArray(left) === Array.isArray(right)) {
      for (const name of new Set([...Object.keys(left), ...Object.keys(right)])) {
        const key = name.replaceAll("~", "~0").replaceAll("/", "~1")
        visit(
          path + "/" + key,
          Object.hasOwn(left, name) ? left[name] : undefined,
          Object.hasOwn(right, name) ? right[name] : undefined,
          level + 1,
        )
        if (limited) break
      }
    } else rows.push({ path, left: preview(left), right: preview(right) })
  }
  try {
    if (a.length > jsonLimit || b.length > jsonLimit)
      return { rows, notice: "File too large for a field preview." }
    visit("", parseJson(a), parseJson(b), 0)
  } catch {
    return { rows: [], notice: "Cannot compare these as JSON with unique field names." }
  }
  const notice = limited
    ? "Partial preview. Open both files for all fields."
    : !rows.length && a !== b
      ? "Different bytes. No change in the parsed fields. Check formatting, field order and number precision."
      : undefined
  return { rows, notice }
}
