import type { Environment } from "../src/model.ts"
import type { Release } from "../src/verify/release-guard.ts"

export type ReleaseChoice = { source: string; path: string; expected: string; wait: number }
export const newRelease = (expected = ""): ReleaseChoice => ({ source: "entry", path: "/version", expected, wait: 0 })
export const releaseInput = ({ source, path, expected, wait }: ReleaseChoice) => ({
  release: { source, path, expected },
  waitSeconds: wait || undefined,
})

// Carry the exact tests and endpoint of a report to the app page. The new ID is
// never filled in, so nothing can run until someone names the other release.
export function releaseLink(site: string, tests: string[], { source, path, expected }: Release, wait = 0) {
  const query = new URLSearchParams({ source, path, previous: expected })
  if (wait) query.set("wait", String(wait))
  return "#runs/deployment/" + site + "/" + tests.join(",") + "?" + query
}
export function releaseFrom(search = "") {
  const query = new URLSearchParams(search)
  const previous = query.get("previous")
  if (!previous) return
  const wait = Number(query.get("wait"))
  return {
    previous,
    choice: {
      source: query.get("source") || "entry", path: query.get("path") || "/version", expected: "",
      wait: Number.isInteger(wait) && wait > 0 && wait <= 600 ? wait : 0,
    } satisfies ReleaseChoice,
  }
}

const waits = [
  [0, "Check immediately"],
  [30, "Up to 30 seconds"],
  [120, "Up to 2 minutes"],
  [600, "Up to 10 minutes"],
] as const

export function ReleaseFields({
  sources = [],
  value,
  previous,
  disabled,
  onChange,
}: {
  sources?: Environment["sources"]
  value: ReleaseChoice
  // The release of the report that led here.
  previous?: string
  disabled: boolean
  onChange: (value: ReleaseChoice) => void
}) {
  const { source, path, expected, wait } = value
  const options = sources.filter((s) => s.kind === "http" && (!s.format || s.format === "json"))
  const change = (part: Partial<ReleaseChoice>) => onChange({ ...value, ...part })
  return (
    <fieldset disabled={disabled}>
      <p class="muted small">Read a public JSON field before and after the tests. A different ID at either check prevents a pass.</p>
      <label>Release endpoint
        <select value={source} onChange={(e) => change({ source: e.currentTarget.value })}>
          {options.map((s) => <option key={s.name} value={s.name}>{s.name} · {s.title}</option>)}
          {/* A loaded file can name a source that this machine does not have. */}
          {!options.some((s) => s.name === source) && <option value={source}>{source}</option>}
        </select>
      </label>
      <label>JSON pointer
        <input value={path} maxLength={350} onInput={(e) => change({ path: e.currentTarget.value })} />
      </label>
      {previous && <p class="small" id="previous-release">The earlier report expected <b>{previous}</b>. Enter the release to test now.</p>}
      <label>Expected release ID
        <input value={expected} placeholder="For example, 2.4.0" maxLength={128}
          id={previous && "next-release"} aria-describedby={previous && "previous-release"}
          autoComplete="off" onInput={(e) => change({ expected: e.currentTarget.value })} />
      </label>
      <p class="muted small">Use a public version or commit. This value appears in reports.</p>
      <label>Wait for rollout
        <select value={String(wait)} onChange={(e) => change({ wait: Number(e.currentTarget.value) })}>
          {waits.map(([seconds, label]) => <option value={String(seconds)}>{label}</option>)}
          {!waits.some(([seconds]) => seconds === wait) && <option value={String(wait)}>Up to {wait} seconds</option>}
        </select>
      </label>
    </fieldset>
  )
}
