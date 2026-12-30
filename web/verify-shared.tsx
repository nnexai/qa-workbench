import { place } from "./routes.ts"
import { ChangedFiles } from "./changes.tsx"
import { FaultPreview } from "./verify-challenge.tsx"
import { investigationPlan } from "../src/verify/investigation-notes.ts"
import type { ComponentChildren } from "preact"
import type { Preview, Subject } from "../src/verify/plan.ts"
import { emulatorName, emulatorOf, guestUrl, MacTrust, onMac } from "./android-emulator.tsx"
import { StagingReview } from "./staging.tsx"
import { Badge, Icon, Notice } from "./ui.tsx"

export const home = "#projects/verify"
export const link = (id: string) => home + "/" + id
// Name a target to open a suite at that part of the report.
export const runReport = (id: string, target?: { kind: string; id: string }) =>
  "#runs/report/" + id + (target ? "/" + target.kind + "-" + target.id : "")
// A step number is only unique within one journey, so its images name it too.
export const screenPath = (id: string, journey: string, file: string) =>
  "/api/verify/" + id + "/journeys/" + journey + "/" + file
export const count = (n: number, label: string) => n + " " + label + (n === 1 ? "" : "s")
export const status = (s: string) => {
  if (
    s === "pass" ||
    s === "fail" ||
    s === "review" ||
    s === "inconclusive" ||
    s === "cancelled" ||
    s === "running"
  )
    return <Badge value={s} />
  const names: Record<string, string> = {
    separate: "Separate run",
    agent: "Needs model",
    withdrawn: "Withdrawn",
    unavailable: "Unavailable",
    ready: "Ready",
  }
  return <span class="badge cancelled">{names[s] ?? s}</span>
}
export const errorBox = (error: string) => error && <Notice kind="error">{error}</Notice>

export function Layout({ children, detail = false }: { children: ComponentChildren; detail?: boolean }) {
  const hash = location.hash
  const apps = place(hash) === "apps"
  const root = apps && (!hash.startsWith("#runs/") || hash === "#runs/deployment")
  const runs = hash.startsWith("#runs/")
  const [href, label] = apps ? ["#apps", "All apps"]
    : runs ? ["#runs", "All results"]
    : detail ? [home, "Combined reports"] : ["#projects", "Projects"]
  return (
    <section class="page verification">
      {!root && (
        <a class="link verification-back" href={href}>
          <Icon name="back" size={15} /> {label}
        </a>
      )}
      {children}
    </section>
  )
}

type SavedTest = Extract<Subject, { kind: "environment"; plan: unknown }>["plan"]["tests"][number]
export const testFacts = (t: SavedTest) =>
  (t.widths.length
    ? [t.widths.join(" / ") + " px", t.account ?? "Guest", t.effect === "inspect" ? "View only" : t.effect === "interact" ? "Interact" : "", t.screenshots && "Screenshots"].filter(Boolean).join(" · ")
    : "API · Guest GET") + (t.endpoints?.length ? (t.widths.length ? " · API " : " · ") + t.endpoints.join(", ") : "")

export function Inspect({ s, window = false }: { s: Subject; window?: boolean }) {
  const failed = "blocked" in s
  const p = !failed && s.kind === "project" ? s.plan : undefined
  const saved = !failed && (s.kind === "collection" || s.kind === "environment") ? s.plan : undefined
  const phone = !failed && s.kind === "android" ? s.plan : undefined
  const emulator = phone && emulatorOf(phone)
  const excluded = saved?.tests.filter((t) => t.status !== "ready") ?? []
  const issues = failed ? 1 : p ? p.gaps.length : phone ? 0 : excluded.length + Number(!saved?.tests.length)
  return (
    <div class="verify-inspect">
      <div class="row wrap spread">
        <b>{s.title}</b>
        {issues > 0 ? (
          <span class="verify-gap">{count(issues, "gap")}</span>
        ) : (
          <span class="muted small">{p ? p.source.commit.slice(0, 10) : phone ? "Android" : "Saved tests"}</span>
        )}
      </div>
      {failed && <p class="verify-issue">{s.blocked}</p>}
      {phone && (
        <>
          <p>{phone.package} · {phone.version} · {phone.guest || phone.staging ? "Private emulator" : "Offline emulator"} · {emulatorName(emulator)}</p>
          {onMac(emulator) && <p class="small muted phone-trust"><MacTrust /></p>}
          {phone.guest && (
            <p class="verify-next">Guest GET · {phone.guest.environment} / {phone.guest.source} · {phone.guest.host}.
              {" "}The app must read <b>{guestUrl}</b> on this phone{!onMac(emulator) && " (older builds can use 10.0.2.2)"}. Up to eight requests are allowed.</p>
          )}
          {phone.staging && <StagingReview staging={phone.staging} />}
          <p class="small muted">APK SHA-256 · {phone.sha256}</p>
          <ol class="phone-steps">{phone.steps.map((step) => (
            <li>
              {step.title}
              {step.path && phone.staging && (
                <small class="muted"> · WebView {phone.staging.origins.length > 1 && phone.staging.origins[step.origin ?? 0]}
                  {step.title.endsWith(" on " + step.path) && phone.staging.origins.length === 1 ? "" : step.path}#{step.id}</small>
              )}
            </li>
          ))}</ol>
        </>
      )}
      {p && (
        <>
          <p class="muted small">
            {p.source.ref} · {count(p.checks.length, "check")} · {Math.ceil(p.order.budget / 60)} min limit
          </p>
          <p>{p.checks.map((c) => c.id).join(" · ")}</p>
          <ChangedFiles changes={p.changes} />
          {"challenge" in s && s.challenge && <FaultPreview plan={s.challenge} />}
          {s.kind === "project" && "previous" in s && s.previous && (
            <p class="muted small">
              Follows{" "}
              <a class="link" href={"#projects/" + s.previous}>
                earlier work
              </a>
            </p>
          )}
          {p.source.trackedChanges && <p class="verify-issue">Local tracked edits will be left out.</p>}
          {p.reference && <p>Compare with {p.reference.commit.slice(0, 10)}</p>}
          {"investigation" in s && s.investigation && (
            <p class="muted small">
              {investigationPlan(s.investigation)}{" "}
              {s.investigation.distance > 1 && "Intermediate checks have separate time limits."}{" "}
              {s.investigation.baseline && (
                <a class="link" href={"#projects/" + s.investigation.baseline}>
                  Earlier pass
                </a>
              )}
            </p>
          )}
          {p.gaps.map((gap) => (
            <p class="verify-issue">No check assigned · {gap}</p>
          ))}
          <details>
            <summary>Inspect coverage</summary>
            {p.checks.map((c) => (
              <p>
                <b>{c.id}</b> · {c.title}
              </p>
            ))}
            {p.order.criteria?.map((c) => (
              <p>
                {c.text} · {c.checks?.join(", ") || "No check"}
              </p>
            ))}
            {!!p.omitted.length && <p class="muted">Outside this run · {p.omitted.join(", ")}</p>}
          </details>
        </>
      )}
      {saved && (
        <>
          {!failed && s.kind === "environment" && s.release && (
            <p class="verify-next">Confirm {s.release.expected} at {s.release.source} {s.release.path} {window ? "again just before and after these tests." : "before and after testing."}
              {!window && s.waitSeconds ? " Wait up to " + s.waitSeconds + " seconds for rollout." : ""}</p>
          )}
          <p>
            {saved.tests.length - excluded.length} of {saved.tests.length} saved tests ready
          </p>
          {!saved.tests.length && <p class="verify-issue">No saved tests in this selection.</p>}
          {saved.tests.map((t) => (
            <p class={t.status === "ready" ? "small muted" : "verify-issue"}>
              {t.name}
              {t.simulated ? " · simulated" : ""}
              {t.status !== "ready" &&
                " · " +
                  (t.reason ??
                    (t.status === "separate"
                      ? "Run this submission separately."
                      : "Requires a separate model run."))}
              {t.status === "ready" && "widths" in t && <small> {testFacts(t)}</small>}
            </p>
          ))}
        </>
      )}
    </div>
  )
}

export const runnable = (plan: Preview) =>
  !plan.releaseWindow?.checks.some((c) => c.blocked) &&
  plan.subjects.some(
    (s) => !("blocked" in s) && (s.kind === "project" || s.kind === "android" || s.plan.tests.some((t) => t.status === "ready")),
  )
