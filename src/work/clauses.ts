import { acceptanceLine } from "../criteria.ts"
import { InputError } from "../model.ts"
import { briefText, type Order, type Profile } from "./types.ts"

// Preserve each occurrence and its order. With no explicit list, the whole
// request is a criterion. A ticket's heading on its own can never get a pass.
export function readBrief(text: string) {
  const brief = briefText.parse(text)
  const rows = brief.split(/\r\n?|\n/).map((value) => ({ value, ...acceptanceLine(value) }))
  const start = rows.findIndex((r) => r.heading)
  // An "Additional acceptance criterion" extends a list already in progress.
  // A regular heading starts a new list after the ticket's background.
  const additive = start >= 0 && rows[start]!.additive
  const clauses: string[] = []
  const intro: string[] = []
  let listing = start >= 0
  let continuing = false
  for (const [i, row] of rows.entries()) {
    const value = row.inline ?? row.value.trim()
    if (!value || (row.heading && !row.inline)) continue
    // A second directive is a separate obligation, including on an indented
    // line or before a later "Additional acceptance criterion" heading.
    const directive = /^\[(?:qa:)?[a-z][\w/-]*(?:,\s*[a-z][\w/-]*)*\]\s+/.test(row.bullet ?? value)
    const clause = row.marked ?? row.bullet ?? row.inline ?? (directive ? value : undefined)
    const earlierList = additive && (row.bullet || (continuing && /^\s/.test(row.value)))
    if (i < start && !row.marked && !directive && !earlierList) {
      intro.push(value)
      continuing = false
      continue
    }
    if (clause) {
      listing = true
      continuing = true
      clauses.push(clause.trim())
    } else if (!listing) intro.push(value)
    else if (/^\s/.test(row.value) && clauses.length) clauses[clauses.length - 1] += " " + value
    else clauses.push(value)
  }
  if (!clauses.length) {
    if (start >= 0) throw new InputError("The acceptance list is empty. Add at least one requirement.")
    const offset = intro.length > 1 && intro[0]!.startsWith("#") ? 1 : 0
    clauses.push(intro.slice(offset).join(" "))
  }
  if (clauses.length > 40 || clauses.some((s) => !s || s.length > 1000))
    throw new InputError(
      "Use up to 40 criteria with 1–1,000 characters each. Split longer requests into bullets.",
    )
  const heading = intro.find((s) => /^#{1,6}\s+/.test(s))
  const label = (heading ?? clauses[0]!).replace(/^#{1,6}\s+/, "").replace(/^\[[^\]]+\]\s+/, "")
  const title = label
    .replace(/[\p{Cc}]+/gu, " ")
    .trim()
    .slice(0, 180)
  return { title, clauses, brief }
}

const skip = new Set(
  "the and are but can has was from that this they their also both then with into after should when for within must show shows verify check tests test how our have what does each ensure user any two three uses while und oder der die das den auf mit bei ein eine nach soll wird wenn von zum ich les des une pour est dans".split(
    " ",
  ),
)
function tokens(input: string) {
  const words =
    input
      .normalize("NFKC")
      .toLowerCase()
      .match(/[\p{L}\d]{2,}/gu) ?? []
  return new Set(words.filter((s) => !skip.has(s) && (s.length > 2 || /\d/.test(s) || s === "ui")))
}

export function catalog(profile: Profile) {
  return profile.checks.flatMap((c) => [
    { link: c.id, title: c.title, terms: tokens([c.id, c.title, ...(c.keywords ?? [])].join(" ")) },
    ...(c.cases ?? []).map((t) => ({
      link: c.id + "/" + t.id,
      title: t.title,
      terms: tokens([t.id, t.title, ...[t.test].flat()].join(" ")),
    })),
  ])
}

export function candidates(text: string, choices: ReturnType<typeof catalog>) {
  const input = tokens(text)
  const ranked = choices
    .map(({ link, title, terms }) => {
      const hits = [...terms].filter((word) => input.has(word))
      return { link, title, hits }
    })
    // One word such as "call" is a poor reason to offer a ferry journey for
    // an Android screen-reader request. Keep terse searches and named IDs.
    .filter((s) => s.hits.length > 1 || (s.hits.length === 1 && (input.size <= 2 || s.link === s.hits[0])))
    .sort(
      (a, b) => b.hits.length - a.hits.length || Number(b.link.includes("/")) - Number(a.link.includes("/")),
    )
  // Keep the most specific matches, but leave a place for a different
  // check when a request spans two behaviors (e.g. report and download).
  const first = ranked[0]?.link.split("/")[0]
  const other = ranked.find((s) => s.hits.length >= 2 && s.link.split("/")[0] !== first)
  if (other && !ranked.slice(0, 3).includes(other)) return [...ranked.slice(0, 2), other]
  return ranked.slice(0, 3)
}

// A single sentence-ending period is optional. Preserve case, qualifiers,
// question marks, decimals and ellipses, and require a unique normalized title.
function titleKey(text: string) {
  return text.replace(/([\p{L}\p{N}])\.$/u, "$1")
}

export function initial(clause: string, choices: ReturnType<typeof catalog>) {
  // A missed or misspelled explicit directive must not become a mapping
  // chosen on word overlap. Ordinary bracketed prose stays in the text.
  const tagged = /^\[(qa:)?([a-z][\w/-]*(?:,\s*[a-z][\w/-]*)*)\]\s+(.+)$/.exec(clause)
  const entered = tagged?.[2]?.split(/,\s*/) ?? []
  const known = (name: string) => choices.some((c) => c.link === name)
  if (tagged && (tagged[1] || entered.some(known) || entered.some((s) => s.includes("/")))) {
    for (const other of tagged[3]!.matchAll(/\[(qa:)?([a-z][\w/-]*(?:,\s*[a-z][\w/-]*)*)\]/g))
      if (other[1] || other[2]!.split(/,\s*/).some(known))
        throw new InputError("Put each assignment on its own line or use [check,other] to link both.")
    if (!entered.every(known))
      throw new InputError(
        "Choose registered checks or cases. Unknown link · " + entered.find((s) => !known(s)),
      )
    return { text: tagged[3]!.trim(), checks: entered, basis: "explicit" as const }
  }
  if (clause.startsWith("[qa:")) throw new InputError("Write [qa:check] followed by the criterion.")
  const key = titleKey(clause)
  const exact = choices.filter((c) => titleKey(c.title) === key)
  if (exact.length === 1) return { text: clause, checks: [exact[0]!.link], basis: "title" as const }
  return { text: clause, checks: undefined, basis: "unmapped" as const }
}

// A hand-edited draft is still the same ticket. Preserve every obligation
// and every explicit link from the brief. Suggested mappings are editable.
export function checkAssignments(order: Order, profile: Profile) {
  if (!order.brief) return
  const { clauses } = readBrief(order.brief)
  const choices = catalog(profile)
  const { criteria } = order
  if (
    !criteria ||
    clauses.length !== criteria.length ||
    clauses.some((clause, i) => {
      const expected = initial(clause, choices)
      const submitted = criteria[i]!
      return (
        expected.text !== submitted.text ||
        (expected.basis === "explicit" && expected.checks.some((link) => !submitted.checks?.includes(link)))
      )
    })
  )
    throw new InputError(
      "Keep every criterion in the brief, in order, and retain every explicit check assignment.",
    )
}
