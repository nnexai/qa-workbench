import { z } from "zod"
import { cliArgs, objectInput } from "../cli-input.ts"
import { InputError } from "../model.ts"
import { code } from "../results.ts"
import { reportVerdict } from "../verify/phone-diff-notes.ts"
import { phonePixels } from "../verify/phone-pixels.ts"
import { doctor } from "./driver.ts"
import { openingCheck } from "./opening.ts"
import { androidList, previewAndroid, registerAndroid, removeAndroid, type AndroidPlan } from "./registry.ts"
import { journeySchema } from "./spec.ts"
import { planUpdate, updateAndroid } from "./update.ts"
import { stagingPolicy } from "./staging-spec.ts"
import { cleanupPlan, pendingCleanups, retryCleanup } from "./staging-cleanup.ts"

// Registration starts no phone, so say that before the commands that do.
function registered(app: AndroidPlan) {
  const { name, steps, guest } = app
  const verify = "qa verify --android " + name
  const more = guest
    ? "To cover more, supply your own steps with --journey FILE.json and --replace."
    : "To cover more, open this app in qa ui and choose Find a route" + (app.staging ? "." : " or New journey for this app.")
  return {
    ...app,
    note: "Registered. Nothing has run yet." + (steps.length === 1 ? " This checks the opening screen only. " + more : ""),
    verify: { preview: verify + " --plan", run: verify + " --expect STAMP" + (app.staging?.requiresCommit ? " --allow-commit" : "") },
    view: "#runs/android/" + name,
  }
}

export async function androidCommand(args: string[]) {
  if (args[0] === "explore") return (await import("./explore.ts")).exploreCommand(args.slice(1))
  const { p, v, only } = cliArgs(args,
    ["apk", "journey", "visible", "visible-id", "title", "confirm", "environment", "source", "expect", "staging"],
    ["replace", "plan", "schema", "offline", "allow-commit", "list", "smoke"])
  const [op, name] = p
  if (op === "staging" && p.length === 1 && v.schema) {
    only("schema")
    return z.toJSONSchema(stagingPolicy, { io: "input" })
  }
  if (op === "cleanup") {
    if (v.list && p.length === 1) {
      only("list")
      return pendingCleanups()
    }
    if (name && p.length === 2) {
      if (v.plan) {
        only("plan")
        return cleanupPlan(name)
      }
      only("expect", "allow-commit")
      if (v["allow-commit"] && v.expect) return retryCleanup(name, v.expect)
    }
    throw new InputError("Use qa android cleanup --list or cleanup ID --plan, then --expect STAMP --allow-commit.")
  }
  if (v.schema && !p.length) {
    only("schema")
    return z.toJSONSchema(journeySchema, { io: "input" })
  }
  if (op === "doctor" && p.length === 1) {
    only("smoke")
    // Only this explicit flag builds the bundled sample and starts a phone.
    if (v.smoke) {
      const { smokeCommand } = await import("./smoke.ts")
      return smokeCommand(process.stderr.isTTY && !v.json ? (message) => console.error(message) : undefined)
    }
    const result = doctor()
    if (!result.ok) process.exitCode = 2
    return result
  }
  if (op === "list" && p.length === 1) {
    only()
    return androidList()
  }
  if (name && op === "compare" && p.length <= 3) {
    only()
    const { diff, screens } = await phonePixels(name, undefined, true, p[2])
    // Follow the whole later report. A comparison can never upgrade its
    // result, even when only another target of a suite failed.
    process.exitCode = diff.state === "compared" ? code(reportVerdict(diff.after)) : 2
    return { ...diff, screens, view: "#runs/phone-diff/" + diff.after.id + (diff.journeys ? "/android-" + diff.after.name : "") }
  }
  if (name && p.length === 2) {
    if (op === "add") {
      only("apk", "journey", "visible", "visible-id", "title", "replace", "environment", "source", "offline", "staging")
      if (!v.apk) throw new InputError("Specify the build with --apk FILE.apk.")
      const quick = v.visible !== undefined || v["visible-id"] !== undefined
      if (quick && v.journey !== undefined)
        throw new InputError("Choose one opening check with --visible or --visible-id, or a journey file with --journey.")
      if (v.title !== undefined && !quick)
        throw new InputError("Use --title with --visible or --visible-id. A journey file has its own title.")
      const opening = quick ? openingCheck({ label: v.visible, id: v["visible-id"], title: v.title }) : undefined
      if (v.staging !== undefined) {
        if (!v.environment || v.source !== undefined || v.offline || !v.staging)
          throw new InputError("Use --staging FILE with one --environment and no --source or --offline.")
        if (v.staging === "-" && v.journey === "-") throw new InputError("Read only one file from standard input.")
        return registered(await registerAndroid(name, v.apk, v.journey === undefined ? undefined : objectInput(v.journey),
          v.replace, { environment: v.environment, staging: objectInput(v.staging) }, opening))
      }
      const live = v.environment !== undefined || v.source !== undefined
      if (live && (!v.environment || !v.source || v.offline))
        throw new InputError("Specify --environment and --source together, or use --offline.")
      return registered(await registerAndroid(name, v.apk, v.journey === undefined ? undefined : objectInput(v.journey), v.replace,
        live ? { environment: v.environment!, source: v.source! } : v.offline ? null : undefined, opening))
    }
    if (op === "update") {
      only("apk", "plan", "expect")
      if (!v.apk) throw new InputError("Specify the new build with --apk FILE.apk.")
      if (Boolean(v.plan) === (v.expect !== undefined))
        throw new InputError("Preview the update with --plan. Then apply it with --expect STAMP.")
      if (v.expect !== undefined) return updateAndroid(name, v.apk, v.expect)
      const plan = await planUpdate(name, v.apk)
      if ("blocked" in plan) process.exitCode = 2
      return plan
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
  throw new InputError("Use qa android doctor, list, add, update, show, compare or remove. See qa android --help.")
}
