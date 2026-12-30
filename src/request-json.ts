// JSON.parse keeps just the last occurrence of a member. For a test request
// this could silently remove a project or a failed criterion. Parse first to
// validate syntax, then visit only object boundaries and member names. Strings
// inside values never count, even when they contain JSON.
export class DuplicateField extends SyntaxError {
  constructor() {
    super("A JSON field is repeated. Include each field only once per object.")
  }
}

export function parseJson(text: string) {
  const value = JSON.parse(text)
  const scopes: (Set<string> | undefined)[] = []
  for (let i = 0; i < text.length; i++) {
    const c = text[i]
    if (c === "{") scopes.push(undefined)
    else if (c === "}") scopes.pop()
    else if (c === '"') {
      const start = i
      while (text[++i] !== '"') if (text[i] === "\\") i++
      let next = i + 1
      while (text.charCodeAt(next) <= 32) next++
      if (text[next] !== ":") continue
      const names = (scopes[scopes.length - 1] ??= new Set<string>())
      const name: string = JSON.parse(text.slice(start, i + 1))
      if (names.has(name)) throw new DuplicateField()
      names.add(name)
    }
  }
  return value
}
