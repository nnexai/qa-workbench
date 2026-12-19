import { blankField, collectFields, readFields, TestFields, type TestField } from "./test-fields.tsx"
import { setupKey } from "../src/data-selection.ts"
import { Icon, Notice } from "./ui.tsx"

export type OneRun = {
  file?: File
  fields?: TestField[]
  requested?: string[]
}
export function hasOneRun({ file, fields, requested }: OneRun) {
  return !!(file || fields?.length || requested?.length)
}
export async function oneRunValues(input: OneRun) {
  if (!hasOneRun(input)) return
  const { file, fields = [], requested } = input
  if (file && file.size > 45000) throw new Error("Choose a JSON data file under 45 KB.")
  const entries = file
    ? readFields(await file.text())
    : fields.map(({ name, value }, i) => {
        if (!name.trim()) throw new Error("Enter a name and a value or remove the empty field.")
        return { name: setupKey(name, "value-" + (i + 1)), value }
      })
  if (!entries.length) throw new Error("Choose fresh one-run data or continue without the earlier values.")
  const values = collectFields(entries)
  if (!file && entries.some(({ value }) => !value.trim()))
    throw new Error("Enter a name and a value or remove the empty field.")
  const missing = requested?.filter((key) => !Object.hasOwn(values, key))
  if (missing?.length) throw new Error("Provide these fields for the new run · " + missing.join(", ") + ".")
  return values
}

export function OneRunDetails({
  input,
  change,
  anonymous,
}: {
  input: OneRun
  change: (next: OneRun) => void
  anonymous: boolean
}) {
  const { file, fields = [], requested } = input
  return (
    <details class="advanced one-run" open={hasOneRun(input)}>
      <summary>Test data for this run</summary>
      <div class="extra-input">
        {!!requested?.length && (
          <Notice>
            Use new values for {requested.join(", ")}. The previous values were temporary.{" "}
            <button type="button" class="link" onClick={() => change({})}>
              Continue without the earlier values
            </button>
          </Notice>
        )}
        <p class="setup-hint">
          {anonymous
            ? "Use a value once without saving an environment."
            : "These values override matching saved fields for this run."}{" "}
          Leave out passwords. Temporary data turns off screenshots, saving and replay.
        </p>
        {!!fields.length && <TestFields fields={fields} change={(fields) => change({ ...input, fields })} />}
        {!fields.length && (
          <div class="row wrap">
            {!file && (
              <button
                class="link"
                type="button"
                onClick={() =>
                  change({
                    ...input,
                    fields: requested?.length
                      ? requested.map((name) => ({ name, value: "" }))
                      : [blankField()],
                  })
                }
              >
                <Icon name="plus" size={15} /> Enter values
              </button>
            )}
            <label class="file-picker">
              <input
                key={file?.name ?? ""}
                type="file"
                accept=".json,application/json"
                onChange={(e) => change({ ...input, file: e.currentTarget.files?.[0] })}
              />
              <Icon name="file" size={15} />
              {file ? file.name : "Choose data for this run"}
            </label>
            {file && (
              <button class="link" type="button" onClick={() => change({ ...input, file: undefined })}>
                Remove
              </button>
            )}
          </div>
        )}
      </div>
    </details>
  )
}
