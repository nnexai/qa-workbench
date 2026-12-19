import { blankField, collectFields, readFields, TestFields, type TestField } from "./test-fields.tsx"
import { TemplateFields, templates, withExample } from "./setup-template.tsx"
import { Icon, Notice } from "./ui.tsx"

const kinds = ["person", "vehicle", "item"] as const
type Kind = (typeof kinds)[number]
type Values = Record<string, string>
export type OneRun = {
  groups?: Partial<Record<Kind, Values>>
  file?: File
  fields?: TestField[]
  requested?: string[]
}
export function hasOneRun({ groups, file, fields, requested }: OneRun) {
  return !!(file || fields?.length || requested?.length || Object.keys(groups ?? {}).length)
}

function supplied(values: Values) {
  return Object.entries(values)
    .filter(([, v]) => v.trim())
    .map(([name, value]) => ({ name, value }))
}

export async function oneRunValues(input: OneRun) {
  if (!hasOneRun(input)) return
  const { groups, file, fields = [], requested } = input
  if (file && file.size > 45000) throw new Error("Choose a JSON data file under 45 KB.")
  const entries = file ? readFields(await file.text()) : [...fields]
  for (const kind of kinds) {
    const group = groups?.[kind]
    if (!group) continue
    const values = supplied(group)
    if (!values.length)
      throw new Error("Enter details for " + templates[kind].title.toLowerCase() + " or remove it.")
    entries.push(...values)
  }
  if (!entries.length) throw new Error("Choose fresh one-run data or continue without the earlier values.")
  const values = collectFields(entries)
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
  const { file, fields = [], groups = {}, requested } = input
  const chosen = kinds.filter((k) => groups[k])
  const active = hasOneRun(input)
  const setGroup = (kind: Kind, next?: Values) => {
    const updated = { ...groups }
    if (next) updated[kind] = next
    else delete updated[kind]
    change({ ...input, groups: updated })
  }
  return (
    <details class="advanced one-run" open={active}>
      <summary>
        Test data for this run
        {active && chosen.length > 0 && " · " + chosen.map((k) => templates[k].title).join(", ")}
      </summary>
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
          Use fictional details.{" "}
          {anonymous ? "This test runs as a guest. " : "These details override matching saved fields. "}Adding
          data here turns off screenshots, saving and replay.
        </p>
        {!file &&
          chosen.map((kind) => {
            const item = templates[kind]
            const values = groups[kind]!
            return (
              <section class="setup-editor one-run-entry" key={kind}>
                <div class="row spread wrap">
                  <h3>{item.title}</h3>
                  <button
                    type="button"
                    class="link"
                    onClick={() => setGroup(kind, withExample(kind, values))}
                  >
                    Use sample details
                  </button>
                  <button
                    type="button"
                    class="icon"
                    aria-label={"Remove " + item.title.toLowerCase()}
                    onClick={() => setGroup(kind)}
                  >
                    <Icon name="trash" size={16} />
                  </button>
                </div>
                <TemplateFields
                  inputs={item.fields}
                  values={values}
                  setValues={(values) => setGroup(kind, values)}
                />
              </section>
            )
          })}
        {!file && chosen.length < kinds.length && (
          <div class="row wrap one-run-choices">
            {kinds
              .filter((kind) => !groups[kind])
              .map((kind) => (
                <button type="button" class="btn" key={kind} onClick={() => setGroup(kind, {})}>
                  <Icon name={templates[kind].icon} size={16} />
                  {templates[kind].title}
                </button>
              ))}
          </div>
        )}
        {!!fields.length && <TestFields fields={fields} change={(fields) => change({ ...input, fields })} />}
        {!fields.length && (
          <div class="row wrap">
            {!file && (
              <button
                class="link"
                type="button"
                onClick={() => {
                  const used = chosen.flatMap((k) => supplied(groups[k]!).map((f) => f.name))
                  const missing = requested?.filter((key) => !used.includes(key))
                  change({
                    ...input,
                    fields: missing?.length ? missing.map((name) => ({ name, value: "" })) : [blankField()],
                  })
                }}
              >
                <Icon name="plus" size={15} /> Enter values
              </button>
            )}
            {!chosen.length && (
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
            )}
            {file && (
              <button class="link" type="button" onClick={() => change({ ...input, file: undefined })}>
                Remove
              </button>
            )}
          </div>
        )}
        {anonymous && (
          <p class="setup-hint">To use a saved sign-in or sandbox payment, choose a named environment.</p>
        )}
      </div>
    </details>
  )
}
