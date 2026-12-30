import { useEffect, useRef, useState } from "preact/hooks"
import type { Artifact, Attempt, CheckResult, Summary, Work } from "../src/work/types.ts"
import type { auditEvidence } from "../src/work/artifacts.ts"
import type { Board } from "../src/work/insights.ts"
import { ProjectForm } from "./work-form.tsx"
import { TrialDialog } from "./work-trial.tsx"
import { CompareFiles } from "./work-compare.tsx"
import type { Followup } from "../src/work/followup.ts"
import { LaterWork } from "./work-followup.tsx"
import { controlResult } from "../src/work/control-result.ts"
import { FaultState } from "./calibration.tsx"
import { FindChange } from "./isolate.tsx"
import { ChangedFiles, ChangedTests } from "./changes.tsx"
import { acceptance, evidenceCount, exampleChanges, namedCases, testCounts } from "../src/work/summary.ts"
import { api, Badge, displayDate, duration, Icon, message, Modal, Notice } from "./ui.tsx"

export function State({ value }: { value: Work["verdict"] | "untested" }) {
  if (value === "untested" || value === "queued")
    return (
      <span class="badge cancelled">
        <Icon name="time" size={14} />
        {value === "queued" ? "Queued" : "Untested"}
      </span>
    )
  return <Badge value={value} />
}

const describe = {
  candidate: "First run",
  reference: "Reference",
  confirmation: "Confirmation",
  reproduced: "Reproduced in a fresh copy",
  consistent: "Passed again in a fresh copy",
  changed: "Different result on repeat",
  unverified: "Repeat inconclusive",
  regression: "Passed on the reference",
  improved: "Failed on the reference",
  "still-failing": "Also failed on the reference",
  unchanged: "Both revisions passed",
  uncertain: "Comparison inconclusive",
}
function bytes(n: number) {
  return n < 1024
    ? n + " B"
    : n < 1024 ** 2
      ? Math.ceil(n / 1024) + " KB"
      : (n / 1024 ** 2).toFixed(1) + " MB"
}
type OpenFile = { file: Artifact; url: string }
function patchLines(text: string) {
  const lines = text.split(/(?<=\n)/)
  if (lines.length > 2000) return text
  return lines.map((line) => {
    const type = line.startsWith("+")
      ? "added"
      : line.startsWith("-")
        ? "removed"
        : /^(?:diff --git |@@ )/.test(line)
          ? "heading"
          : undefined
    return type ? <span class={"patch-" + type}>{line}</span> : line
  })
}
function Viewer({ files, start, close }: { files: OpenFile[]; start: number; close: () => void }) {
  const [index, setIndex] = useState(start)
  const { file, url } = files[index]!
  const image = file.name.endsWith(".png")
  const [content, setContent] = useState("")
  const [error, setError] = useState("")
  const [zoom, setZoom] = useState(false)
  const move = (n: number) => {
    setIndex((i) => Math.min(files.length - 1, Math.max(0, i + n)))
    setContent("")
    setZoom(false)
    setError("")
  }
  useEffect(() => {
    const controller = new AbortController()
    if (!image)
      void fetch(url, { signal: controller.signal })
        .then(async (res) => {
          if (!res.ok || res.headers.get("X-QA-SHA256") !== file.sha256) throw new Error()
          const text = await res.text()
          if (controller.signal.aborted) return
          setContent(
            text.length > 200000
              ? text.slice(0, 100000) + "\n\n[… download to read the entire file …]\n\n" + text.slice(-100000)
              : text,
          )
        })
        .catch(() => {
          if (!controller.signal.aborted) setError("Could not verify this file.")
        })
    const key = (e: KeyboardEvent) => {
      if (e.key === "ArrowRight" && index + 1 < files.length) move(1)
      if (e.key === "ArrowLeft" && index > 0) move(-1)
    }
    addEventListener("keydown", key)
    return () => {
      controller.abort()
      removeEventListener("keydown", key)
    }
  }, [url])
  return (
    <Modal title={file.name} onClose={close} wide>
      <div class="modal-body work-preview">
        <div class="row wrap spread">
          <div class="row">
            <button class="btn icon" disabled={!index} aria-label="Previous file" onClick={() => move(-1)}>
              <Icon name="back" />
            </button>
            <span>
              {index + 1} / {files.length}
            </span>
            <button
              class="btn icon"
              disabled={index + 1 >= files.length}
              aria-label="Next file"
              onClick={() => move(1)}
            >
              <Icon name="arrow" />
            </button>
          </div>
          <a class="btn" href={url} download={file.name.split("/").at(-1)}>
            <Icon name="export" />
            Download · {bytes(file.size)}
          </a>
        </div>
        {error ? (
          <Notice kind="error">{error}</Notice>
        ) : image ? (
          <div class="work-photo">
            <button onClick={() => setZoom(!zoom)} aria-label={zoom ? "Fit screenshot" : "Original size"}>
              <img
                class={zoom ? "actual" : ""}
                src={url}
                alt={file.name}
                onError={() => setError("Screenshot unavailable or changed.")}
              />
            </button>
          </div>
        ) : (
          <pre tabIndex={0}>
            {!content ? "Loading…" : file.name.endsWith(".patch") ? patchLines(content) : content}
          </pre>
        )}
        <small>SHA-256 · {file.sha256}</small>
      </div>
    </Modal>
  )
}

function AttemptFiles({ a, w, selected }: { a: Attempt; w: Work; selected?: string }) {
  const { id } = w
  const [file, setFile] = useState<number>()
  const files = a.artifacts
    .map((file, i) => ({ file, url: "/api/work/" + id + "/files/" + a.check + "/" + a.kind + "/" + i }))
    .sort((x, y) => Number(x.file.name.endsWith(".log")) - Number(y.file.name.endsWith(".log")))
  const images = files.filter((f) => f.file.name.endsWith(".png"))
  const docs = files.filter((f) => !f.file.name.endsWith(".png"))
  const cases = namedCases(w, a.check)
  return (
    <div class="attempt-files">
      {cases?.map((t) => {
        const status = a.kind === "candidate" ? t : a.tests?.cases?.find((c) => c.id === t.id)
        const links = files.filter(({ file }) => t.artifacts?.includes(file.name))
        return (
          <div key={t.id} class={"work-case" + (selected === t.id ? " focused" : "")}>
            <div class="row wrap">
              <State value={status?.outcome ?? "inconclusive"} />
              <strong>{t.title}</strong>
              <code>{a.check + "/" + t.id}</code>
            </div>
            <small>{[t.test].flat().join(" › ")}</small>
            {status?.reason && <div>{status.reason}</div>}
            {!!links.length && (
              <div class="row wrap">
                {links.map((entry) => (
                  <button
                    type="button"
                    class="link"
                    key={entry.url}
                    aria-label={"Open " + entry.file.name + " for " + t.title}
                    onClick={() => setFile(files.indexOf(entry))}
                  >
                    {entry.file.name}
                  </button>
                ))}
              </div>
            )}
          </div>
        )
      })}
      {!!a.tests?.failures.length && (
        <ul class="failed-tests">
          {a.tests.failures.map((name) => {
            const detail = a.tests?.diagnostics?.find((d) => d.test === name)
            return (
              <li key={name}>
                {detail ? (
                  <>
                    <strong>
                      {detail.hook && "Test hook · "}
                      {detail.message}
                    </strong>
                    {detail.values && (
                      <div>
                        Expected <code>{detail.values.expected}</code> · Observed{" "}
                        <code>{detail.values.actual}</code>
                      </div>
                    )}
                    <div>{name}</div>
                    {detail.frame && (
                      <div>
                        <small>First project frame · {detail.frame}</small>
                      </div>
                    )}
                    {detail.location && (
                      <small>
                        {detail.frame && "Declared at · "}
                        {detail.location}
                      </small>
                    )}
                  </>
                ) : (
                  name
                )}
              </li>
            )
          })}
        </ul>
      )}
      {a.issues?.map((issue) => (
        <small key={issue}>{issue}</small>
      ))}
      {!!a.tests?.skipped &&
        a.tests.diagnostics
          ?.filter((d) => !a.tests!.failures.includes(d.test))
          .map((d, i) => (
            <small key={i}>
              {d.test} · {d.message}
            </small>
          ))}
      {!!images.length && (
        <div class="work-gallery">
          {images.map((entry) => (
            <button key={entry.url} onClick={() => setFile(files.indexOf(entry))}>
              <img src={entry.url} alt="" loading="lazy" />
              <span>{entry.file.name}</span>
            </button>
          ))}
        </div>
      )}
      {!!docs.length && (
        <div class="row wrap work-files">
          {docs.map((entry) => (
            <button key={entry.url} class="tiny" onClick={() => setFile(files.indexOf(entry))}>
              <Icon name="file" size={14} />
              {entry.file.name}
              <small>{bytes(entry.file.size)}</small>
            </button>
          ))}
        </div>
      )}
      {file !== undefined && <Viewer files={files} start={file} close={() => setFile(undefined)} />}
    </div>
  )
}

function Result({ w, result: r, focus }: { w: Work; result: CheckResult; focus: boolean }) {
  const [kind, setKind] = useState<Attempt["kind"]>("candidate")
  const a = r.attempts.find((a) => a.kind === kind)!
  const card = useRef<HTMLDetailsElement>(null)
  const selected = focus ? location.hash.split("/")[3] : undefined
  useEffect(() => {
    if (focus && card.current) {
      card.current.open = true
      if (selected) setKind("candidate")
      const target = card.current.querySelector(".work-case.focused") ?? card.current
      target.scrollIntoView({ block: "start" })
    }
  }, [focus, selected])
  return (
    <details
      class="work-surface work-result"
      ref={card}
      open={focus || r.outcome !== "pass" || w.plan.checks.length === 1}
    >
      <summary>
        <State value={r.outcome} />
        <span class="work-titles">
          <strong>{r.title}</strong>
          <span>{r.reason}</span>
        </span>
        <span class="work-tags">
          {r.confirmation && (
            <span class={"work-flag " + (r.confirmation === "reproduced" ? "fail" : "review")}>
              {describe[r.confirmation]}
            </span>
          )}
          {r.comparison && <small>{describe[r.comparison]}</small>}
        </span>
        <Icon name="down" />
      </summary>
      <div class="work-check-body">
        <ChangedTests changes={exampleChanges(w, r)} />
        {r.attempts.length > 1 && (
          <div class="row wrap" aria-label="Attempts">
            {r.attempts.map((t) => (
              <button
                key={t.kind}
                aria-pressed={kind === t.kind}
                class={"tiny " + (kind === t.kind ? "selected" : "")}
                onClick={() => setKind(t.kind)}
              >
                <span class={"dot " + t.outcome} />
                {w.plan.source.patch && t.kind === "reference"
                  ? "Original commit"
                  : w.plan.source.patch && t.kind === "candidate"
                    ? "With patch"
                    : describe[t.kind]}
              </button>
            ))}
          </div>
        )}
        <div class="row wrap metadata">
          <span>
            <code>
              {(kind === "reference" ? w.plan.reference : w.plan.source)?.commit.slice(0, 10)}
              {kind !== "reference" && w.plan.source.patch && " + " + w.plan.source.patch.sha256.slice(0, 8)}
            </code>
            {a.check}
          </span>
          <span>{duration(a.durationMs)}</span>
          <span>{a.signal ?? (a.exit === null ? "No exit code" : "Exit " + a.exit)}</span>
          <span>{displayDate(a.started)}</span>
        </div>
        {r.attempts.length > 1 && (
          <div class="row wrap">
            <Badge value={a.outcome} /> {a.reason}
          </div>
        )}
        <AttemptFiles a={a} w={w} selected={selected} key={a.kind} />
        <FindChange work={w} check={r} />
      </div>
    </details>
  )
}

function ProofAudit({ w, update }: { w: Work; update: (w: Work) => void }) {
  const [audit, setAudit] = useState<ReturnType<typeof auditEvidence>>()
  const [error, setError] = useState("")
  async function verify() {
    try {
      setError("")
      setAudit(undefined)
      const { work, ...proof } = await api<ReturnType<typeof auditEvidence> & { work: Work }>(
        "work/" + w.id + "/verify",
      )
      setAudit(proof)
      update(work)
    } catch (e) {
      setError(message(e))
    }
  }
  useEffect(() => {
    void verify()
  }, [w.id])
  return (
    <div class="work-audit">
      {error && <Notice kind="error">{error}</Notice>}
      {audit?.intact ? (
        <span class="row">
          <Icon name="ok" /> {audit.checked} files verified{audit.patchIntact && " · patch verified"}
        </span>
      ) : audit ? (
        <Notice kind="warn">
          {audit.damaged.length
            ? "Missing or changed files · " + audit.damaged.join(", ")
            : "No files were recorded."}
        </Notice>
      ) : (
        !error && <span>Checking evidence…</span>
      )}
      <button class="link" onClick={verify}>
        Recheck evidence
      </button>
    </div>
  )
}

function ExportDialog({ w, close }: { w: Work; close: () => void }) {
  const [include, setInclude] = useState("summary")
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState("")
  const files = w.results.flatMap((r) => r.attempts.flatMap((a) => a.artifacts))
  const proof = files.filter((f) => !f.name.endsWith(".log"))
  const size = (items: Artifact[]) => bytes(items.reduce((sum, f) => sum + f.size, 0))
  const url = "/api/work/" + w.id + "/"
  async function download() {
    setBusy(true)
    setError("")
    try {
      const response = await fetch(url + include + ".zip")
      if (!response.ok) throw new Error((await response.json()).error ?? "Could not export this result.")
      const file = URL.createObjectURL(await response.blob())
      const link = document.createElement("a")
      link.href = file
      link.download = "qa-" + w.plan.order.project + "-" + w.id.slice(0, 8) + "-" + include + ".zip"
      link.click()
      setTimeout(() => URL.revokeObjectURL(file), 30000)
      close()
    } catch (e) {
      setError(message(e))
      setBusy(false)
    }
  }
  return (
    <Modal title="Export verified work" onClose={close}>
      <div class="modal-body project-form">
        <p>Each ZIP includes an offline report, a Markdown brief, a JSON receipt and a file manifest.</p>
        <div class="project-options">
          {[
            ["summary", "Summary only", "No screenshots, test files or logs"],
            ["evidence", "Include evidence", proof.length + " test files · " + size(proof)],
            ["all", "Include evidence and logs", files.length + " files · " + size(files)],
          ].map(([value, name, description]) => (
            <label key={value} class="checkbox">
              <input
                type="radio"
                name="include"
                checked={include === value}
                onChange={() => setInclude(value!)}
              />
              <span>
                {name}
                <small>{description}</small>
              </span>
            </label>
          ))}
        </div>
        <p class="minor">
          Check the files before sharing. Even a summary can contain private project names or requirements.
        </p>
        {include !== "summary" && (
          <Notice kind="warn">
            {include === "all"
              ? "Raw logs can reveal configuration, commands and test data."
              : "Screenshots and test files may contain sensitive details."}
          </Notice>
        )}
        {error && <Notice kind="error">{error}</Notice>}
        <div class="footer">
          <a class="btn" href={url + "result.json"} download>
            Raw JSON
          </a>
          <button class="btn primary" disabled={busy} onClick={download}>
            <Icon name="export" />
            {busy ? "Verifying…" : "Download ZIP"}
          </button>
        </div>
      </div>
    </Modal>
  )
}

export function WorkReport({ id }: { id: string }) {
  const [w, setWork] = useState<Work & { followup?: Followup }>()
  const [error, setError] = useState("")
  const [busy, setBusy] = useState("")
  const [action, setAction] = useState("")
  const [ref, setRef] = useState("")
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined
    const controller = new AbortController()
    const load = async () => {
      try {
        const next = await api<Work>("work/" + encodeURIComponent(id), undefined, controller.signal)
        if (controller.signal.aborted) return
        setWork(next)
        if (!next.ended) timer = setTimeout(load, 1200)
      } catch (e) {
        if (!controller.signal.aborted) setError(message(e))
      }
    }
    void load()
    return () => {
      clearTimeout(timer)
      controller.abort()
    }
  }, [id])
  const back = (
    <a class="link" href={w?.plan.control ? "#projects/controls" : "#projects"}>
      <Icon name="back" />
      {w?.plan.control ? "Test reliability" : "Projects"}
    </a>
  )
  if (!w)
    return (
      <section class="page">
        {back}
        {error ? <Notice kind="error">{error}</Notice> : <p>Loading work…</p>}
      </section>
    )
  async function change(op: string, extra?: object) {
    setBusy(op)
    setError("")
    try {
      const result = await api<Summary>("work/" + op, { id, ...extra })
      if (op === "retry") location.hash = "#projects/" + result.id
      if (op === "remove") location.hash = w?.plan.control ? "#projects/controls" : "#projects"
      if (op === "stop") setWork((item) => item && { ...item, stopped: true })
      setAction("")
    } catch (e) {
      setError(message(e))
    } finally {
      setBusy("")
    }
  }
  const { plan, verdict, results } = w
  const superseded = w.followup && w.followup.work !== w.id
  const control = controlResult(w)
  const total = testCounts(w)
  const focus = location.hash.split("/")[2]
  const criteria = acceptance(w)
  const assign = !!(w.ended && !plan.source.patch && plan.gaps.length)
  const baseline = (criteria && plan.reference?.commit) || plan.source.commit
  async function compare() {
    setBusy("compare")
    setError("")
    try {
      const board = await api<Board>("work")
      const current = board.projects.find((p) => p.id === plan.order.project)
      if (!current) throw new Error("Register this project again before checking a fix.")
      setRef(current.ref)
      setAction("compare")
    } catch (e) {
      setError(message(e))
    } finally {
      setBusy("")
    }
  }
  const first = [...results].sort((a, b) => Number(a.outcome === "pass") - Number(b.outcome === "pass"))
  return (
    <article class="page work-report">
      <div class="row wrap spread">
        {back}
        <div class="row wrap">
          {!w.ended ? (
            <button class="btn" disabled={!!busy || w.stopped} onClick={() => change("stop")}>
              <Icon name="stop" />
              {w.stopped ? "Stopping…" : "Stop work"}
            </button>
          ) : (
            <>
              <button class="btn" onClick={() => setAction("export")}>
                <Icon name="export" />
                Export
              </button>
              {superseded ? (
                <a class="btn primary" href={w.followup!.view}>
                  Open latest request
                </a>
              ) : (
                <>
                  {!control && !plan.isolation && !w.trialRemoved && (
                    <button class="btn" disabled={!!busy} onClick={() => change("retry")}>
                      <Icon name="refresh" />
                      {plan.source.patch ? "Repeat trial" : "Run again"}
                    </button>
                  )}
                  {!plan.source.patch &&
                    !plan.isolation &&
                    !w.error &&
                    !w.stopped &&
                    !w.integrity &&
                    w.verdict !== "cancelled" && (
                      <button class="btn" disabled={!!busy} onClick={() => setAction("trial")}>
                        Test a private fix
                      </button>
                    )}
                  {assign ? (
                    <button class="btn primary" disabled={!!busy} onClick={() => setAction("revise")}>
                      <Icon name="edit" /> Assign missing checks
                    </button>
                  ) : (
                    !plan.source.patch &&
                    !plan.isolation && (
                      <button class="btn primary" disabled={!!busy} onClick={compare}>
                        Check a fix
                      </button>
                    )
                  )}
                </>
              )}
            </>
          )}
        </div>
      </div>
      {error && !action && <Notice kind="error">{error}</Notice>}
      <section class="work-surface work-overview">
        <div class="row wrap">
          {control ? <FaultState state={control.state} /> : <State value={verdict} />} <h1>{plan.title}</h1>
        </div>
        <div class="row wrap metadata">
          <span>{plan.project}</span>
          <span>
            {plan.source.ref} <code title={plan.source.commit}>{plan.source.commit.slice(0, 10)}</code>
          </span>
          {plan.source.patch ? (
            <span>
              Patch <code title={plan.source.patch.sha256}>{plan.source.patch.sha256.slice(0, 10)}</code>
            </span>
          ) : (
            plan.reference && (
              <span>
                Reference <code title={plan.reference.commit}>{plan.reference.commit.slice(0, 10)}</code>
              </span>
            )
          )}
          <span>{displayDate(w.submitted)}</span>
          {w.started && w.ended && <span>{duration(Date.parse(w.ended) - Date.parse(w.started))}</span>}
          {plan.trial && !w.trialRemoved && (
            <a class="link" href={"#projects/" + plan.trial.id}>
              Original work
            </a>
          )}
          {w.trialRemoved && <span>Original work removed</span>}
          {w.previousRemoved && w.previous !== plan.trial?.id ? (
            <span>Earlier receipt removed</span>
          ) : (
            w.previous &&
            w.previous !== plan.trial?.id && (
              <a class="link" href={"#projects/" + w.previous}>
                Earlier work
              </a>
            )
          )}
        </div>
        {w.challenge && (
          <Notice>
            This report shows how the product behaved.{" "}
            <a class="link" href={"#projects/verify/" + w.challenge.verification}>
              See whether the checks detected deliberate faults
            </a>
          </Notice>
        )}
        {plan.isolation && (
          <Notice>
            Diagnostic run for <strong>{plan.isolation.check}</strong>. This revision stays separate from
            project results.{" "}
            <a class="link" href={"#projects/" + plan.isolation.id + "/" + plan.isolation.check}>
              Original regression
            </a>
          </Notice>
        )}
        {control && (
          <div class="fault-context">
            <strong>Deliberate fault · {control.reason}</strong>
            <span>Expected failure · {[control.failure].flat().join(" › ")}</span>
            <span class="row wrap">
              Modified copy <State value={verdict} /> Project status stays separate.
            </span>
          </div>
        )}
        <ChangedFiles changes={plan.changes} />
        <div class="work-facts">
          <span>
            <strong>
              {results.filter((r) => r.outcome === "pass").length} / {plan.checks.length}
            </strong>
            Checks passed
          </span>
          <span>
            <strong>{total.passed}</strong>Tests passed
          </span>
          <span>
            <strong class={total.failed ? "work-failed" : ""}>{total.failed}</strong>Tests failed
          </span>
          <span>
            <strong>{total.skipped}</strong>Tests skipped
          </span>
        </div>
        <CompareFiles work={w} />
        {!w.ended && (
          <div class="work-active row" role="status">
            <Icon name="running" />
            {w.current
              ? describe[w.current.kind] + " · " + w.current.check
              : w.started
                ? "Preparing a clean copy…"
                : "Waiting in the queue…"}
          </div>
        )}
        {w.error && <Notice kind="warn">{w.error}</Notice>}
        {w.ended && plan.source.patch && w.patchIntact && !control && (
          <Notice>
            This private patch was tested on <code>{plan.source.commit.slice(0, 12)}</code>. Review it for
            private content before sharing.{" "}
            <button type="button" class="link" onClick={() => setAction("patch")}>
              View changes
            </button>
            {" · "}
            <a class="link" href={"/api/work/" + w.id + "/change.patch"} download>
              Download tested patch
            </a>
          </Notice>
        )}
        {w.patchIntact === false && (
          <Notice kind="warn">
            The stored patch is missing or changed. The original measurements remain available, but this trial
            cannot be replayed.
          </Notice>
        )}
        {w.integrity && (
          <Notice kind="warn">
            Evidence changed after the recorded {w.integrity.recorded} result. Run the affected checks again.
            Missing or changed files · {w.integrity.damaged.join(", ")}
          </Notice>
        )}
        {!!plan.gaps.length && <Notice kind="warn">Missing checks for {plan.gaps.join(" · ")}</Notice>}
        {w.concerns?.map((c) => (
          <Notice kind="warn" key={c.check}>
            <strong>{c.check}</strong> · {c.reason}{" "}
            {c.removed ? (
              <span>Earlier receipt removed.</span>
            ) : (
              <a class="link" href={"#projects/" + c.id + "/" + c.check}>
                Earlier evidence
              </a>
            )}
          </Notice>
        ))}
        {control ? null : plan.source.patch ? (
          <Notice>
            <strong>Patch trial</strong> · {plan.source.patch.files}{" "}
            {plan.source.patch.files === 1 ? "file" : "files"} changed
            {plan.source.patch.origin === "tracked" ? " in your tracked edits" : " in the supplied patch"}.
            The comparison uses the original commit. Its project status stays separate.
            {plan.trial?.reference && (
              <>
                {" "}
                The original request used <code>{plan.trial.reference.slice(0, 10)}</code> as its earlier
                reference.
              </>
            )}
          </Notice>
        ) : (
          plan.source.trackedChanges && <Notice>Uncommitted edits were excluded from this test.</Notice>
        )}
        {plan.source.checkout !== plan.source.commit && (
          <Notice>Tested a different commit from the checkout at {plan.source.checkout.slice(0, 10)}.</Notice>
        )}
        {w.followup && <LaterWork item={w.followup} onTrial={() => setAction("retry-patch")} />}
        {criteria && (
          <div class="work-criteria">
            <div class="row spread wrap">
              <h3>Acceptance criteria</h3>
              {w.ended && !superseded && !plan.source.patch && (
                <button class="btn small" onClick={() => setAction("revise")}>
                  <Icon name="edit" size={15} /> Update coverage
                </button>
              )}
            </div>
            {plan.order.brief && (
              <details class="work-brief">
                <summary>Original request</summary>
                <pre>{plan.order.brief}</pre>
              </details>
            )}
            {criteria.map((criterion, i) => (
              <div key={i} class="row wrap">
                <State value={criterion.outcome} />
                <span>{criterion.text}</span>
                {criterion.checks.map((c) => (
                  <a key={c} class="link" href={"#projects/" + id + "/" + c}>
                    {c}
                  </a>
                ))}
              </div>
            ))}
          </div>
        )}
        {!!plan.omitted.length && <p class="minor">Outside this request · {plan.omitted.join(", ")}</p>}
      </section>
      <h2>Check results</h2>
      {first.map((r) => (
        <Result key={r.id} w={w} result={r} focus={focus === r.id} />
      ))}
      {plan.checks
        .filter((c) => !results.some((r) => r.id === c.id))
        .map((c) => (
          <div key={c.id} class="work-surface work-pending row">
            <State value={w.ended ? "inconclusive" : w.current?.check === c.id ? "running" : "queued"} />
            {c.title}
          </div>
        ))}
      <footer class="work-surface work-footer">
        {w.ended && <ProofAudit w={w} update={setWork} />}
        <p>
          Test totals count the first run on the requested revision. Repeats and reference checks keep
          separate evidence.
        </p>
        <details>
          <summary>Verification details</summary>
          <dl>
            <dt>Work</dt>
            <dd>{id}</dd>
            <dt>Commit</dt>
            <dd>{plan.source.commit}</dd>
            {plan.source.patch && (
              <>
                <dt>Patched tree</dt>
                <dd>{plan.source.patch.tree}</dd>
                <dt>Patch hash</dt>
                <dd>{plan.source.patch.sha256}</dd>
              </>
            )}
            {plan.reference && (
              <>
                <dt>Reference</dt>
                <dd>{plan.reference.commit}</dd>
              </>
            )}
            <dt>Profile hash</dt>
            <dd>{plan.profile}</dd>
            <dt>Budget</dt>
            <dd>{plan.order.budget} seconds</dd>
            <dt>Files</dt>
            <dd>{evidenceCount(w)}</dd>
          </dl>
          {w.ended && (
            <button class="link danger" onClick={() => setAction("remove")}>
              Remove work and evidence
            </button>
          )}
        </details>
      </footer>
      {action === "export" && <ExportDialog w={w} close={() => setAction("")} />}
      {action === "patch" && !control && plan.source.patch && (
        <Viewer
          files={[
            {
              file: {
                name: plan.order.project + "-" + w.id.slice(0, 8) + ".patch",
                size: plan.source.patch.size,
                sha256: plan.source.patch.sha256,
              },
              url: "/api/work/" + w.id + "/change.patch",
            },
          ]}
          start={0}
          close={() => setAction("")}
        />
      )}
      {(action === "trial" || action === "retry-patch") && (
        <TrialDialog
          work={w}
          earlier={w.followup?.earlierCandidate}
          recheck={action === "retry-patch"}
          close={() => setAction("")}
        />
      )}
      {action === "revise" && <ProjectForm prior={w} close={() => setAction("")} />}
      {(action === "remove" || action === "compare") && (
        <Modal
          title={action === "remove" ? "Remove this work?" : "Check a fix"}
          onClose={() => setAction("")}
        >
          <div class="modal-body">
            {action === "remove" ? (
              <p>
                This will permanently remove this receipt and all its evidence files. The project and other
                work stay in place.
              </p>
            ) : (
              <>
                <p>
                  Run the same selection on a new commit and on {baseline.slice(0, 10)}. The workbench
                  compares the measured results.
                </p>
                <label>
                  New revision
                  <input value={ref} onInput={(e) => setRef(e.currentTarget.value)} />
                </label>
              </>
            )}
            {error && <Notice kind="error">{error}</Notice>}
            <div class="footer">
              <button class="btn" onClick={() => setAction("")}>
                Cancel
              </button>
              {action === "remove" ? (
                <button class="btn danger" disabled={!!busy} onClick={() => change("remove")}>
                  Remove
                </button>
              ) : (
                <button
                  class="btn primary"
                  disabled={!!busy || !ref.trim()}
                  onClick={() => change("retry", { ref: ref.trim(), against: baseline })}
                >
                  Compare revisions
                </button>
              )}
            </div>
          </div>
        </Modal>
      )}
    </article>
  )
}
