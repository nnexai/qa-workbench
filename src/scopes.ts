import type { Aim, Check, Plan, Probe, Recording, Row, Run } from "./model.ts"
import type { Reading, SourceProof } from "./evidence-spec.ts"

// One absence of a width means a single measurement for the run, never
// "all widths passed". Keep identity, counting, scheduling and links aligned.
export function scopes(plan: Pick<Plan, "widths">, check: Check): (number | undefined)[] {
  return check.scope === "run" ? [undefined] : plan.widths
}
export function scheduled(plan: Pick<Plan, "widths" | "checks">) {
  return plan.checks.flatMap((check) => scopes(plan, check).map((width) => ({ check, width })))
}
export function expectedCount(plan: Plan) {
  return scheduled(plan).reduce((sum, { check }) => sum + check.required.length, 0)
}
export function coverageRef(check: string, id: string, width?: number) {
  return check + "/" + id + " @ " + (width === undefined ? "run" : width + "px")
}
export function observationRef(row: Pick<Row, "check" | "id" | "width">) {
  return row.check + "/" + row.id + "@" + (row.width ?? "run")
}
export function widthLabel(width?: number) {
  return width === undefined ? "Once per run" : width + " px"
}
export const sourceLabels = { http: "HTTP", file: "File", adapter: "Adapter" }
export function scopeLabel(row: { width?: number; proof?: Pick<SourceProof, "kind" | "title"> }) {
  return row.proof ? sourceLabels[row.proof.kind] + " · " + row.proof.title : widthLabel(row.width)
}
export function widthsLabel(widths: number[]) {
  return widths.length ? widths.join(" / ") + " px" : "No browser"
}
export function browserAims(plan: Plan): Aim[] {
  return plan.agent?.checkpoints.filter((c) => !c.read) ?? plan.request.recording?.checkpoints ?? []
}
// An explicit error proves a failure on this screen. Its disappearance does
// not tell a fixed recording which control would prove the requested outcome.
export function hasFailureOnlyCheck(recording: Recording) {
  return recording.actions.some((a) => a.op === "checkpoint" && a.state === "blocking-message")
}
export function canSaveAgentPlan(run: Run) {
  return (
    !!run.plan.agent &&
    run.plan.effect === "interact" &&
    run.plan.widths.length > 0 &&
    !run.plan.inputKeys?.length &&
    !run.coverage.missing.length
  )
}
// Only offer complete public quotes from the selected recording. The reviewer
// may give an opinion, but the caller has to choose every accepted example.
export function wordingChoices(run: Run, width?: number) {
  const recording = width && run.recordings?.[width]
  if (!recording || run.plan.account || run.plan.inputKeys?.length) return []
  return run.rows.flatMap((row) => {
    if (
      row.width !== width ||
      row.quality ||
      row.check !== "agent" ||
      row.source !== "browser" ||
      row.status !== "review" ||
      !row.wording?.trim() ||
      row.wording.length > 320 ||
      !recording.actions.some(
        (a) =>
          a.op === "checkpoint" &&
          a.id === row.id &&
          !a.from &&
          (a.state === "text" || a.state === "accessible-name"),
      )
    )
      return []
    return [
      { id: row.id, title: row.title, expected: row.expected, quote: row.wording, review: row.wordingReview },
    ]
  })
}
export function probes(plan: Pick<Plan, "checks">) {
  return plan.checks.flatMap((c) => c.probes ?? [])
}
export function completeReadings(r: Run) {
  return probes(r.plan).every((p) =>
    r.rows.some(
      (row) =>
        row.check === "sources" &&
        row.id === p.id &&
        row.proof?.snapshot &&
        (row.status === "pass" || row.status === "fail"),
    ),
  )
}
export function condition(read: Reading) {
  const expected = read.from ? "the supplied " + read.from.replaceAll("-", " ") : JSON.stringify(read.value)
  if (read.items) {
    const labels = (path: string) =>
      path
        .slice(1)
        .split("/")
        .map((s) => s.replaceAll("~1", "/").replaceAll("~0", "~"))
        .join(" → ")
    const group =
      { all: "Every item", any: "At least one item", none: "No item" }[read.items.mode] +
      (read.path ? " in " + labels(read.path) : "")
    const field = read.items.path ? labels(read.items.path) : ""
    const item = group + (read.items.mode === "none" ? " may " : " must ")
    const relation = field ? "have " + field + " " : ""
    switch (read.op) {
      case "type":
        return item + (field ? relation : "be ") + "of type " + read.value + "."
      case "equals":
        return item + relation + "equal " + (field ? "to " : "") + expected + "."
      case "contains":
        return item + relation + (field ? "containing " : "contain ") + expected + "."
      case "count":
        return (
          item +
          relation +
          (field ? "with " : "have ") +
          expected +
          (read.value === 1 ? " entry." : " entries.")
        )
      case "exists":
        return item + "include " + field + "."
      case "missing":
        return item + "omit " + field + "."
      case "at-least":
      case "at-most":
        return (
          item +
          (field ? relation + "of " : "be ") +
          (read.op === "at-most" ? "at most " : "at least ") +
          expected +
          "."
        )
    }
  }
  const name = read.path || "The document"
  switch (read.op) {
    case "equals":
      return name + " equals " + expected + "."
    case "contains":
      return name + " includes " + expected + "."
    case "status":
      return "The server returns HTTP " + expected + "."
    case "content-type":
      return "The server declares media type " + read.value + "."
    case "max-ms":
      return "The complete response takes at most " + expected + " ms."
    case "max-bytes":
      return "The decoded response contains at most " + expected + (read.value === 1 ? " byte." : " bytes.")
    case "type":
      return name + " has type " + read.value + "."
    case "count":
      return name + " has " + expected + (read.value === 1 ? " item." : " items.")
    case "exists":
      return name + " is present."
    case "missing":
      return name + " is absent."
    case "at-least":
      return name + " is at least " + expected + "."
    case "at-most":
      return name + " is at most " + expected + "."
  }
}
export function criterionFor(probe: Probe) {
  return { ...probe, expected: condition(probe.read) }
}
export function plannedCriteria(
  plan: Plan,
): { checkpoint: Aim; check: string; widths: (number | undefined)[] }[] {
  const browser = plan.agent ? "agent" : "recording"
  return [
    ...browserAims(plan).map((checkpoint) => ({ checkpoint, check: browser, widths: [...plan.widths] })),
    ...probes(plan).map((probe) => ({
      checkpoint: criterionFor(probe),
      check: "sources",
      widths: [undefined],
    })),
  ]
}
