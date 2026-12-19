import type { Run } from "./model.ts"

// Keep evidence recorded before the stop. A worker can disappear after
// the last successful measurement but before review or final reporting.
export function interruption(run: Run) {
  if (!run.ended || run.verdict === "cancelled") return
  const reason = run.stopReason ?? recordedStop(run)
  if (!reason) return
  const last = run.activity?.at(-1)
  const pending = last?.tool === "role" ? last.role : undefined
  const stage =
    pending === "reviewer"
      ? "during review"
      : pending === "reporter"
        ? "while writing the report"
        : pending === "executor"
          ? "during test execution"
          : undefined
  const rows = run.rows.filter(
    (row) =>
      !row.quality &&
      row.source !== "completion" &&
      row.check !== "system" &&
      row.id !== "unreached" &&
      !(row.check === "agent" && row.id === "agent-outcome"),
  )
  const passed = rows.filter((row) => row.status === "pass").length
  const failed = rows.filter((row) => row.status === "fail").length
  const cause = reason === "timeout" ? "The test ran out of time" : "The run stopped unexpectedly"
  const summary =
    rows.length === 0
      ? "No test results were recorded."
      : rows.length === 1 && failed
        ? "The one recorded check failed."
        : passed === 0 && failed === 0
          ? "The recorded checks still need verification."
          : passed === rows.length
            ? passed === 1
              ? "The one recorded check passed."
              : `All ${passed} recorded checks passed.`
            : `Of ${rows.length} recorded ${rows.length === 1 ? "check" : "checks"}, ${passed} passed and ${failed} failed.`
  const next =
    run.plan.effect === "commit"
      ? "Confirm whether the submission went through before trying again."
      : pending === "reviewer" && rows.length
        ? "You can review the saved evidence in Evaluate without repeating the test."
        : ""
  const usageMayBeIncomplete = Object.values(run.plan.models ?? {}).some(Boolean)
  const message = [cause + (stage ? " " + stage : "") + ".", summary, next].filter(Boolean).join(" ")
  return { reason, pending, recorded: rows.length, passed, failed, usageMayBeIncomplete, message }
}

function recordedStop(run: Run): Run["stopReason"] {
  // Early run files only recorded an interruption in the runner timeline.
  const final = run.events?.at(-1)
  if (final?.kind === "warning" && final.text === "Run interrupted. The result is incomplete.")
    return "interrupted"
  if (final?.kind !== "system" || !final.text.startsWith("Run ended · ")) return
  const event = run.events.findLast((event) => event.kind === "warning")
  if (event?.text === "Worker ended before completing the plan.") return "worker"
  if (event?.text === "Time budget exhausted. No retry was attempted.") return "timeout"
}
