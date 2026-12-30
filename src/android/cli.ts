import { z } from "zod"
import { cliArgs, objectInput } from "../cli-input.ts"
import { InputError } from "../model.ts"
import { doctor } from "./driver.ts"
import { androidList, previewAndroid, registerAndroid, removeAndroid } from "./registry.ts"
import { journeySchema } from "./spec.ts"

export async function androidCommand(args: string[]) {
  const { p, v, only } = cliArgs(args, ["apk", "journey", "confirm"], ["replace", "schema"])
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
      only("apk", "journey", "replace")
      return registerAndroid(name, v.apk, v.journey === undefined ? undefined : objectInput(v.journey), v.replace)
    }
    if (op === "show") {
      only()
      return previewAndroid(name)
    }
    if (op === "remove") {
      only("confirm")
      return removeAndroid(name, v.confirm)
    }
  }
  throw new InputError("Use qa android doctor, list, add, show or remove. See qa android --help.")
}
