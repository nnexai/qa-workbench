import type { NetworkEvidence } from "./http-observations.ts"

// Keep descriptions usable in the browser bundle without importing the
// response listener. Never surface a free-form input step as an action name.
export function networkAction(step: number | undefined, steps?: string[]) {
  const action = step && steps?.[step - 1]
  return action && /^(Click |Press (Enter|Space)\b)/.test(action) && !/(?:https?:\/\/|@|[\r\n])/i.test(action)
    ? action.slice(0, 90)
    : ""
}

type Event = NetworkEvidence[number]
function priority(item: Event) {
  return (
    (item.laterStatus ? 0 : 8) +
    (item.resource === "page" || item.resource === "data" ? 4 : 0) +
    (item.status >= 500 ? 2 : 0) +
    (item.step ? 1 : 0)
  )
}

// This is a headline for the timing of the request, never a diagnosis.
// The observation itself keeps every reported status in chronological order.
export function networkHighlight(row: { network?: NetworkEvidence; steps?: string[] }) {
  if (!row.network?.length) return
  const item = row.network.reduce((a, b) => (priority(b) >= priority(a) ? b : a))
  const action = networkAction(item.step, row.steps)
  const where = item.beforeInteraction
    ? " at startup"
    : action
      ? " at “" + action + "”"
      : item.step
        ? " at step " + item.step
        : ""
  const later = item.laterStatus ? " · later HTTP " + item.laterStatus : ""
  return { priority: priority(item), title: item.method + " returned HTTP " + item.status + where + later }
}
