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
type Evidence = { link: string; title: string }

function EvidenceOptions({ choices, used }: { choices: Evidence[]; used?: string[] }) {
  return (
    <>
      {choices.map(({ link, title }) => (
        <option key={link} value={link} disabled={used?.includes(link)}>
          {link} · {title}
        </option>
      ))}
    </>
  )
}

function HoldWarning({ hold }: { hold?: Match["challenge"] }) {
  if (!hold) return null
  return (
    <p class="intake-scope">
      {hold.reason}{" "}
      {hold.view && (
        <a class="link" href={hold.view} target="_blank" rel="noreferrer">
          {hold.control ? "Review calibration" : "Review challenge"}
        </a>
      )}
      {hold.repeat && <><br /><code>{hold.repeat}</code></>}
    </p>
  )
}

function SharedEvidence({
  choices,
  criteria,
  draft,
  assign,
}: {
  choices: Evidence[]
  criteria: Criterion[]
  draft?: Draft
  assign: (link: string, rows: number[]) => void
}) {
  const open = criteria.flatMap((c, i) => (c.checks?.length ? [] : [i]))
  const leads = open.map((i) => {
    const hint = draft?.mappings[i]
    return hint?.text === criteria[i]!.text ? hint.suggestions[0]?.link : undefined
  })
  // A common first suggestion can fill the picker. Every target still needs
  // an explicit choice, and a second action applies the reviewed assignment.
  const common = leads.length > 1 && leads.every((link) => link === leads[0]) ? leads[0] : undefined
  const [link, choose] = useState(common ?? "")
  const [picked, pick] = useState<number[]>([])
  const available = (c: Criterion) => !!link && !c.checks?.includes(link) && (c.checks?.length ?? 0) < 40
  const targets = picked.filter((i) => available(criteria[i]!))
  const choice = choices.find((c) => c.link === link)
  return (
    <fieldset class="intake-shared">
      <legend>Assign one check to several criteria</legend>
      <label>
        Shared check or case
        <select
          value={link}
          onChange={(e) => {
            choose(e.currentTarget.value)
            pick([])
          }}
        >
          <option value="">Choose evidence</option>
          <EvidenceOptions choices={choices} />
        </select>
      </label>
      {choice && <p class="intake-scope">{choice.title}</p>}
      <HoldWarning hold={draft?.holds?.[link.split("/")[0]!]} />
      <div class="row wrap spread">
        <span>Choose only the criteria this verifies.</span>
        {!!open.length && (
          <button type="button" class="link" disabled={!choice} onClick={() => pick(open)}>
            Select unassigned
          </button>
        )}
      </div>
      {criteria.map((c, i) => (
        <label key={i} class="checkbox">
          <input
            type="checkbox"
            disabled={!available(c)}
            checked={targets.includes(i)}
            onChange={(e) => pick(e.currentTarget.checked ? [...picked, i] : picked.filter((n) => n !== i))}
          />
          <span>
            {i + 1}. {c.text}
            {!!c.checks?.length && <small>Already assigned · {c.checks.join(", ")}</small>}
          </span>
        </label>
      ))}
      <button
        type="button"
        class="btn primary"
        disabled={!choice || !targets.length}
        onClick={() => assign(link, targets)}
      >
        Assign to {targets.length} {targets.length === 1 ? "criterion" : "criteria"}
      </button>
    </fieldset>
  )
}

function Mapping({
  item,
  index,
  choices,
  hint,
  holds,
  originalLinks,
  change,
  remove,
}: {
  item: Criterion
  index: number
  choices: Evidence[]
  hint?: Match
  holds?: Draft["holds"]
  originalLinks?: string[]
  change: (item: Criterion) => void
  remove?: () => void
}) {
  const links = item.checks ?? []
  const hold = links.map((link) => holds?.[link.split("/")[0]!]).find(Boolean) ?? hint?.challenge
  // During a revision the previous links are visible before the draft
  // arrives. Keep them intact if a changed profile can no longer read it.
  const pinned = hint ? hint.explicit : originalLinks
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
        <div class="intake-evidence">
          {links.map((link) => {
            const locked = pinned?.includes(link)
            return (
              <div class="intake-choice" key={link}>
                {locked ? (
                  <span class="tiny selected">
                    <Icon name="lock" size={14} />
                    {link}
                  </span>
                ) : (
                  <button
                    type="button"
                    class="tiny selected"
                    aria-label={"Remove " + link + " from criterion " + (index + 1)}
                    onClick={() => change({ ...item, checks: links.filter((l) => l !== link) })}
                  >
                    {link}
                    <Icon name="cross" size={14} />
                  </button>
                )}
                <span>
                  {locked && <b>{hint ? "Required by ticket" : "Original link"} · </b>}
                  {choices.find((c) => c.link === link)?.title ?? "Unavailable in this profile"}
                </span>
              </div>
            )
          })}
          {hint?.basis === "previous" && hint.previous && links.join() === hint.checks?.join() && (
            <span class="minor">Reused from a verified request</span>
          )}
        </div>
      )}
      <HoldWarning hold={hold} />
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
            <EvidenceOptions choices={choices} used={links} />
          </select>
        </label>
        {!!offered?.length && (
          <div class="work-suggestions">
            <small>Suggestions by wording</small>
            {offered.map((s) => (
              <div class="intake-choice" key={s.link}>
                <button
                  class="tiny"
                  type="button"
                  title={"Matching words · " + s.hits.join(", ")}
                  aria-describedby={"suggestion-" + index + "-" + s.link}
                  disabled={links.length >= 40}
                  onClick={() => attach(s.link)}
                >
                  <Icon name="plus" size={13} />
                  {s.link}
                </button>
                <span id={"suggestion-" + index + "-" + s.link}>
                  {s.optional && <b>Optional · </b>}
                  {s.title}
                </span>
              </div>
            ))}
          </div>
        )}
      </div>
    </section>
  )
}

function RequestText({ brief, write }: { brief: string; write: (next: string) => void }) {
  const [error, setError] = useState("")
  return (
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
          setError("")
          write(e.currentTarget.value)
        }}
      />
      {error && <Notice kind="error">{error}</Notice>}
      <p class="minor">
        {brief.trim()
          ? "Editing the request refreshes its suggested checks."
          : "Matching stays on this computer. Only assigned evidence can verify a criterion."}
      </p>
    </div>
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
  const [manual, setManual] = useState(new Map<string, boolean>())
  const [sharing, setSharing] = useState(false)
  const [ref, setRef] = useState(original?.source.commit ?? p.ref)
  const [against, setAgainst] = useState(original?.reference?.commit ?? "")
  const [tracked, setTracked] = useState(false)
  const [title, setTitle] = useState(original?.title ?? "")
  const [confirm, setConfirm] = useState(original?.order.confirm ?? true)
  const [criteria, setCriteria] = useState<Criterion[]>(original?.order.criteria ?? [])
  const edits = useRef(new Map<number, Map<string, boolean>>())
  const [match, setMatch] = useState<{ input: string; draft?: Draft; error?: string }>()
  const [preview, setPreview] = useState<{ input: string; plan?: WorkPlan; error?: string }>()
  const [version, refresh] = useState(0)
  const [error, setError] = useState("")
  const [busy, setBusy] = useState(false)
  const delivery = useRef(crypto.randomUUID())
  const revision = tracked ? "HEAD" : ref.trim()
  const input = story && revision ? JSON.stringify([story, revision, version]) : ""
  const draft = match?.input === input ? match.draft : undefined
  const draftError = match?.input === input ? match.error : undefined
  const preparing = !!input && !draft && !draftError
  // Preserve deliberate additions and removals across revision changes.
  // Refresh only automatic links. Never carry an old match onto a held check.
  function assign(next: Criterion[]) {
    if (story && !prior) {
      next.forEach((c, i) => {
        const before = criteria[i]?.checks ?? []
        const after = c.checks ?? []
        const changed = edits.current.get(i) ?? new Map<string, boolean>()
        for (const id of before) if (!after.includes(id)) changed.set(id, false)
        for (const id of after) if (!before.includes(id)) changed.set(id, true)
        if (changed.size) edits.current.set(i, changed)
      })
    }
    setCriteria(next)
  }
  const fixed = !!original || !!story
  const evidence = p.checks.flatMap((c) => [
    { link: c.id, title: c.title },
    ...(c.cases ?? []).map((t) => ({ link: c.id + "/" + t.id, title: t.title })),
  ])
  const required = new Set(criteria.flatMap((c) => c.checks ?? []).map((link) => link.split("/")[0]))
  const gaps = criteria.filter((c) => !c.checks?.length)
  // Inferred defaults help explore an uncovered ticket. Once it is fully
  // assigned, keep only the linked checks and explicit extras. A revision
  // always retains its original scope.
  const fallback = story && !gaps.length ? [] : (draft?.order.checks ?? p.defaults)
  const selected = p.checks.filter((c) => {
    if (required.has(c.id)) return true
    if (original) return original.checks.some((v) => v.id === c.id)
    return manual.get(c.id) ?? fallback.includes(c.id)
  })
  const chooseSet = (all: boolean) => setManual(new Map(p.checks.map((c) => [c.id, all || c.required])))
  const controls = {
    order: {
      project: p.id,
      title: title.trim() || draft?.order.title || undefined,
      brief: story || undefined,
      ref: revision,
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
    !sharing &&
    !preparing &&
    (!draftError || !!prior) &&
    !!selected.length &&
    !!controls.order.ref &&
    !criteria.some((c) => !c.text.trim())
  const signature = valid ? JSON.stringify(controls) : ""
  const plan = signature && preview?.input === signature ? preview.plan : undefined
  useEffect(() => {
    setSharing(false)
    if (!input) return
    const controller = new AbortController()
    const timer = setTimeout(async () => {
      try {
        const request = { project: p.id, brief: story, ref: revision }
        const data = await api<Draft>("work/draft", request, controller.signal)
        if (controller.signal.aborted) return
        setMatch({ input, draft: data })
        if (!prior) {
          setCriteria((data.order.criteria ?? []).map((c, i) => {
            const changed = edits.current.get(i)
            if (!changed) return c
            const checks = new Set(c.checks)
            for (const [id, on] of changed) on ? checks.add(id) : checks.delete(id)
            return { ...c, checks: [...checks] }
          }))
        }
      } catch (e) {
        if (!controller.signal.aborted) setMatch({ input, error: message(e) })
      }
    }, 220)
    return () => {
      clearTimeout(timer)
      controller.abort()
    }
  }, [p.id, input, prior?.id])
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
        <RequestText
          brief={brief}
          write={(next) => {
            write(next)
            if (next.trim() !== story) {
              edits.current.clear()
              setMatch(undefined)
            }
            if (!next.trim()) setCriteria([])
          }}
        />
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
      {draftError && !prior ? (
        <Notice kind="error">{draftError}</Notice>
      ) : preparing && !prior ? (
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
              {criteria.length > 1 && criteria.every((c) => c.text.trim()) && (
                <button
                  class="link intake-toggle"
                  type="button"
                  aria-expanded={sharing}
                  onClick={() => setSharing(!sharing)}
                >
                  {sharing ? "Back to individual checks" : "Assign one check to several criteria"}
                </button>
              )}
              {sharing ? (
                <SharedEvidence
                  choices={evidence}
                  criteria={criteria}
                  draft={draft}
                  assign={(link, rows) => {
                    assign(
                      criteria.map((c, i) =>
                        rows.includes(i) ? { ...c, checks: [...(c.checks ?? []), link] } : c,
                      ),
                    )
                    setSharing(false)
                  }}
                />
              ) : (
                <>
                  {!!gaps.length && draft?.mappings.some((m) => m.suggestions.length) && (
                    <p class="minor">
                      Check the expected result before assigning. Similar wording can describe opposite
                      outcomes.
                    </p>
                  )}
                  {criteria.map((c, i) => (
                    <Mapping
                      key={i}
                      item={c}
                      index={i}
                      choices={evidence}
                      hint={draft?.mappings[i]?.text === c.text ? draft.mappings[i] : undefined}
                      holds={draft?.holds}
                      originalLinks={original?.order.brief ? original.order.criteria?.[i]?.checks : undefined}
                      change={(item) => assign(criteria.map((v, n) => (n === i ? item : v)))}
                      remove={fixed ? undefined : () => setCriteria(criteria.filter((_, n) => n !== i))}
                    />
                  ))}
                </>
              )}
              {!sharing && !!gaps.length && (
                <Notice kind="warn">A criterion without a check will keep this work unverified.</Notice>
              )}
            </div>
          )}
          {!fixed && !sharing && (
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
            <button type="button" class="link" onClick={() => chooseSet(false)}>
              Defaults
            </button>
            <button type="button" class="link" onClick={() => chooseSet(true)}>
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
              onChange={(e) => setManual(new Map(manual).set(c.id, e.currentTarget.checked))}
            />
            <span>
              {c.title}
              <small>
                {c.id} · {c.report === "exit" ? "Exit code" : c.report.toUpperCase()}
                {required.has(c.id)
                  ? " · Required by a criterion"
                  : story && !prior && selected.includes(c) && !manual.has(c.id)
                    ? " · Suggested until all criteria have checks"
                    : !c.required
                      ? " · Optional"
                      : ""}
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
        <span class={gaps.length && !sharing ? "work-plan-note intake-gaps" : "work-plan-note"}>
          {sharing
            ? "Review assignments"
            : gaps.length
              ? gaps.length + " unassigned"
              : plan
                ? "Ready to queue"
                : ""}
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
  const [version, refresh] = useState(0)
  const pick = project ?? choices?.find((p) => p.id === id)
  useEffect(() => {
    if (pick) return
    const abort = new AbortController()
    const reload = () => refresh((v) => v + 1)
    window.addEventListener("focus", reload)
    api<Board>("work", undefined, abort.signal)
      .then((data) => {
        if (abort.signal.aborted) return
        setChoices(data.projects)
        setError("")
        if (!id && data.projects.length === 1 && !data.unavailable.length) setId(data.projects[0]!.id)
      })
      .catch((e) => {
        if (!abort.signal.aborted) setError(message(e))
      })
    return () => {
      abort.abort()
      window.removeEventListener("focus", reload)
    }
  }, [!!pick, version])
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
            <p role="status">Loading projects…</p>
          ) : prior ? (
            <Notice kind="warn">Register this project again to update the request.</Notice>
          ) : choices.length ? (
            <p>Choose a project to see which checks can verify your request.</p>
          ) : (
            <div class="connect-project">
              <p>In a trusted Git checkout, inspect the suggested checks, then register the project once.</p>
              <pre>qa project inspect .{"\n"}qa project add .</pre>
              <p>Keep this window open. Your request will be here when you return.</p>
            </div>
          )}
          {!prior && <RequestText brief={brief} write={setBrief} />}
          <div class="footer">
            <button class="btn" onClick={close}>
              Cancel
            </button>
            <button type="button" class="btn" onClick={() => refresh((v) => v + 1)}>
              <Icon name="refresh" /> Refresh projects
            </button>
          </div>
        </div>
      )}
    </Modal>
  )
}
