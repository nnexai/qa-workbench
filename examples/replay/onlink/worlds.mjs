// These top-level tests use the same opening time and postsAreUp predicate.
// File and test name identify a case even when several widths share a line.
const cases = new Map([
  ["knock-knock-320", "next-door"],
  ["knock-knock-390", "next-door"],
  ["knock-knock-1440", "next-door"],
  ["somebody-on-your-line-390", "overdub"],
  ["somebody-on-your-line-1440", "overdub"],
  ["nobody-home", "overdub"],
  ["ring-for-a-stranger", "extension"],
  ["ring-the-wheelhouse", "extension"],
  ["ring-on-a-small-phone", "extension"],
  ["find-the-phone-320", "extension"],
  ["find-the-phone-1440", "extension"],
])
export function identify(file, name) {
  if (!cases.has(name) || file !== "/work/test/network-" + cases.get(name) + ".e2e.mjs")
    throw Error("Unexpected Onlink test. Review the world selection rules first.")
  return name
}

export function checked(worlds) {
  if (!worlds || typeof worlds !== "object" || Object.keys(worlds).length !== cases.size)
    throw Error("Expected one world for each of the " + cases.size + " Onlink tests.")
  const sorted = {}
  for (const name of cases.keys()) {
    const id = worlds[name]
    if (
      typeof id !== "string" ||
      !/^[0-9a-f]{8}-0000-4000-8000-000000000000$/.test(id) ||
      !parseInt(id, 16) ||
      parseInt(id, 16) > 1_000_499
    )
      throw Error("Missing or invalid Onlink world for " + name)
    sorted[name] = id
  }
  return sorted
}

// Keep standard TAP on stdout. Node emits t.diagnostic after each result,
// including a failed hook. Files can finish in either order.
export default async function* report(source) {
  const latest = new Map()
  const worlds = {}
  for await (const { type, data } of source) {
    if (type === "test:start") latest.delete(data.file)
    if (type === "test:pass" || type === "test:fail") {
      const name = identify(data.file, data.name)
      if (data.nesting || data.skip || data.todo || Object.hasOwn(worlds, name))
        throw Error("Ambiguous or skipped Onlink test.")
      worlds[name] = null
      latest.set(data.file, { name, line: data.line })
    }
    if (type === "test:diagnostic" && data.message.startsWith("world · ")) {
      const item = latest.get(data.file)
      if (!item || data.nesting || data.line !== item.line || worlds[item.name] !== null)
        throw Error("Ambiguous Onlink world diagnostic.")
      worlds[item.name] = data.message.slice("world · ".length)
    }
  }
  yield JSON.stringify(checked(worlds)) + "\n"
}
