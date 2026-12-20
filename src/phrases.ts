// A phrase may sit inside a longer sentence. Its numeric edges must not
// silently land *inside* another number, e.g. "2 items" in "12 items".
// Compare the original strings without guessing a locale or converting
// prices to floating point. For arithmetic use the dedicated price checks.
export function containsPhrase(text: string, phrase: string) {
  return phraseIndex(text, phrase) >= 0
}

export function phraseIndex(text: string, phrase: string) {
  if (!phrase) return -1
  const startsNumeric = /^\p{Nd}/u.test(phrase)
  const endsNumeric = /\p{Nd}$/u.test(phrase)
  const startsWithCurrency = /^\p{Sc}\s*\p{Nd}/u.test(phrase)
  if (!startsNumeric && !endsNumeric && !startsWithCurrency) return text.indexOf(phrase)
  for (let i = text.indexOf(phrase); i !== -1; i = text.indexOf(phrase, i + 1)) {
    if (startsWithCurrency && /[−-]\s*$/u.test(text.slice(Math.max(0, i - 4), i))) continue
    if (startsNumeric) {
      const prefix = text.slice(Math.max(0, i - 6), i)
      if (/\p{Nd}[.,'’٫٬]?$/u.test(prefix) || /(?:^|[\s\p{Sc}])[−-]$/u.test(prefix)) continue
      if (/^\p{Nd}{3}(?!\p{Nd})/u.test(phrase) && /\p{Nd}[ \u00a0\u202f]$/u.test(prefix)) continue
    }
    if (endsNumeric) {
      const suffix = text.slice(i + phrase.length, i + phrase.length + 10)
      if (/^\p{Nd}/u.test(suffix) || /^[ \u00a0\u202f]\p{Nd}{3}(?!\p{Nd})/u.test(suffix)) continue
      if (/^[.,'’٫٬]\p{Nd}/u.test(suffix)) {
        // A displayed trailing .00 or ,00 does not change a whole amount.
        if (!/^[.,]00?(?!\p{Nd}|[.,]\p{Nd})/u.test(suffix) || /\p{Nd}[.,]\p{Nd}+$/u.test(phrase)) continue
      }
    }
    return i
  }
  return -1
}
