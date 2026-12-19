import type { DataSelection, Environment, DataDetails } from "./model.ts"

export function selectedNames(value?: DataSelection) {
  return typeof value === "string" ? [value] : (value ?? [])
}

export function selection(value: string[]): DataSelection {
  return value.length === 1 ? value[0]! : value
}

export function selectedTitle(env: Environment, name: string) {
  return env.dataInfo?.[name]?.title || name
}

// Only data intentionally shared with agent tests is offered. Existing
// non-default entries remain opt-in.
export function available(info: DataDetails | undefined, previousDefault: boolean) {
  return info?.access === "available" || (!info?.access && previousDefault)
}
export function availableNames(env: Environment) {
  return env.fixtures.filter((id) => available(env.dataInfo?.[id], id === env.defaultFixture))
}

export function sameSelection(a?: DataSelection, b?: DataSelection) {
  return selectedNames(a).slice().sort().join() === selectedNames(b).slice().sort().join()
}

// A display name is for people. The CLI and saved plans use a stable local key.
export function setupKey(title: string, fallback: string) {
  const name = title
    .normalize("NFKD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
  if (!name) return fallback
  return (/^[a-z]/.test(name) && !Object.hasOwn(Object.prototype, name) ? name : fallback + "-" + name)
    .slice(0, 48)
    .replace(/-+$/g, "")
}

export function conflict(names: string[], fields: Record<string, string[]>) {
  const seen = new Map<string, string>()
  for (const name of names)
    for (const field of fields[name] ?? []) {
      const first = seen.get(field)
      if (first) return { first, second: name, field }
      seen.set(field, name)
    }
}
