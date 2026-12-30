import { useEffect, useRef, useState } from "preact/hooks"
import type { Followup } from "../src/work/followup.ts"
import type { Summary, Work, WorkPlan } from "../src/work/types.ts"
import { ChangedFiles } from "./changes.tsx"
import { api, message, Modal, Notice } from "./ui.tsx"

type Change = "tracked" | { patch: string } | { fromTrial: string }
type Review = { plan: WorkPlan; change: Change; name: string }

function readPatch(file: File): Promise<Change> {
  if (file.size === 0 || file.size > 2 * 1024 * 1024) throw new Error("Choose a non-empty patch up to 2 MiB.")
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onloadend = () => {
      if (typeof reader.result !== "string" || !reader.result.includes(";base64,"))
        reject(new Error("Cannot read this patch. Choose the file again."))
      else resolve({ patch: reader.result.slice(reader.result.indexOf(",") + 1) })
    }
    reader.readAsDataURL(file)
  })
}

export function TrialDialog({
  work,
  earlier,
  recheck,
  close,
}: {
  work: Work
  earlier?: Followup["earlierCandidate"]
  recheck?: boolean
  close: () => void
}) {
  const file = useRef<HTMLInputElement>(null)
  const [preview, show] = useState<Review>()
  const [error, fail] = useState("")
  const [busy, setBusy] = useState<"preview" | "submit">()
  const id = work.id
  async function review(input?: File | "previous") {
    show(undefined)
    fail("")
    setBusy("preview")
    try {
      const change =
        input === "previous" ? { fromTrial: earlier!.work } : input ? await readPatch(input) : "tracked"
      const plan = await api<WorkPlan>("work/trial", { id, change })
      show({
        plan,
        change,
        name:
          input === "previous"
            ? "Earlier patch · " + earlier!.sha256.slice(0, 12)
            : (input?.name ?? "Tracked edits"),
      })
    } catch (e) {
      fail(message(e))
    } finally {
      setBusy(undefined)
    }
  }
  useEffect(() => {
    if (recheck && earlier) void review("previous")
  }, [])
  async function submit({ plan, change }: Review) {
    fail("")
    setBusy("submit")
    try {
      const result = await api<Summary>("work/trial", { id, change, stamp: plan.stamp })
      close()
      location.hash = result.view
    } catch (e) {
      fail(message(e))
      show(undefined)
    } finally {
      setBusy(undefined)
    }
  }
  const plan = preview?.plan
  const patch = plan?.source.patch
  return (
    <Modal title="Test a private fix" onClose={close}>
      <div class="modal-body trial-dialog">
        <p>
          Compare the fix with <code>{work.plan.source.commit.slice(0, 10)}</code>. Workbench keeps the
          original checks and any acceptance criteria. Your checkout stays untouched.
        </p>
        <div class="row wrap">
          {earlier && (
            <button class="btn" disabled={!!busy} onClick={() => review("previous")}>
              Use earlier patch
            </button>
          )}
          <button class="btn" disabled={!!busy} onClick={() => review()}>
            Use tracked edits
          </button>
          <button class="btn" disabled={!!busy} onClick={() => file.current?.click()}>
            Choose patch file
          </button>
          <input
            type="file"
            hidden
            ref={file}
            aria-label="Patch file"
            onChange={(e) => {
              const input = e.currentTarget.files?.[0]
              e.currentTarget.value = ""
              if (input) void review(input)
            }}
          />
        </div>
        <p class="minor">
          Tracked edits include staged and unstaged changes to this commit. New untracked files stay out. Use
          a trusted Git patch up to 2 MiB for another checkout.
        </p>
        {busy === "preview" && <p role="status">Checking the patch and original evidence…</p>}
        {preview && plan && patch && (
          <section aria-label="Trial preview" aria-live="polite">
            <h3>{preview.name}</h3>
            <p>
              {patch.files} changed {patch.files === 1 ? "file" : "files"} ·{" "}
              <code title={patch.sha256}>{patch.sha256.slice(0, 12)}</code>
            </p>
            <p>
              <strong>Checks</strong> · {plan.checks.map((c) => c.id).join(", ")}
            </p>
            <ChangedFiles changes={plan.changes} />
            {!!plan.gaps.length && <Notice>{plan.gaps.length} criteria still need evidence.</Notice>}
            {plan.trial?.checks.some((c) => c.outcome === "uncertain") && (
              <Notice>Some original observations were inconclusive. This trial will need review.</Notice>
            )}
            <p class="minor">
              This trial leaves project status and open requests unchanged. It can run for up to{" "}
              {plan.order.budget} seconds.
            </p>
          </section>
        )}
        {error && <Notice kind="error">{error}</Notice>}
        <div class="footer">
          <button class="btn" onClick={close}>
            Cancel
          </button>
          <button
            class="btn primary"
            disabled={!preview || !!busy}
            onClick={() => preview && submit(preview)}
          >
            {busy === "submit" ? "Starting…" : "Run trial"}
          </button>
        </div>
      </div>
    </Modal>
  )
}
