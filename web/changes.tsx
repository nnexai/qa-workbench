import type { ChangeSummary } from "../src/work/change-types.ts"
import { changeLabel, changeNotes } from "../src/work/change-notes.ts"
import { changeGroups, type TestChanges } from "../src/work/movement.ts"

export function ChangedTests({ changes }: { changes?: TestChanges }) {
  if (!changes) return null
  return (
    <div class="test-changes" role="group" aria-label="Compared with the reference">
      {changeGroups(changes).map(({ label, names }) => (
        <div key={label}>
          <strong>{label}</strong>
          <ul>
            {names.map((name) => (
              <li key={name}>{name}</li>
            ))}
          </ul>
        </div>
      ))}
    </div>
  )
}

export function ChangedFiles({ changes: c }: { changes?: ChangeSummary }) {
  if (!c) return null
  const files = c.tests.selected
  return (
    <div class={"changed-files" + (c.review ? " review" : "")}>
      <b>
        {c.review ? "Review coverage · " : ""}
        {changeLabel(c)}
      </b>
      {changeNotes(c).map((n) => (
        <p>{n}</p>
      ))}
      {files.count > 0 && (
        <details>
          <summary>
            Selected test files
            {files.count > files.examples.length ? " · first " + files.examples.length : ""}
          </summary>
          {files.examples.map((file) => (
            <p>
              <code>{file}</code>
            </p>
          ))}
          <p class="muted small">
            File selection follows the installed commands. The check results show which tests ran.
          </p>
        </details>
      )}
    </div>
  )
}
