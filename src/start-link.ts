import { selectedNames } from "./data-selection.ts"
import { InputError, type DataSelection, type Profile } from "./model.ts"

export function startingLink(profile: Profile, selection?: DataSelection, now = new Date()) {
  const links = selectedNames(selection).filter((name) => profile.startLinks?.[name])
  if (links.length > 1) throw new InputError("Choose only one starting link.")
  if (!links.length) return
  const name = links[0]!
  const link = profile.startLinks![name]!
  if (!profile.url || new URL(link.url).origin !== new URL(profile.url).origin)
    throw new InputError("The starting link must be on the environment’s site.")
  if (link.useBefore) {
    const today = new Intl.DateTimeFormat("sv-SE", { timeZone: profile.timezone }).format(now)
    if (today >= link.useBefore)
      throw new InputError("This starting link has expired. Replace it in Test setup before running again.")
  }
  return { name, ...link }
}

// A saved test follows new values on the same route. A prepared run and
// its exact replay stay pinned to the original link, including every value.
export function linkShape(raw: string) {
  const url = new URL(raw)
  const keys = [...url.searchParams.keys()]
  url.search = ""
  for (const key of keys) url.searchParams.append(key, "")
  return url.href
}

// An app may echo its link identifiers in a heading, toast or status label.
// Keep these out of model-facing text without ever offering them as form data.
export function linkRedactor(address?: string) {
  const values = new Set<string>()
  if (address) {
    for (const value of new URL(address).searchParams.values()) {
      if (value.length < 8) continue
      values.add(value)
      values.add(encodeURIComponent(value))
    }
  }
  const tokens = [...values].sort((a, b) => b.length - a.length)
  return (input: string) => {
    for (const token of tokens) input = input.replaceAll(token, "[link data]")
    return input
  }
}
