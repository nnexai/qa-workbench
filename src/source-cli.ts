import { parseArgs } from "node:util"
import { resolve } from "node:path"
import { InputError } from "./model.ts"
import { init } from "./local.ts"
import { listSources, registerLocalSource, removeSource } from "./source-setup.ts"

export const sourceUsage = `  qa source list ENV                 Show available independent checks
  qa source add ENV NAME --path /exact [--format json|csv|text]
  qa source add ENV NAME --file FILE --format json|csv|text
  qa source add ENV NAME --adapter NAME.mjs
  qa source remove ENV NAME          Preview removal, then repeat with --confirm REVISION

Add options: --label TITLE, --note TEXT, --show-values, --replace.
A file or trusted adapter can create a local-only environment. Use --enable-models
at creation to allow agent plans. Source names and notes may be sent to models.
--show-values allows observed values in results and model prompts.`

export function sourceCommand(args: string[]) {
  const { values: v, positionals: p } = parseArgs({
    args,
    allowPositionals: true,
    options: {
      json: { type: "boolean" },
      help: { type: "boolean", short: "h" },
      label: { type: "string" },
      note: { type: "string" },
      file: { type: "string" },
      format: { type: "string" },
      adapter: { type: "string" },
      path: { type: "string" },
      replace: { type: "boolean" },
      confirm: { type: "string" },
      "show-values": { type: "boolean" },
      "enable-models": { type: "boolean" },
    },
  })
  if (v.help || !p.length) return console.log(sourceUsage)
  const [action, target, name] = p
  function print(data: unknown) {
    console.log(JSON.stringify(data, null, 2))
  }
  const keys = Object.keys(v).filter((k) => k !== "json")
  init()
  if (action === "list" && target && p.length === 2 && !keys.length) return print(listSources(target))
  if (action === "remove" && target && name && p.length === 3 && keys.every((k) => k === "confirm"))
    return print(removeSource({ target, name, revision: v.confirm }, true))
  if (
    action !== "add" ||
    !target ||
    !name ||
    p.length !== 3 ||
    v.confirm !== undefined ||
    [v.file, v.path, v.adapter].filter((s) => s !== undefined).length !== 1
  )
    throw new InputError(sourceUsage)
  if (v.file !== undefined && (!v.file || !v.format))
    throw new InputError("Provide a file and --format json, csv or text.")
  if (v.adapter !== undefined && v.format) throw new InputError("Trusted adapters emit JSON. Omit --format.")
  const source =
    v.file !== undefined
      ? { kind: "file", file: resolve(v.file), format: v.format }
      : v.path !== undefined
        ? { kind: "http", path: v.path, format: v.format }
        : { kind: "adapter", module: v.adapter }
  return print(
    registerLocalSource({
      target,
      name,
      replace: v.replace,
      enableModels: v["enable-models"],
      source: {
        ...source,
        title: v.label ?? name.replaceAll("-", " "),
        note: v.note,
        showValues: v["show-values"],
      },
    }),
  )
}
