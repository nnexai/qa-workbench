import { readFileSync } from "node:fs"
import { parseArgs } from "node:util"
import { InputError } from "./model.ts"

export function cliArgs<const S extends string, const B extends string>(
  args: string[],
  strings: readonly S[],
  flags: readonly B[],
) {
  const options = Object.fromEntries([
    ...strings.map((name) => [name, { type: "string" as const }]),
    ...[...flags, "json"].map((name) => [name, { type: "boolean" as const }]),
  ])
  const { values, positionals } = parseArgs({ args, allowPositionals: true, options })
  const v = values as Partial<Record<S, string> & Record<B | "json", boolean>>
  return { v, p: positionals, only: (...keys: (S | B)[]) => onlyOptions(v, keys) }
}

export function onlyOptions(v: object, allowed: string[]) {
  const extra = Object.keys(v).find((key) => key !== "json" && !allowed.includes(key))
  if (extra) throw new InputError("Unexpected --" + extra + " for this operation. See --help.")
}

export function readText(path: string) {
  try {
    if (path === "-" && process.stdin.isTTY) throw new Error()
    return readFileSync(path === "-" ? 0 : path, "utf8")
  } catch {
    throw new InputError("Provide a readable file or use - for piped input.")
  }
}

export function jsonInput(path: string): unknown {
  const text = readText(path)
  try {
    return JSON.parse(text)
  } catch {
    throw new InputError("Expected valid JSON. Check the command's --help for the input shape.")
  }
}

export function objectInput(path: string) {
  const obj = jsonInput(path)
  if (!obj || typeof obj !== "object" || Array.isArray(obj))
    throw new InputError("Expected a JSON object. See --help for the accepted fields.")
  return obj as Record<string, unknown>
}

export function csv(value: string) {
  const values = value.split(",").map((s) => s.trim())
  if (values.some((s) => !s) || new Set(values).size !== values.length)
    throw new InputError("Provide a comma-separated list without empty or duplicate names.")
  return values
}

export function count(value: string | undefined, fallback: number, max: number) {
  const n = Number(value ?? fallback)
  if (!Number.isInteger(n) || n <= 0 || n > max) throw new InputError("Choose a count from 1 to " + max + ".")
  return n
}
