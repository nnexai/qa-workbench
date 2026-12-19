import { InputError, type DataSelection, type Profile } from "./model.ts"
import { selectedNames, conflict } from "./data-selection.ts"

// Public simulation data for compatible payment sandboxes. Only the preset
// identifier is stored. The real site's sign-in and payment secrets never
// belong in test data.
const testVisa = {
  "card-number": "4242424242424242",
  "card-expiry": "12/34",
  "card-cvc": "123",
}

export function fieldsFor(profile: Profile, name: string) {
  const data = profile.fixtures[name]
  if (!data) throw new InputError("The chosen test data is unavailable in this environment.")
  return profile.dataInfo?.[name]?.preset === "test-visa" ? { ...data, ...testVisa } : data
}

export function dataFields(profile: Profile) {
  return Object.fromEntries(
    Object.keys(profile.fixtures).map((name) => [name, Object.keys(fieldsFor(profile, name))]),
  )
}

export function selectedValues(profile: Profile, choice?: DataSelection) {
  const names = selectedNames(choice)
  const clash = conflict(names, dataFields(profile))
  if (clash) {
    const title = (id: string) => profile.dataInfo?.[id]?.title ?? id
    throw new InputError(
      "“" +
        title(clash.first) +
        "” and “" +
        title(clash.second) +
        "” both supply “" +
        clash.field +
        "”. Choose one or rename the field.",
    )
  }
  const values: Record<string, string> = {}
  for (const name of names) Object.assign(values, fieldsFor(profile, name))
  return values
}

// Model roles receive the purpose and available field names, never the values.
export function dataContext(
  profile: Profile,
  selected: DataSelection | undefined,
  temporaryFields: string[] | undefined,
  clean: (s: string) => string,
) {
  const names = selectedNames(selected)
  const groups = names.map((name) => ({
    name: clean(name),
    kind: profile.dataInfo?.[name]?.kind,
    fields: Object.keys(fieldsFor(profile, name)).filter((key) => !temporaryFields?.includes(key)),
  }))
  return {
    testData: groups.length
      ? {
          selected: groups.map((group) => group.name).join(", "),
          fields: groups.flatMap((group) => group.fields),
          ...(groups.length > 1 || groups[0]?.kind ? { groups } : {}),
        }
      : undefined,
    temporaryFields,
  }
}
