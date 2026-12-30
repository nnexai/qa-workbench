import type { Followup } from "../src/work/followup.ts"
import { Badge, Icon } from "./ui.tsx"

export function LaterWork({ item: f, onTrial }: { item: Followup; onTrial?: () => void }) {
  const c = f.candidate
  const earlier = f.earlierCandidate
  return (
    <div class="verify-later">
      {f.original !== f.work && (
        <div class="row wrap">
          <a class="link" href={f.view}>
            Latest linked request · {f.commit.slice(0, 10)}
          </a>
          {f.verdict === "queued" ? <span>Queued</span> : <Badge value={f.verdict} />}
        </div>
      )}
      {c && (
        <>
          <a class="link" href={c.view}>
            Review tested patch <Icon name="right" size={14} />
          </a>
          <span>
            {c.passed} passed on a private copy of {c.commit.slice(0, 10)}. {c.recovered}{" "}
            {c.recovered === 1 ? "failure cleared" : "failures cleared"}. Verify again after commit.
          </span>
        </>
      )}
      {earlier && (
        <>
          <a class="link" href={earlier.view}>
            Earlier patch · {earlier.commit.slice(0, 10)} <Icon name="right" size={14} />
          </a>
          <span>This patch needs a fresh trial against the latest request.</span>
          {onTrial && f.original === f.work ? (
            <button class="btn small" onClick={onTrial}>
              Recheck earlier patch
            </button>
          ) : (
            f.original === f.work && (
              <a class="link" href={f.view}>
                Open request to recheck
              </a>
            )
          )}
        </>
      )}
      <small>Later work is separate from this result and its ZIP.</small>
    </div>
  )
}
