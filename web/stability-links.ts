import type { Request } from "../src/stability/scope.ts"

export const home = "#runs/stability"

// The address carries the exact tests and release. A test saved later never
// widens a link that someone kept.
export function planLink({ environment, tests, title, release }: Request, runs?: number) {
  const query = new URLSearchParams()
  if (tests) query.set("tests", tests.join(","))
  if (title) query.set("title", title)
  if (release) {
    query.set("release", release.expected)
    query.set("source", release.source)
    query.set("path", release.path)
  }
  if (runs) query.set("runs", String(runs))
  return home + "/plan/" + environment + "?" + query
}
export function planRequest(environment: string, search: string): { request: Request; runs: number } {
  const query = new URLSearchParams(search)
  const get = (name: string) => query.get(name) ?? undefined
  const expected = get("release")
  const runs = Number(get("runs"))
  return {
    request: {
      environment,
      tests: get("tests")?.split(","),
      title: get("title"),
      release: expected === undefined ? undefined : { source: get("source") ?? "entry", path: get("path") ?? "/version", expected },
    },
    runs: [2, 3, 4, 5].includes(runs) ? runs : 3,
  }
}

export const resultsLink = (ids: string[], runs: number) => home + "/results/" + ids.join(",") + "/" + runs

// Accept report IDs, report links and the address of an earlier series. The
// address also says how many runs were planned, so that lost ones stay visible.
export function pastedReports(text: string) {
  const found = text.toLowerCase().match(/[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}/g) ?? []
  const planned = [...text.matchAll(/\/results\/[0-9a-f,-]+\/([2-5])(?!\w)/gi)].map((m) => Number(m[1]))
  const ids = [...new Set(found)]
  return { ids, series: planned.length > 0, runs: Math.max(2, ids.length, ...planned) }
}
