import { Icon } from "./ui.tsx"

export type TestField = { name: string; value: string }
export const blankField = (): TestField => ({ name: "", value: "" })

export function collectFields(fields: TestField[]) {
  if (!fields.length || fields.length > 40) throw new Error("Provide between 1 and 40 test values.")
  const names = new Set<string>()
  const entries = fields.map(({ name, value }) => {
    const key = name.trim()
    if (!/^[a-z][a-z0-9-]{0,47}$/.test(key) || Object.hasOwn(Object.prototype, key))
      throw new Error("Start each name with a lowercase letter. Use lowercase letters, digits and hyphens.")
    if (names.has(key)) throw new Error("Give each field a different name.")
    if (typeof value !== "string" || value.length > 4096)
      throw new Error("Provide text values up to 4,096 characters long.")
    names.add(key)
    return [key, value] as const
  })
  return Object.fromEntries(entries)
}

export function readFields(text: string): TestField[] {
  let input
  try {
    input = JSON.parse(text)
  } catch {
    throw new Error("Check the JSON syntax of the data. Use double quotes around names and values.")
  }
  if (!input || typeof input !== "object" || Array.isArray(input))
    throw new Error("Use a JSON object with field names and text values.")
  const fields = Object.entries(input).map(([name, value]) => ({ name, value: value as string }))
  collectFields(fields)
  return fields
}

export function TestFields({
  fields,
  change,
}: {
  fields: TestField[]
  change: (fields: TestField[]) => void
}) {
  function edit(index: number, part: Partial<TestField>) {
    change(fields.map((f, i) => (i === index ? { ...f, ...part } : f)))
  }
  return (
    <div class="test-values">
      {fields.map((f, index) => (
        <div class="test-field" key={index}>
          <label>
            Field name
            <input
              aria-label={"Field name " + (index + 1)}
              placeholder="title"
              autoComplete="off"
              spellcheck={false}
              autoCapitalize="none"
              maxLength={48}
              value={f.name}
              onInput={(e) => edit(index, { name: e.currentTarget.value })}
            />
          </label>
          <label>
            Value
            <textarea
              aria-label={"Value " + (index + 1)}
              placeholder="Field notes"
              autoComplete="off"
              spellcheck={false}
              rows={1}
              maxLength={4096}
              value={f.value}
              onInput={(e) => edit(index, { value: e.currentTarget.value })}
            />
          </label>
          <button
            type="button"
            class="icon"
            aria-label={"Remove field " + (index + 1)}
            onClick={() => change(fields.filter((_, i) => i !== index))}
          >
            <Icon name="trash" size={16} />
          </button>
        </div>
      ))}
      {fields.length < 40 && (
        <button type="button" class="link" onClick={() => change([...fields, blankField()])}>
          <Icon name="plus" size={14} />
          Add a field
        </button>
      )}
    </div>
  )
}
