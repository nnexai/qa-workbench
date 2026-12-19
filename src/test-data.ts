import type { Profile } from "./model.ts"

// A role needs the selected data set and its intended use. Keep the actual
// values inside the browser dispatcher, including one-run overrides.
export function dataContext(
  profile: Profile,
  selected: string | undefined,
  temporaryFields: string[] | undefined,
  clean: (s: string) => string,
) {
  return {
    testData: selected
      ? {
          selected: clean(selected),
          fields: Object.keys(profile.fixtures[selected] ?? {}).filter(
            (key) => !temporaryFields?.includes(key),
          ),
        }
      : undefined,
    temporaryFields,
  }
}
