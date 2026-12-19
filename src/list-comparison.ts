import type { ListProof, ListOrder } from "./actions.ts"
import { InputError } from "./model.ts"

export const labelLimits = { entries: 500, length: 500, total: 64000 }

// Both sides use exactly the same normalization. Case, punctuation and the
// number of occurrences matter. Keep the two lists in memory for this comparison.
export function normalizedLabels(values: unknown[]) {
  if (values.length > labelLimits.entries)
    throw new InputError("The list exceeded the comparison limit. Select a smaller list.")
  let size = 0
  return values.map((value, i) => {
    const text = typeof value === "string" ? value.replace(/\s+/gu, " ").trim().normalize("NFC") : ""
    if (!text)
      throw new InputError("Item " + (i + 1) + " has no readable text label. Check the selected field.")
    size += text.length
    if (text.length > labelLimits.length || size > labelLimits.total)
      throw new InputError("The label text exceeded the comparison limit. Choose a smaller field.")
    return text
  })
}

// Consume each occurrence once, including duplicates. A plain Set would
// incorrectly accept [A,A,B] when the expected list was [A,B,B].
function unmatched(expected: string[], other: string[]) {
  const left = new Map<string, number>()
  for (const key of other) left.set(key, (left.get(key) ?? 0) + 1)
  let count = 0
  let first: number | undefined
  for (const [i, label] of expected.entries()) {
    const n = left.get(label) ?? 0
    if (n) left.set(label, n - 1)
    else {
      count++
      first ??= i + 1
    }
  }
  return { count, first }
}

export function compareLabels(before: string[], now: string[], order: ListOrder, file = false) {
  if (!before.length) throw new InputError("No visible labels were available to compare.")
  const missing = unmatched(before, now),
    unexpected = unmatched(now, before)
  const complete = !missing.count && !unexpected.count
  const difference = complete && order === "same" ? now.findIndex((v, i) => v !== before[i]) : -1
  const ok = complete && difference === -1
  const listProof: ListProof = {
    order,
    initial: before.length,
    observed: now.length,
    matched: before.length - missing.count,
    firstMissing: missing.first,
    firstUnexpected: unexpected.first,
    firstMoved: difference === -1 ? undefined : difference + 1,
  }
  const subject = file ? "The file" : "The second list"
  const total = before.length + (before.length === 1 ? " label" : " labels")
  const copyCount = (items: string[], label: string) => {
    const n = items.filter((value) => value === label).length
    return n === 1 ? "once" : n === 2 ? "twice" : n + " times"
  }
  const copies = (label: string) => {
    // Only quote a label already measured on the public page. A different
    // value read from a file might be private and must stay in the worker.
    if (!before.includes(label) || label.length > 120) return
    return (
      JSON.stringify(label) +
      " appeared " +
      copyCount(before, label) +
      " on the page and " +
      copyCount(now, label) +
      (file ? " in the file." : " in the second list.")
    )
  }
  const parts: string[] = []
  if (complete) {
    if (difference !== -1)
      parts.push(
        subject + " contained the same labels, but the order differed at position " + (difference + 1) + ".",
      )
    else
      parts.push(
        subject +
          " matched " +
          total +
          (order === "same" ? " in the same order." : " including duplicates. Order was ignored."),
      )
  } else {
    parts.push(subject + " matched " + listProof.matched + " of " + total + " from the page.")
    if (missing.first) {
      const label = before[missing.first - 1]!
      const extra = copies(label)
      parts.push(
        !now.includes(label) && label.length <= 120
          ? JSON.stringify(label) + " was missing."
          : (extra ?? "No match for the label at page position " + missing.first + "."),
      )
    }
    if (unexpected.first) {
      parts.push(
        copies(now[unexpected.first - 1]!) ??
          (file ? "File entry " : "List entry ") + unexpected.first + " had no match on the page.",
      )
    }
  }
  return { ok, listProof, actual: parts.join(" ") }
}
