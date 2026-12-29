export function acceptanceLine(input: string) {
  const line = input.trim()
  const title = line
    .replace(/^#{1,6}\s+/, "")
    .replace(/[*_:]/g, "")
    .trim()
  const heading =
    /^(acceptance criteria|additional acceptance criterion|acceptance checks|akzeptanzkriterien|critères d.acceptation)$/i.test(
      title,
    )
  const bullet = line.match(/^(?:[-*+]|\d+[.)])\s+(?:\[[ xX]\]\s+)?(.+)$/)?.[1]
  const marked = (bullet ?? line).match(/^(?:\*\*)?AC[ -]?\d+[.:)\-]\s*(?:\*\*)?\s*(.+)$/i)?.[1]
  return { heading, bullet, marked }
}

// A story can be completely free-form. Recognize explicit acceptance lists
// conservatively so the planner cannot silently drop a numbered requirement.
export function acceptanceItems(goal: string) {
  const items = new Set<string>()
  let list = false
  for (const raw of goal.split(/\r?\n/)) {
    const line = raw.trim()
    if (!line) continue
    const { heading, bullet, marked } = acceptanceLine(line)
    if (heading) {
      list = true
      continue
    }
    if (!marked && !bullet) list = false
    const clause = (marked ?? (list && bullet)) || ""
    // Conditions and setup are context for the model. The absence of an
    // optional prompt must never become an automatic coverage failure.
    if (
      !clause ||
      /^(?:optional\b|(?:if|when) (?:prompted|asked|needed|present|available)\b|facultatif\b|bei bedarf\b)/i.test(
        clause,
      )
    )
      continue
    if (/^(given|when)\b/i.test(clause) && !/\bthen\b/i.test(clause)) continue
    items.add(clause.trim())
  }
  return [...items]
}

export function unmappedItems(items: string[], checks: { requirement?: string }[]) {
  // A repeated word shared by several bullets cannot cover them all.
  const quoted = new Set<string>()
  for (const { requirement: quote } of checks) {
    if (!quote?.trim()) continue
    if (items.includes(quote)) {
      quoted.add(quote)
      continue
    }
    if (!/[\p{L}\p{N}]/u.test(quote)) continue
    // Quoting a whole list against one measurement also leaves the mapping ambiguous.
    const matches = items.filter((s) => s.includes(quote) || quote.includes(s))
    if (matches.length === 1) quoted.add(matches[0]!)
  }
  return items.filter((s) => !quoted.has(s))
}

// Older recordings may have frozen an illustrative label into a literal
// assertion. Look at the cited clause, never the agent's paraphrase or any
// other example elsewhere in the brief.
export function wordingExample(clause: string, operand?: string) {
  if (
    /\b(?:exactly|verbatim|literal(?:ly)?|exact wording|word for word|wortwörtlich|mot pour mot)\b/iu.test(
      clause,
    )
  )
    return
  const marker =
    /\b(?:such as|for example|for instance|e\.g\.?|par exemple|comme|zum beispiel|z\.\s?b\.)[,:]?\s+/iu.exec(
      clause,
    )
  if (!marker) return
  const rest = clause.slice(marker.index + marker[0].length).trim()
  const quoted = /^(?:«\s*([^»]+)»|“([^”]+)”|„([^“]+)“|"([^"]+)"|‘([^’]+)’|'([^']+)')/u.exec(rest)
  const example = quoted?.slice(1).find(Boolean)?.trim()
  if (example) {
    // An example of a control elsewhere in this sentence does not alter a
    // distinct label explicitly requested by the author.
    if (operand && operand !== example && clause.includes(operand)) return
    return example
  }
  if (!operand || !rest.startsWith(operand)) return
  if (/^(?:$|[.,;:!?)\s])/u.test(rest.slice(operand.length))) return operand
}
