import { useEffect, useState } from "preact/hooks"
import type { compareEvidence } from "../src/work/compare.ts"
import type { Work } from "../src/work/types.ts"
import { comparisons, type FilePair, type LocatedFile } from "../src/work/pairs.ts"
import { api, Icon, message, Modal, Notice } from "./ui.tsx"

type Detail = ReturnType<typeof compareEvidence>["pairs"][number]
const labels = {
  same: "Identical bytes",
  changed: "Different bytes",
  "left-only": "Only on left",
  "right-only": "Only on right",
}
const url = (id: string, check: string, f: LocatedFile) =>
  "/api/work/" + id + "/files/" + check + "/" + f.kind + "/" + f.index

function Preview({ id, file }: { id: string; file: FilePair }) {
  const [detail, setDetail] = useState<Detail>()
  const [error, setError] = useState("")
  const [mode, setMode] = useState("Both")
  const [zoom, setZoom] = useState(false)
  const { check, name, against } = file
  useEffect(() => {
    const controller = new AbortController()
    void api<Detail>("work/compare", { id, check, name, attempt: against }, controller.signal)
      .then((result) => {
        if (result.left?.sha256 !== file.left?.sha256 || result.right?.sha256 !== file.right?.sha256)
          throw new Error("The files changed. Recheck the work before comparing again.")
        if (!controller.signal.aborted) setDetail(result)
      })
      .catch((e) => {
        if (!controller.signal.aborted) setError(message(e))
      })
    return () => controller.abort()
  }, [])
  if (error) return <Notice kind="error">{error}</Notice>
  if (!detail) return <p role="status">Checking the evidence…</p>
  const { image, fields, left, right } = detail
  const heads = detail.labels
  const photos = name.endsWith(".png")
  const versions = [left, right] as const
  const resize = image?.width && image.height ? image.width + " × " + image.height : undefined
  return (
    <section class="visual-view proof-compare" aria-label="File differences">
      <div class="row wrap spread visual-stats">
        <strong>
          {labels[file.status]} {resize && " · " + resize + " px"}
        </strong>
        {image?.changedPixels !== undefined && (
          <span>
            {image.changedPixels.toLocaleString("en-US")} pixels changed · threshold {image.threshold}
          </span>
        )}
      </div>
      {image?.notice && <Notice>{image.notice}</Notice>}
      {photos && (
        <>
          <div class="row wrap spread">
            {left && right && (
              <div class="segmented">
                {["Both", ...heads, ...(image?.mask ? ["Changes"] : [])].map((label) => (
                  <button
                    key={label}
                    aria-pressed={mode === label}
                    class={mode === label ? "selected" : ""}
                    onClick={() => setMode(label)}
                  >
                    {label}
                  </button>
                ))}
              </div>
            )}
            <button class="link" aria-pressed={zoom} onClick={() => setZoom(!zoom)}>
              <Icon name="expand" size={15} />
              {zoom ? "Fit to view" : "Full size"}
            </button>
          </div>
          <div
            class={"visual-scroll" + (zoom ? " original" : "") + (mode === "Both" ? " both" : "")}
            tabIndex={0}
            role="region"
            aria-label="Screenshot comparison"
            key={mode}
          >
            {versions.map((f, i) => {
              const overlay = mode === "Changes" && i === 1
              if (mode !== "Both" && mode !== heads[i] && !overlay) return null
              return (
                <figure key={i}>
                  <figcaption>
                    {heads[i]}
                    {overlay && " · Changed pixels in pink"}
                  </figcaption>
                  {f ? (
                    <div class="visual-image">
                      <img
                        src={url(id, check, f)}
                        alt={heads[i] + " · " + name}
                        class={overlay ? "muted-image" : ""}
                        onError={() => setError("A screenshot is missing or changed.")}
                      />
                      {overlay && (
                        <img
                          src={image?.mask}
                          alt="Changed pixels"
                          onError={() => setError("The changes could not be displayed.")}
                        />
                      )}
                    </div>
                  ) : (
                    <p>No matching screenshot</p>
                  )}
                </figure>
              )
            })}
          </div>
        </>
      )}
      {fields && (
        <>
          {fields.notice && <Notice>{fields.notice}</Notice>}
          {!!fields.rows.length && (
            <div class="proof-fields" role="region" tabIndex={0} aria-label="Changed JSON fields">
              <div class="pair-line">
                {heads.map((s) => (
                  <strong key={s}>{s}</strong>
                ))}
              </div>
              {fields.rows.map((row) => (
                <div class="pair-line" key={row.path}>
                  <b>{row.path || "Whole document"}</b>
                  {[row.left, row.right].map((value) => (
                    <code>{value ?? <i>Absent</i>}</code>
                  ))}
                </div>
              ))}
            </div>
          )}
          <p class="muted small">
            Parsed JSON preview. Long values are shortened. Open the originals for exact text and numbers.
          </p>
        </>
      )}
      <div class="pair-line pair-links">
        {versions.map((f, i) =>
          f ? (
            <a class="link" key={i} href={url(id, check, f)} download={name.split("/").at(-1)}>
              {heads[i]} <Icon size={14} name="export" />
              <small title={f.sha256}>{f.sha256.slice(0, 12)}</small>
            </a>
          ) : (
            <span key={i}>{heads[i]} · No file</span>
          ),
        )}
      </div>
    </section>
  )
}

export function CompareFiles({ work }: { work: Work }) {
  const [index, show] = useState<number>()
  const pairs = comparisons(work)
  if (!pairs.length) return null
  const changed = pairs.filter((p) => p.status === "changed").length
  const missing = pairs.filter((p) => !p.left || !p.right).length
  const current = index === undefined ? undefined : pairs[index]
  return (
    <div class="row wrap proof-compare-link">
      <button class="link" onClick={() => show(0)}>
        Compare evidence <Icon name="right" size={15} />
      </button>
      <span class="muted small">
        {changed} different · {pairs.length - changed - missing} identical
        {missing ? " · " + missing + " unpaired" : ""}
      </span>
      {index !== undefined && current && (
        <Modal title="Compare evidence" onClose={() => show(undefined)} wide>
          <div class="modal-body visual-modal">
            <div class="pair-picker">
              <button
                class="btn icon"
                disabled={!index}
                aria-label="Previous comparison"
                onClick={() => show(index - 1)}
              >
                <Icon name="back" />
              </button>
              <select
                aria-label="Check and file"
                value={index}
                onChange={(e) => show(Number(e.currentTarget.value))}
              >
                {pairs.map((p, i) => (
                  <option value={i} key={i}>
                    {i + 1} · {p.check} / {p.name} · {p.against} · {labels[p.status]}
                  </option>
                ))}
              </select>
              <button
                class="btn icon"
                disabled={index + 1 === pairs.length}
                aria-label="Next comparison"
                onClick={() => show(index + 1)}
              >
                <Icon name="arrow" />
              </button>
            </div>
            <div class="row wrap spread">
              <b>{current.name}</b>
              <span class="muted small" role="status">
                {current.check} · {index + 1} of {pairs.length}
              </span>
            </div>
            <Preview
              id={work.id}
              file={current}
              key={current.check + "/" + current.against + "/" + current.name}
            />
            <p class="muted small">
              Matched by check and full filename. A difference alone does not determine the verdict.
            </p>
          </div>
        </Modal>
      )}
    </div>
  )
}
