import { md } from "./handoff.ts"
import { portableText } from "./work/export.ts"

export const parts = (...values: (string | false | undefined)[]) => values.filter(Boolean).join(" · ")
export const count = (n: number, unit: string) => n + " " + unit + (n === 1 ? "" : "s")
export const code = (s: string) => "`" + s + "`"
export const show = (id: string) => code("qa work show " + id + " --summary")
export const short = (s: string, limit = 120) => {
  const first = portableText(s)
    .split(/[\r\n\u2028\u2029]/, 1)[0]!
    .replace(/[\p{Cc}\p{Cf}]/gu, " ")
    .trim()
  return md(first.length > limit ? first.slice(0, limit) + "…" : first)
}
export const sample = (names: string[], total = names.length) =>
  names
    .slice(0, 3)
    .map((name) => short(name, 80))
    .join(", ") + (total > 3 ? " +" + (total - 3) + " more" : "")
