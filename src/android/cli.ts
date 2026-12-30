import { z } from "zod"
import { cliArgs, objectInput } from "../cli-input.ts"
import { InputError } from "../model.ts"
import { code } from "../results.ts"
import { phonePixels } from "../verify/phone-pixels.ts"
import { doctor } from "./driver.ts"
import { androidList, previewAndroid, registerAndroid, removeAndroid } from "./registry.ts"
import { journeySchema } from "./spec.ts"

export async function androidCommand(args: string[]) {
  const { p, v, only } = cliArgs(args, ["apk", "journey", "confirm", "environment", "source"], ["replace", "schema", "offline"])
  const [op, name] = p
  if (v.schema && !p.length) {
    only("schema")
    return z.toJSONSchema(journeySchema, { io: "input" })
  }
  if (op === "doctor" && p.length === 1) {
    only()
    const result = doctor()
    if (!result.ok) process.exitCode = 2
    return result
  }
  if (op === "list" && p.length === 1) {
    only()
    return androidList()
  }
  if (name && p.length === 2) {
    if (op === "add" && v.apk) {
      only("apk", "journey", "replace", "environment", "source", "offline")
      const live = v.environment !== undefined || v.source !== undefined
      if (live && (!v.environment || !v.source || v.offline))
        throw new InputError("Specify --environment and --source together, or use --offline.")
      return registerAndroid(name, v.apk, v.journey === undefined ? undefined : objectInput(v.journey), v.replace,
        live ? { environment: v.environment!, source: v.source! } : v.offline ? null : undefined)
    }
    if (op === "show") {
      only()
      return previewAndroid(name)
    }
    if (op === "compare") {
      only()
      const { diff, screens } = await phonePixels(name)
      // Follow the later report. A comparison can never upgrade its result.
      process.exitCode = diff.state === "compared" ? code(diff.after.verdict) : 2
      return { ...diff, screens, view: "#runs/phone-diff/" + diff.after.id }
    }
    if (op === "remove") {
      only("confirm")
      return removeAndroid(name, v.confirm)
    }
  }
  throw new InputError("Use qa android doctor, list, add, show, compare or remove. See qa android --help.")
}
