import {
  actionNames,
  checkNames,
  checkable,
  clickable,
  focusable,
  isCheck,
  keys,
  kinds,
  sentence,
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
import type { Issue } from "../src/journey-repair.ts"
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
export const verdictOf = (status: StepResult["status"]) =>
  status === "done" ? "pass" : status === "stopped" ? "inconclusive" : status
/** The same words for an earlier run, where "here" has no place. */
export const ranOutcome = (status: StepResult["status"]) => (status === "stopped" ? "Stopped" : outcomes[status])
export const atWidths = (widths: number[]) =>
  widths.length ? " at " + new Intl.ListFormat("en").format(widths.map(String)) + " px" : ""
function Outcome({ result }: { result: StepResult }) {
  const value = verdictOf(result.status)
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

/** What the run measured here. It stays while the step is corrected. */
export type Past = { run: string; issues: Issue[]; was?: Step }
function PastOutcome({ past, now, undo }: { past: Past; now?: StepResult; undo: (step: Step) => void }) {
  const { run, issues, was } = past
  return (
    <div class="journey-past">
      {issues.map((issue) => {
        const value = verdictOf(issue.status)
        return (
          <div key={issue.status + issue.note} class={"journey-outcome " + value}>
            <Mark value={value} decorative />
            <div>
              <b>{ranOutcome(issue.status)} in the run{atWidths(issue.widths)}</b>
              {now?.note !== issue.note && " · " + issue.note}
              {issue.images.map((image) => (
                <details key={image.file} class="journey-shot">
                  <summary>Screenshot from the run · {image.width} px</summary>
                  <img
                    loading="lazy"
                    src={"/api/runs/" + run + "/" + image.file}
                    alt={"The page at " + image.width + " px in the run"}
                  />
                </details>
              ))}
            </div>
          </div>
        )
      })}
      {was && (
        <p class="journey-was">
          Changed since the run. It was: {sentence(was)}.{" "}
          <button type="button" class="link" onClick={() => undo(was)}>Undo change</button>
        </p>
      )}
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
  insert,
  problem,
  result,
  past,
  fixes,
  near,
  use,
  items,
}: {
  row: Row
  index: number
  total: number
  change: (step: Step) => void
  move: (by: number) => void
  remove: () => void
  /** Add a step before this one. Omit at the step limit. */
  insert?: () => void
  problem?: Problem
  result?: StepResult
  past?: Past
  /** Other controls this action may mean, and the closest wording for a check. */
  fixes: Step[]
  near?: string
  use: (step: Step) => void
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
  const several = [result?.note, ...(past?.issues.map((i) => i.note) ?? [])].some((s) => s?.startsWith("Several matches"))
  return (
    <li>
      <fieldset
        class={"journey-step " + (isCheck(step) ? "check" : "action")}
        data-step={index}
        tabIndex={-1}
        aria-describedby={result || past ? key + "-result" : undefined}
      >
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
          <button type="button" class="icon" aria-label={"Add a step before step " + n} disabled={!insert} onClick={insert}>
            <Icon name="plus" size={16} />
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
          <details class="journey-more" open={step.match !== undefined || problem?.field === "match" || several}>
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
        <div id={key + "-result"}>
          {result && <Outcome result={result} />}
          {near && <p class="journey-near">Closest on the page: {near}. Change the check only if this is what visitors should see.</p>}
          {past && <PastOutcome past={past} now={result} undo={(step) => use(step)} />}
        </div>
        {fixes.length > 0 && (
          <div class="journey-fixes">
            <span>On the page now</span>
            {fixes.map((fix) => (
              <button key={sentence(fix)} type="button" class="btn small" onClick={() => use(fix)}>
                {sentence(fix)}
              </button>
            ))}
          </div>
        )}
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
