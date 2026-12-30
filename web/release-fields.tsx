import type { Environment } from "../src/model.ts"

export type ReleaseChoice = { source: string; path: string; expected: string; wait: number }
export const newRelease = (expected = ""): ReleaseChoice => ({ source: "entry", path: "/version", expected, wait: 0 })
export const releaseInput = ({ source, path, expected, wait }: ReleaseChoice) => ({
  release: { source, path, expected },
  waitSeconds: wait || undefined,
})

const waits = [
  [0, "Check immediately"],
  [30, "Up to 30 seconds"],
  [120, "Up to 2 minutes"],
  [600, "Up to 10 minutes"],
] as const

export function ReleaseFields({
  sources = [],
  value,
  disabled,
  onChange,
}: {
  sources?: Environment["sources"]
  value: ReleaseChoice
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
      <label>Expected release ID
        <input value={expected} placeholder="For example, 2.4.0" maxLength={128}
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
