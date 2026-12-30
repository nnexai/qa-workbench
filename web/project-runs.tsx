import { useEffect, useState } from "preact/hooks"
import type { Catalog } from "../src/model.ts"
import type { Activity } from "../src/work/insights.ts"
import { api, displayDate, Icon, message, statuses } from "./ui.tsx"
import { isDeployment } from "../src/verify/site-notes.ts"
import { link as reportLink } from "./verify-shared.tsx"
import { firstCheckRoute } from "./first-check.tsx"

const kinds = { project: "Project", collection: "Collection", environment: "Environment", android: "Android" }
function reportPath(item: Activity[number]) {
  if (!("targets" in item)) return "#projects/" + item.id
  return isDeployment(item.targets[0])
    ? "#runs/report/" + item.id : reportLink(item.id)
}

function scope(item: Activity[number]) {
  if ("targets" in item && item.targets.length > 1 && isDeployment(item.targets[0]))
    return "Release suite · " + item.targets.map((t) => t.id).join(", ")
  if ("targets" in item)
    return item.targets
      .map((t) => kinds[t.kind] + " · " + (t.title === item.title ? t.id : t.title))
      .join(" / ")
  return [
    item.trial ? "Private trial" : "Project run",
    item.project !== item.title && item.project,
    item.commit,
  ]
    .filter(Boolean)
    .join(" · ")
}

function state(status: Activity[number]["status"]) {
  if (status === "queued") return "Queued"
  if (status === "stopping") return "Stopping…"
  if (status === "interrupted") return "Interrupted"
  if (status === "finished") return "Finished"
  if (status === "running") return statuses.running
  return statuses[status] + " when recorded"
}

export function RecentReports({ data }: { data: Catalog }) {
  const [items, setItems] = useState<Activity>([])
  const [more, setMore] = useState(false)
  const [error, setError] = useState("")
  useEffect(() => {
    const request = new AbortController()
    api<Activity>("work/activity", undefined, request.signal)
      .then((items) => {
        setItems(items)
        setError("")
      })
      .catch((e) => {
        if (!request.signal.aborted) setError(message(e))
      })
    return () => request.abort()
  }, [data])

  const deploy = (
    <a class="btn primary" href="#runs/deployment">
      <Icon name="globe" size={15} /> Test a deployment
    </a>
  )
  if (!items.length && !error) return (
    <div class="recent-reports row wrap">
      {deploy}
      <a class="btn" href={firstCheckRoute}>Test a URL</a>
    </div>
  )
  return (
    <section class="recent-reports" aria-label="Recent reports">
      <div class="row wrap spread">
        <h2>Recent reports</h2>
        <div class="row wrap">
          <a class="link" href="#runs/history">Deployment history</a>
          {deploy}
        </div>
      </div>
      {error && <p role="status">Could not refresh reports. {error}</p>}
      {!!items.length && (
        <div class="project-overview work-surface">
          {items.slice(0, more ? items.length : 2).map((item) => (
            <a key={item.id} href={reportPath(item)}>
              <span class="report-scope">{scope(item)}</span>
              <strong title={item.title}>{item.title}</strong>
              <span class="row wrap spread">
                {state(item.status)}
                <time dateTime={item.started}>{displayDate(item.started)}</time>
              </span>
              <Icon name="right" />
            </a>
          ))}
        </div>
      )}
      {items.length > 2 && (
        <button class="link" aria-expanded={more} onClick={() => setMore(!more)}>
          {more ? "Show fewer reports" : "Show all " + items.length + " recent reports"}
        </button>
      )}
    </section>
  )
}
