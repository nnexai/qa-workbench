import { readFileSync } from "node:fs"
import { parseArgs } from "node:util"
import { InputError } from "./model.ts"
import { DuplicateField, parseJson } from "./request-json.ts"

export function cliArgs<const S extends string, const B extends string>(
  args: string[],
  strings: readonly S[],
  flags: readonly B[],
) {
  const options = Object.fromEntries([
    ...strings.map((name) => [name, { type: "string" as const }]),
    ...[...flags, "json"].map((name) => [name, { type: "boolean" as const }]),
  ])
  const { values, positionals, tokens } = parseArgs({ args, allowPositionals: true, options, tokens: true })
  // parseArgs otherwise silently replaces a previous value. A repeated
  // --checks, --file or --collection could drop part of a requested run.
  const seen = new Set<string>()
  for (const token of tokens) {
    if (token.kind !== "option" || token.value === undefined) continue
    if (seen.has(token.name))
      throw new InputError("Supply --" + token.name + " once. See --help for list syntax.")
    seen.add(token.name)
  }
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
    return parseJson(text)
  } catch (e) {
    if (e instanceof DuplicateField) throw new InputError(e.message)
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
