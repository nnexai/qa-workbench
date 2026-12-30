import type { z } from "zod"
import { isWebStep, scrollLimit, stepTitle, type Journey, type NativeStep, type Step } from "./spec.ts"

// Safe for the browser and the server. This module never reads a registration.
export const maxSteps = 24
export type Source = { name: string; package: string; sha256: string; identity: string }
export type EditorInput = { source: Source; name: string; title: string; steps: Step[] }

// A starting step keeps safe labels, IDs and options. Fields listed in blank
// were withheld on the server and need a deliberate new value from the user.
export type StartingStep = {
  action: NativeStep["action"]
  label?: string
  id?: string
  title?: string
  timeoutMs?: number
  choice?: "allow" | "deny"
  optional?: boolean
  direction?: "down" | "up"
  maxScrolls?: number
  within?: string
  blank: ("text" | "label" | "title")[]
}
export type EditorApp = {
  source: Source
  title: string
  version: string
  size: number
  steps: number
}
export type EditorStart = Omit<EditorApp, "steps"> & { steps: StartingStep[] }
export type EditorReview = {
  name: string
  journey: Journey
  version: string
  sha256: string
  size: number
  notes: string[]
  expect: string
}

const words = (text: string): string[] => text.normalize("NFKC").toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? []

// An app often displays what was typed, so an old label can contain the same
// private value. Withhold a line that shares text or a word with any input.
// This can withhold a harmless label. It never guesses a replacement.
export function mayRepeat(line: string, typed: string[]) {
  const own = words(line)
  const joined = own.join("")
  return typed.some((text) => {
    const other = words(text)
    const value = other.join("")
    return joined.includes(value) || (!!joined && value.includes(joined)) || own.some((w) => other.includes(w))
  })
}

export function startingSteps(journey: Journey): StartingStep[] {
  const typed = journey.steps.flatMap((s) => (s.action === "type" ? [s.text] : []))
  return journey.steps.map((step) => {
    // WebView steps need a staging policy, so an offline copy never has one.
    if (isWebStep(step)) throw new Error("WebView steps need Android staging.")
    const blank: StartingStep["blank"] = []
    const start: StartingStep = { action: step.action, blank }
    if (step.title !== undefined) {
      if (mayRepeat(step.title, typed)) blank.push("title")
      else start.title = step.title
    }
    if (step.action === "type") blank.push("text")
    else if (step.action === "tap" || step.action === "visible" || step.action === "scroll") {
      if (step.id !== undefined) start.id = step.id
      else if (step.label === undefined || mayRepeat(step.label, typed)) blank.push("label")
      else start.label = step.label
      if (step.action === "scroll") {
        start.direction = step.direction
        start.maxScrolls = step.maxScrolls
        start.within = step.within
      } else start.timeoutMs = step.timeoutMs
    } else if (step.action === "permission") {
      start.choice = step.choice
      start.optional = step.optional
    }
    return start
  })
}

export const fieldHelp = {
  title: "Describe the outcome in one line of up to 160 characters.",
  label: "Enter one full line of visible text, up to 160 characters.",
  id: "Enter the resource name alone, such as note_title. Leave out the package and :id/.",
  text: "Enter 1 to 64 letters, digits, spaces or . @ _ - and start with a letter or digit.",
  stepTitle: "Use one line of up to 160 characters.",
  timeoutMs: "Choose a wait from 0.5 to 30 seconds.",
  maxScrolls: "Choose a whole number from 1 to " + scrollLimit.most + ".",
  within: "Enter the resource name of the scrolling area alone, such as note_list.",
}
export type Problem = { step?: number; field: string; message: string }

export function problems(error: z.ZodError): Problem[] {
  return error.issues.map(({ path, message }) => {
    const [root, step, field] = path
    if (root === "title") return { field: "title", message: fieldHelp.title }
    if (root !== "steps") return { field: "", message: "Check the journey." }
    if (typeof step !== "number")
      return {
        field: "steps",
        message: message === "Finish with a visible check." ? message : "Use 1 to " + maxSteps + " steps.",
      }
    const name = field === "title" ? "stepTitle" : String(field ?? "")
    return {
      step,
      field: name,
      message: Object.hasOwn(fieldHelp, name)
        ? fieldHelp[name as keyof typeof fieldHelp]
        : "Choose a supported action and one label or resource ID.",
    }
  })
}

const target = (step: Step) =>
  step.action === "tap" || step.action === "visible" || step.action === "scroll"
    ? step.label
      ? "label “" + step.label + "”"
      : "resource ID " + step.id
    : undefined

// Unlike the public step title, this names every value the phone receives.
export function exactAction(step: Step): string {
  switch (step.action) {
    case "tap":
      return "Tap " + target(step)
    case "visible":
      return "Check that " + target(step) + " is visible"
    case "scroll": {
      const most = step.maxScrolls ?? scrollLimit.standard
      return "Scroll " + step.direction + (step.within ? " inside resource ID " + step.within : "") + " until " +
        target(step) + " is visible, up to " + most + (most === 1 ? " scroll" : " scrolls")
    }
    case "webTap":
    case "webVisible":
      return (step.action === "webTap" ? "Tap" : "Check that") + " HTML ID " + step.id +
        (step.label ? " with label “" + step.label + "”" : "") + (step.action === "webTap" ? "" : " is visible") +
        " on WebView page " + step.path + ", staging origin " + (step.origin ?? 0)
    case "type":
      return "Type “" + step.text + "”"
    default:
      return stepTitle({ ...step, title: undefined })
  }
}

// These journeys are valid, but can pass without proving much or stop early.
export function reviewNotes({ steps }: Journey): string[] {
  const notes: string[] = []
  steps.forEach((step, i) => {
    if (step.action !== "type") return
    if (steps[i - 1]?.action !== "tap")
      notes.push("Step " + (i + 1) + " types without a tap just before it. Tap an empty text field first.")
    const domain = step.text.split("@")[1]
    if (domain && !/^(?:.+\.)?example(?:\.(?:com|net|org))?$|\.(?:test|invalid)$/i.test(domain))
      notes.push("Step " + (i + 1) + " looks like an email address. Use one at example.com.")
  })
  const last = steps.at(-1)!
  // Scrolling only looks for something. It cannot produce the outcome.
  const before = steps.findLastIndex((step) => !["visible", "webVisible"].includes(step.action) && step.action !== "scroll")
  const action = steps[before]
  if (!action) notes.push("This journey only checks the opening screen. Add a tap to cover a path.")
  else if (action.action === "tap" && target(action) === target(last))
    notes.push(
      "The final check looks for the control tapped in step " + (before + 1) +
        ". It could pass if the tap does nothing. Check something that appears afterward.",
    )
  else if (action.action === "type" && last.action === "visible" && last.label === action.text.trim())
    notes.push(
      "The final check can match the text field itself. Save or submit first, then check the result.",
    )
  return notes
}
