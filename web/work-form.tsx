import type { ComponentChildren } from "preact"
import { useEffect, useRef, useState } from "preact/hooks"
import type { Board, ProjectStatus } from "../src/work/insights.ts"
import type { Draft } from "../src/work/intake.ts"
import type { Order, Summary, Work, WorkPlan } from "../src/work/types.ts"
import { api, Icon, message, Modal, Notice } from "./ui.tsx"

type Options = {
  project?: ProjectStatus
  prior?: Work
  text?: string
  back?: (text: string) => void
  close: () => void
}
type Criterion = NonNullable<Order["criteria"]>[number]
type Match = Draft["mappings"][number]

function Mapping({
  item,
  index,
  project,
  hint,
  change,
  remove,
}: {
  item: Criterion
  index: number
  project: ProjectStatus
  hint?: Match
  change: (item: Criterion) => void
  remove?: () => void
}) {
  const links = item.checks ?? []
  const attach = (link: string) => {
    if (link && !links.includes(link)) change({ ...item, checks: [...links, link] })
  }
  const offered = hint?.suggestions.filter((s) => !links.includes(s.link))
  return (
    <section class="project-clause">
      <div class="row spread">
        {remove ? (
          <label>
            Acceptance criterion {index + 1}
            <input
              required
              maxLength={1000}
              value={item.text}
              onInput={(e) => change({ text: e.currentTarget.value })}
            />
          </label>
        ) : (
          <strong>
            {index + 1}. {item.text}
          </strong>
        )}
        {remove && (
          <button type="button" class="icon" aria-label={"Remove criterion " + (index + 1)} onClick={remove}>
            <Icon name="trash" />
          </button>
        )}
      </div>
      {!!links.length && (
        <div class="row wrap">
          {links.map((link) => (
            <button
              type="button"
              key={link}
              class="tiny selected"
              aria-label={"Remove " + link + " from criterion " + (index + 1)}
              onClick={() => change({ ...item, checks: links.filter((l) => l !== link) })}
            >
              {link}
              <Icon name="cross" size={14} />
            </button>
          ))}
          {hint?.basis === "previous" && hint.previous && links.join() === hint.checks?.join() && (
            <span class="minor">Reused from a verified request</span>
          )}
        </div>
      )}
      <div class="project-links">
        <label>
          Evidence
          <select
            value=""
            disabled={links.length >= 40}
            onChange={(e) => {
              attach(e.currentTarget.value)
              e.currentTarget.value = ""
            }}
          >
            <option value="">{links.length ? "Add another check" : "Choose a check or case"}</option>
            {project.checks.flatMap((c) => [
              <option key={c.id} value={c.id} disabled={links.includes(c.id)}>
                {c.id} · {c.title}
              </option>,
              ...(c.cases ?? []).map((t) => {
                const link = c.id + "/" + t.id
                return (
                  <option key={link} value={link} disabled={links.includes(link)}>
                    {link} · {t.title}
                  </option>
                )
              }),
            ])}
          </select>
        </label>
        {!!offered?.length && (
          <div class="work-suggestions">
            <small>Suggestions</small>
            <div class="row wrap">
              {offered.map((s) => (
                <button
                  key={s.link}
                  class="tiny"
                  type="button"
                  title={s.title + " · " + s.hits.join(", ")}
                  onClick={() => attach(s.link)}
                >
                  <Icon name="plus" size={13} />
                  {s.link}
                </button>
              ))}
            </div>
          </div>
        )}
      </div>
    </section>
  )
}

function Editor({
  project: p,
  prior,
  close,
  brief,
  write,
  header,
}: {
  project: ProjectStatus
  prior?: Work
  close: () => void
  brief: string
  write: (value: string) => void
  header: ComponentChildren
}) {
  const original = prior?.plan
  const story = brief.trim()
  const [picked, setPicked] = useState(original?.checks.map((c) => c.id) ?? p.defaults)
  const [ref, setRef] = useState(original?.source.commit ?? p.ref)
  const [against, setAgainst] = useState(original?.reference?.commit ?? "")
  const [tracked, setTracked] = useState(false)
  const [title, setTitle] = useState(original?.title ?? "")
  const [confirm, setConfirm] = useState(original?.order.confirm ?? true)
  const [criteria, setCriteria] = useState<Criterion[]>(original?.order.criteria ?? [])
  const [draft, setDraft] = useState<Draft>()
  const [draftError, setDraftError] = useState("")
  const [preview, setPreview] = useState<{ input: string; plan?: WorkPlan; error?: string }>()
  const [version, refresh] = useState(0)
  const [error, setError] = useState("")
  const [busy, setBusy] = useState(false)
  const delivery = useRef(crypto.randomUUID())
  const preparing = !!story && !prior && draft?.order.brief !== story
  const fixed = !!original || !!story
  const required = new Set(criteria.flatMap((c) => c.checks ?? []).map((link) => link.split("/")[0]))
  const selected = p.checks.filter((c) => picked.includes(c.id) || required.has(c.id))
  const gaps = criteria.filter((c) => !c.checks?.length)
  const controls = {
    order: {
      project: p.id,
      title: title.trim() || draft?.order.title || undefined,
      brief: story || undefined,
      ref: tracked ? "HEAD" : ref.trim(),
      against: tracked ? undefined : against.trim() || undefined,
      checks: selected.map((c) => c.id),
      confirm,
      budget: original?.order.budget,
      criteria: criteria.length
        ? criteria.map(({ text, checks }) => ({ text, checks: checks?.length ? checks : undefined }))
        : undefined,
      key: delivery.current,
    },
    tracked,
    previous: prior?.id,
  }
  const valid =
    !preparing && !!selected.length && !!controls.order.ref && !criteria.some((c) => !c.text.trim())
  const signature = valid ? JSON.stringify(controls) : ""
  const plan = signature && preview?.input === signature ? preview.plan : undefined
  useEffect(() => {
    setDraftError("")
    if (!story) return
    const controller = new AbortController()
    const timer = setTimeout(async () => {
      try {
        const data = await api<Draft>("work/draft", { project: p.id, brief: story }, controller.signal)
        if (controller.signal.aborted) return
        setDraft(data)
        if (!prior) {
          setCriteria(data.order.criteria ?? [])
          setPicked(data.order.checks ?? p.defaults)
        }
      } catch (e) {
        if (!controller.signal.aborted && !prior) setDraftError(message(e))
      }
    }, 220)
    return () => {
      clearTimeout(timer)
      controller.abort()
    }
  }, [p.id, story, prior?.id])
  useEffect(() => {
    if (!signature) return
    const controller = new AbortController()
    const timer = setTimeout(async () => {
      try {
        const value = await api<WorkPlan>("work/preview", controls, controller.signal)
        if (!controller.signal.aborted) setPreview({ input: signature, plan: value })
      } catch (e) {
        if (!controller.signal.aborted) setPreview({ input: signature, error: message(e) })
      }
    }, 160)
    return () => {
      clearTimeout(timer)
      controller.abort()
    }
  }, [signature, version])
  async function submit() {
    if (busy || !plan?.stamp) return
    setBusy(true)
    setError("")
    try {
      const latest = await api<Summary>("work/queue", { ...controls, stamp: plan.stamp })
      close()
      location.hash = "#projects/" + latest.id
    } catch (e) {
      setError(message(e))
      setPreview(undefined)
      refresh((n) => n + 1)
      setBusy(false)
    }
  }
  return (
    <form
      class="modal-body project-form"
      onSubmit={(e) => {
        e.preventDefault()
        void submit()
      }}
    >
      {header}
      {!!p.description && <p>{p.description}</p>}
      {!prior && (!criteria.length || !!story) && (
        <div class="requirement-field">
          <div class="row wrap spread">
            <label for="work-requirement">What should we verify?</label>
            <label class="file-picker">
              <Icon name="file" size={15} />
              Load file
              <input
                type="file"
                aria-label="Load project requirement"
                accept=".txt,.md,text/plain,text/markdown"
                onChange={async (e) => {
                  const file = e.currentTarget.files?.[0]
                  e.currentTarget.value = ""
                  if (!file) return
                  try {
                    if (file.size > 48000) throw new Error("Use up to 12,000 characters.")
                    const value = await file.text()
                    if (!value.trim() || value.length > 12000) throw new Error("Use 1–12,000 characters.")
                    setError("")
                    write(value)
                  } catch (e) {
                    setError(message(e))
                  }
                }}
              />
            </label>
          </div>
          <textarea
            id="work-requirement"
            rows={4}
            maxLength={12000}
            value={brief}
            placeholder="Paste a ticket or list of criteria, or leave blank to run the selected checks."
            onInput={(e) => {
              const next = e.currentTarget.value
              write(next)
              if (!next.trim()) {
                setDraft(undefined)
                setCriteria([])
                setPicked(p.defaults)
              }
            }}
          />
          <p class="minor">
            {story
              ? "Editing the request refreshes its suggested checks."
              : "Matching stays on this computer. Only assigned evidence can verify a criterion."}
          </p>
        </div>
      )}
      {original ? (
        <Notice>
          Keep the original request and selection. Assign evidence below and run a linked verification.
        </Notice>
      ) : (
        <label>
          Work title <span class="minor">Optional</span>
          <input
            value={title}
            placeholder={draft?.order.title ?? p.name}
            onInput={(e) => setTitle(e.currentTarget.value)}
            maxLength={240}
          />
        </label>
      )}
      {draftError ? (
        <Notice kind="error">{draftError}</Notice>
      ) : preparing ? (
        <small>Matching installed checks…</small>
      ) : (
        <>
          {!!criteria.length && (
            <div class="project-mappings">
              <div class="row spread wrap">
                <h3>Acceptance criteria</h3>
                <span>
                  {criteria.length - gaps.length} of {criteria.length} assigned
                </span>
              </div>
              {criteria.map((c, i) => (
                <Mapping
                  key={i}
                  item={c}
                  index={i}
                  project={p}
                  hint={draft?.mappings[i]?.text === c.text ? draft.mappings[i] : undefined}
                  change={(item) => setCriteria((current) => current.map((v, n) => (n === i ? item : v)))}
                  remove={fixed ? undefined : () => setCriteria(criteria.filter((_, n) => n !== i))}
                />
              ))}
              {!!gaps.length && (
                <Notice kind="warn">A criterion without a check will keep this work unverified.</Notice>
              )}
            </div>
          )}
          {!fixed && (
            <button
              type="button"
              class="link"
              disabled={criteria.length >= 40}
              onClick={() => setCriteria([...criteria, { text: "" }])}
            >
              <Icon name="plus" />
              Add acceptance criterion
            </button>
          )}
        </>
      )}
      <div class="row wrap spread">
        <h3>Checks</h3>
        {!prior && (
          <div class="row">
            <button type="button" class="link" onClick={() => setPicked(p.defaults)}>
              Defaults
            </button>
            <button type="button" class="link" onClick={() => setPicked(p.checks.map((c) => c.id))}>
              Select all
            </button>
          </div>
        )}
      </div>
      <div class="project-options">
        {p.checks.map((c) => (
          <label key={c.id} class="checkbox">
            <input
              type="checkbox"
              checked={selected.includes(c)}
              disabled={!!prior || required.has(c.id)}
              onChange={(e) =>
                setPicked(e.currentTarget.checked ? [...picked, c.id] : picked.filter((s) => s !== c.id))
              }
            />
            <span>
              {c.title}
              <small>
                {c.id} · {c.report === "exit" ? "Exit code" : c.report.toUpperCase()}
                {required.has(c.id) ? " · Required by a criterion" : !c.required ? " · Optional" : ""}
              </small>
            </span>
          </label>
        ))}
      </div>
      {!prior && p.current?.trackedChanges && (
        <label class="checkbox">
          <input type="checkbox" checked={tracked} onChange={(e) => setTracked(e.currentTarget.checked)} />
          Test my tracked edits against HEAD
        </label>
      )}
      {tracked ? (
        <Notice kind="warn">
          This trial saves the staged and unstaged patch privately. Untracked files are excluded. The trial
          leaves project status unchanged.
        </Notice>
      ) : (
        <div class="project-refs">
          <label>
            Revision
            <input required value={ref} onInput={(e) => setRef(e.currentTarget.value)} />
          </label>
          <label>
            Compare with <span class="minor">Optional</span>
            <input
              placeholder="Commit or branch"
              value={against}
              disabled={!!original?.reference}
              onInput={(e) => setAgainst(e.currentTarget.value)}
            />
          </label>
        </div>
      )}
      {!prior && (
        <label class="checkbox">
          <input type="checkbox" checked={confirm} onChange={(e) => setConfirm(e.currentTarget.checked)} />
          Repeat failed checks once in a fresh copy
        </label>
      )}
      {plan && (
        <div class="work-plan" aria-live="polite">
          <div class="row wrap">
            <strong>Planned revision</strong>
            <code>
              {plan.source.ref} · {plan.source.commit.slice(0, 10)}
            </code>
            {plan.source.patch && <span>+ {plan.source.patch.files} changed files</span>}
            {plan.reference && (
              <span>
                compared with <code>{plan.reference.commit.slice(0, 10)}</code>
              </span>
            )}
          </div>
          <small>
            {plan.omitted.length
              ? "Outside this run · " + plan.omitted.join(", ")
              : "All installed checks selected"}
            {plan.source.trackedChanges && !tracked && " · Local edits excluded"}
          </small>
        </div>
      )}
      {signature && signature === preview?.input && preview.error && (
        <Notice kind="error">{preview.error}</Notice>
      )}
      {error && <Notice kind="error">{error}</Notice>}
      <div class="footer">
        <span class="work-plan-note">
          {gaps.length ? gaps.length + " unassigned" : plan ? "Ready to queue" : ""}
        </span>
        <button type="button" class="btn" onClick={close}>
          Cancel
        </button>
        <button class="btn primary" disabled={busy || !plan?.stamp}>
          <Icon name="play" />
          {prior
            ? "Verify assignments"
            : "Queue " + selected.length + (selected.length === 1 ? " check" : " checks")}
        </button>
      </div>
    </form>
  )
}

export function ProjectForm({ project, prior, text = "", back, close }: Options) {
  const [brief, setBrief] = useState(prior?.plan.order.brief ?? text)
  const [choices, setChoices] = useState<ProjectStatus[]>()
  const [id, setId] = useState(prior?.plan.order.project ?? project?.id ?? "")
  const [error, setError] = useState("")
  useEffect(() => {
    if (project) return
    const abort = new AbortController()
    api<Board>("work", undefined, abort.signal)
      .then((data) => {
        if (!abort.signal.aborted) setChoices(data.projects)
      })
      .catch((e) => {
        if (!abort.signal.aborted) setError(message(e))
      })
    return () => abort.abort()
  }, [project])
  const pick = project ?? choices?.find((p) => p.id === id)
  const header = (
    <>
      {back && (
        <button type="button" class="link" onClick={() => back(brief)}>
          <Icon name="back" />
          Browser test
        </button>
      )}
      {!project && !prior && !!choices?.length && (
        <label>
          Local project
          <select value={id} onChange={(e) => setId(e.currentTarget.value)}>
            <option value="">Choose a registered checkout</option>
            {choices.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name}
              </option>
            ))}
          </select>
        </label>
      )}
    </>
  )
  return (
    <Modal title={prior ? "Update coverage" : (project?.name ?? "New project test")} wide onClose={close}>
      {pick ? (
        <Editor
          key={pick.id}
          project={pick}
          prior={prior}
          close={close}
          brief={brief}
          write={setBrief}
          header={header}
        />
      ) : (
        <div class="modal-body project-form">
          {header}
          {error ? (
            <Notice kind="error">{error}</Notice>
          ) : !choices ? (
            <p>Loading projects…</p>
          ) : prior ? (
            <Notice kind="warn">Register this project again to update the request.</Notice>
          ) : choices.length ? (
            <p>Use a ticket or choose checks to run against a private copy of a local Git commit.</p>
          ) : (
            <p>
              Register a trusted Git checkout with <code>qa project add PATH</code> to use local checks.
            </p>
          )}
          <div class="footer">
            <button class="btn" onClick={close}>
              Cancel
            </button>
          </div>
        </div>
      )}
    </Modal>
  )
}
