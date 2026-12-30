import {
  actionNames,
  checkNames,
  checkable,
  clickable,
  focusable,
  isCheck,
  keys,
  kinds,
  states,
  statesFor,
  textLimit,
  type Do,
  type Key,
  type Kind,
  type Problem,
  type State,
  type Step,
} from "../src/journey.ts"
import { riskyControl } from "../src/sensitive.ts"
import type { PageItem, StepResult } from "../src/journey-run.ts"
import { Icon, Mark } from "./ui.tsx"

export type Row = { id: number; step: Step }
export function newStep(kind: Do, from?: Step): Step {
  const name = from && "name" in from ? from.name : ""
  const text = from && "text" in from ? from.text : ""
  const match = from && "match" in from && from.match ? { match: from.match } : {}
  const previous = from && "kind" in from ? from.kind : undefined
  const keep = (allowed: readonly Kind[], fallback: Kind) =>
    previous && allowed.includes(previous) ? previous : fallback
  switch (kind) {
    case "click":
    case "hover":
      return { do: kind, kind: keep(clickable, "button"), name, ...match }
    case "focus":
      return { do: kind, kind: keep(focusable, "button"), name, ...match }
    case "item":
      return { do: kind, kind: keep(checkable, "heading"), name, state: "visible", ...match }
    case "fill":
    case "choose":
    case "value":
    case "selected":
      return { do: kind, name, text, ...match }
    case "see":
    case "miss":
      return { do: kind, text: text || name }
    case "press":
      return { do: kind, key: "Tab", times: 1 }
    default:
      return { do: kind }
  }
}

const outcomes: Record<StepResult["status"], string> = {
  done: "Worked",
  pass: "Passed",
  fail: "Not met",
  review: "Needs review",
  inconclusive: "Unclear",
  stopped: "Stopped here",
}
function Outcome({ result }: { result: StepResult }) {
  const value = result.status === "done" ? "pass" : result.status === "stopped" ? "inconclusive" : result.status
  return (
    <div class={"journey-outcome " + value}>
      <Mark value={value} decorative />
      <span>
        <b>{outcomes[result.status]}</b>
        {result.note && " · " + result.note}
        {result.already && " · Also true before the actions above it, so it can't show that they worked."}
      </span>
    </div>
  )
}

export function StepEditor({
  row,
  index,
  total,
  change,
  move,
  remove,
  problem,
  result,
  items,
}: {
  row: Row
  index: number
  total: number
  change: (step: Step) => void
  move: (by: number) => void
  remove: () => void
  problem?: Problem
  result?: StepResult
  items: PageItem[]
}) {
  const { id, step } = row
  const key = "step-" + id
  const patch = (value: object) => change({ ...step, ...value } as Step)
  const field = (name: string) => ({
    "data-field": name,
    "aria-invalid": problem?.field === name || undefined,
    "aria-describedby": problem ? key + "-problem" : undefined,
  })
  const input = (name: "name" | "text", label: string, hint: string, choices: string[] = []) => (
    <label>
      {label}
      <input
        {...field(name)}
        value={(step as Record<string, any>)[name]}
        maxLength={textLimit}
        placeholder={hint}
        autoComplete="off"
        list={choices.length ? key + "-" + name : undefined}
        onInput={(e) => patch({ [name]: e.currentTarget.value })}
      />
      {choices.length > 0 && (
        <datalist id={key + "-" + name}>
          {[...new Set(choices)].map((value) => (
            <option key={value} value={value} />
          ))}
        </datalist>
      )}
    </label>
  )
  const known = (kind: PageItem["kind"]) => items.filter((i) => i.kind === kind).map((i) => i.name)
  const dropdown = () => items.find((i) => i.kind === "dropdown" && "name" in step && i.name === step.name)?.options
  const kindSelect = (allowed: readonly Kind[]) =>
    "kind" in step && (
      <label>
        Type
        <select
          value={step.kind}
          onChange={(e) => {
            const kind = e.currentTarget.value as Kind
            patch(step.do === "item" && !statesFor(kind).includes(step.state) ? { kind, state: "visible" } : { kind })
          }}
        >
          {allowed.map((kind) => (
            <option key={kind} value={kind}>
              {kinds[kind]}
            </option>
          ))}
        </select>
      </label>
    )
  let fields
  switch (step.do) {
    case "click":
    case "hover":
    case "focus":
      fields = (
        <>
          {kindSelect(step.do === "focus" ? focusable : clickable)}
          {input("name", "Name on the page", step.kind === "text" ? "Exact text" : "Menu", known(step.kind))}
        </>
      )
      break
    case "fill":
      fields = (
        <>
          {input("name", "Field label", "Search", known("field"))}
          {input("text", "Text to enter", "Leave blank to clear")}
        </>
      )
      break
    case "choose":
    case "selected":
      fields = (
        <>
          {input("name", "Dropdown label", "Sort by", known("dropdown"))}
          {input("text", "Option", "Newest first", dropdown())}
        </>
      )
      break
    case "value":
      fields = (
        <>
          {input("name", "Field label", "Search", known("field"))}
          {input("text", "Expected value", "Leave blank if empty")}
        </>
      )
      break
    case "see":
    case "miss":
      fields = <div class="journey-wide">{input("text", "Text", "Words on the page", known("heading"))}</div>
      break
    case "item":
      fields = (
        <>
          {kindSelect(checkable)}
          {input("name", "Name on the page", "Products", known(step.kind))}
          <label>
            Expected
            <select value={step.state} onChange={(e) => patch({ state: e.currentTarget.value as State })}>
              {statesFor(step.kind).map((state) => (
                <option key={state} value={state}>
                  {states[state].charAt(0).toUpperCase() + states[state].slice(1)}
                </option>
              ))}
            </select>
          </label>
        </>
      )
      break
    case "press":
      fields = (
        <>
          <label>
            Key
            <select value={step.key} onChange={(e) => patch({ key: e.currentTarget.value as Key })}>
              {keys.map((k) => (
                <option key={k} value={k}>
                  {k.replace("Arrow", "Arrow ").replace("Page", "Page ")}
                </option>
              ))}
            </select>
          </label>
          <label>
            Times
            <input
              {...field("times")}
              type="number"
              min={1}
              max={20}
              value={step.times || ""}
              onInput={(e) => patch({ times: Number(e.currentTarget.value) })}
            />
          </label>
        </>
      )
  }
  const n = index + 1
  return (
    <li>
      <fieldset class={"journey-step " + (isCheck(step) ? "check" : "action")} data-step={index}>
        <legend>
          Step {n} <span>{isCheck(step) ? "Check" : "Action"}</span>
        </legend>
        <div class="journey-tools">
          <button type="button" class="icon" aria-label={"Move step " + n + " up"} disabled={!index} onClick={() => move(-1)}>
            <span class="journey-up"><Icon name="down" size={16} /></span>
          </button>
          <button type="button" class="icon" aria-label={"Move step " + n + " down"} disabled={n === total} onClick={() => move(1)}>
            <Icon name="down" size={16} />
          </button>
          <button type="button" class="icon" aria-label={"Remove step " + n} onClick={remove}>
            <Icon name="trash" size={16} />
          </button>
        </div>
        <div class="journey-fields">
          <label class="journey-wide">
            {isCheck(step) ? "What to check" : "What to do"}
            <select
              data-field="do"
              value={step.do}
              onChange={(e) => change(newStep(e.currentTarget.value as Do, step))}
            >
              {[["Actions", actionNames] as const, ["Checks", checkNames] as const].map(([label, names]) => (
                <optgroup key={label} label={label}>
                  {Object.entries(names).map(([value, text]) => (
                    <option key={value} value={value}>
                      {text}
                    </option>
                  ))}
                </optgroup>
              ))}
            </select>
          </label>
          {fields}
        </div>
        {"name" in step && (
          <details class="journey-more" open={step.match !== undefined || problem?.field === "match"}>
            <summary>
              More options<span class="sr-only"> for step {n}</span>
            </summary>
            <label>
              Which match, if the name appears more than once
              <input
                {...field("match")}
                type="number"
                min={1}
                max={50}
                placeholder="Only one"
                value={step.match ?? ""}
                onInput={(e) =>
                  patch({ match: e.currentTarget.value ? Number(e.currentTarget.value) : undefined })
                }
              />
            </label>
          </details>
        )}
        {problem && (
          <p class="journey-problem" id={key + "-problem"}>
            {problem.text}
          </p>
        )}
        {result && <Outcome result={result} />}
      </fieldset>
    </li>
  )
}

const actionFor = (item: PageItem): [string, Step] | undefined => {
  const match = item.match ? { match: item.match } : {}
  if (item.kind === "field") return ["Fill", { do: "fill", name: item.name, text: "", ...match }]
  if (item.kind === "dropdown")
    return ["Choose", { do: "choose", name: item.name, text: item.options?.[0] ?? "", ...match }]
  if (item.kind === "heading" || item.kind === "dialog" || riskyControl(item.name)) return
  return ["Click", { do: "click", kind: item.kind, name: item.name, ...match }]
}
const checkFor = (item: PageItem): Step | undefined => {
  if (item.kind === "dropdown" || item.kind === "text") return
  const match = item.match ? { match: item.match } : {}
  return { do: "item", kind: item.kind, name: item.name, state: "visible", ...match }
}
export function PageList({
  items,
  text,
  disabled,
  add,
}: {
  items: PageItem[]
  text: string[]
  disabled: boolean
  add: (step: Step) => void
}) {
  const rows = [
    ...items.map((item) => ({ item, label: item.kind === "dropdown" ? "Dropdown" : kinds[item.kind] })),
    ...text.map((name) => ({ item: { kind: "text", name } as PageItem, label: "Text" })),
  ]
  return (
    <ul class="journey-items">
      {rows.map(({ item, label }) => {
        const action = item.kind === "text" ? undefined : actionFor(item)
        const check: Step | undefined = item.kind === "text" ? { do: "see", text: item.name } : checkFor(item)
        const what = label.toLowerCase() + " “" + item.name + "”" + (item.match ? ", match " + item.match : "")
        return (
          <li key={item.kind + item.name + item.match}>
            <span>
              <small>
                {label}
                {item.match ? " · match " + item.match : ""}
                {item.state ? " · " + item.state : ""}
              </small>
              {item.name}
            </span>
            <span class="journey-item-actions">
              {action && (
                <button
                  type="button"
                  class="tiny"
                  disabled={disabled}
                  aria-label={action[0] + " " + what}
                  onClick={() => add(action[1])}
                >
                  {action[0]}
                </button>
              )}
              {check && (
                <button
                  type="button"
                  class="tiny"
                  disabled={disabled}
                  aria-label={"Check " + what}
                  onClick={() => add(check)}
                >
                  Check
                </button>
              )}
            </span>
          </li>
        )
      })}
    </ul>
  )
}
