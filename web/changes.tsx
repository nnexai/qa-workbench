import type { ChangeSummary } from "../src/work/change-types.ts"
import { changeLabel, changeNotes } from "../src/work/change-notes.ts"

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
