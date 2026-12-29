import { useEffect, useState } from "preact/hooks"
import type { Run } from "../src/model.ts"
import { Icon, Modal, Notice } from "./ui.tsx"

type Subject =
  | { run: Run; collection?: never; saved?: never }
  | { run?: never; collection: string; saved?: boolean }
export function ExportDialog({ run, collection, saved, close }: Subject & { close: () => void }) {
  const [images, setImages] = useState(false)
  const [markdown, setMarkdown] = useState("")
  const [copied, setCopied] = useState(false)
  const [error, setError] = useState("")
  const base = run ? "/api/runs/" + run.id + "/" : "/api/collections/" + collection + (saved ? "/saved/" : "/")
  const [snapshot, setSnapshot] = useState("")
  const download = (asset: string) =>
    run ? base + asset : snapshot ? base + asset + "?snapshot=" + snapshot : undefined
  const shots = run ? new Set(run.rows.map((row) => row.evidence).filter(Boolean)).size : undefined
  useEffect(() => {
    const controller = new AbortController()
    void fetch(base + "brief.md", { signal: controller.signal })
      .then(async (res) => {
        if (!res.ok) throw new Error()
        const text = await res.text()
        if (controller.signal.aborted) return
        const signature = res.headers.get("X-QA-Snapshot")
        if (collection && !signature) throw new Error()
        setSnapshot(signature ?? "")
        setMarkdown(text)
      })
      .catch(() => {
        if (!controller.signal.aborted)
          setError("The brief could not be loaded. Refresh this page and try again.")
      })
    return () => controller.abort()
  }, [base])
  async function copy() {
    try {
      await navigator.clipboard.writeText(markdown)
      setError("")
      setCopied(true)
    } catch {
      setError(
        "Clipboard access was unavailable. Open the preview to select the text, or download the Markdown file.",
      )
    }
  }
  return (
    <Modal title={saved ? "Export saved tests" : "Export for agents"} onClose={close}>
      <div class="modal-body">
        {saved ? (
          <p>
            Includes every saved test name, any gaps and the latest matching evidence in this collection.
            Review the names and findings before sharing. Saved plans and private notes stay local.
          </p>
        ) : collection ? (
          <p>
            Includes the latest result per requirement and target, including exploratory runs. Withdrawn
            expectations are listed separately.
          </p>
        ) : (
          <p>
            Use the brief to draft tickets or slides. Each finding includes the observed behavior, expected
            result and evidence references across widths.
          </p>
        )}
        <div class="row wrap">
          <button class="btn" disabled={!markdown} onClick={copy}>
            <Icon name={copied ? "ok" : "copy"} />
            {copied ? "Copied" : "Copy Markdown"}
          </button>
          <a class="btn" download href={download("brief.md")}>
            <Icon name="file" />
            Brief .md
          </a>
          <a class="btn" download href={download("findings.json")}>
            <Icon name="list" />
            Findings .json
          </a>
        </div>
        {error && <Notice kind="error">{error}</Notice>}
        <details class="advanced export-preview" open={saved}>
          <summary>Preview the Markdown brief</summary>
          <pre tabIndex={0}>{markdown || "Loading…"}</pre>
        </details>
        <div>
          <h3>Portable bundle</h3>
          <p class="muted">
            Markdown, JSON and a schema for each result. Check for private information before sharing.
          </p>
        </div>
        {shots !== 0 && (
          <label class="checkbox">
            <input type="checkbox" checked={images} onChange={(e) => setImages(e.currentTarget.checked)} />
            {shots === undefined
              ? "Include referenced screenshots"
              : "Include " + shots + " local screenshot" + (shots === 1 ? "" : "s")}
          </label>
        )}
        <div class="footer">
          <button class="btn ghost" onClick={close}>
            Close
          </button>
          <a class="btn primary" download href={download(images ? "evidence.zip" : "handoff.zip")}>
            <Icon name="export" />
            Download ZIP
          </a>
        </div>
      </div>
    </Modal>
  )
}
