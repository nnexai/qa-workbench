import { useEffect, useLayoutEffect, useRef, useState } from "preact/hooks"
import { regionStyle } from "../src/regions.ts"
import type { Row } from "../src/model.ts"
import type { Screen } from "../src/results.ts"
import { Icon, Modal, statuses } from "./ui.tsx"

export function Screenshot({
  runId,
  row,
  alt,
  show = true,
  thumbnail = false,
  onLoad,
}: {
  runId: string
  row: Row
  alt: string
  show?: boolean
  thumbnail?: boolean
  onLoad?: () => void
}) {
  return (
    <span class={`bitmap ${row.status}`}>
      <img
        loading={thumbnail ? "lazy" : undefined}
        onLoad={onLoad}
        alt={alt}
        src={`/api/runs/${runId}/${row.evidence}`}
      />
      {show &&
        row.regions?.map((box, i) => (
          <i key={i} aria-hidden="true" class="region" style={regionStyle(box)} />
        ))}
    </span>
  )
}

type Gallery = {
  runId: string
  screens: Screen[]
  openImage: (row: Row) => void
}

export function Storyboard({
  runId,
  screens,
  widths,
  width,
  selectWidth,
  openImage,
}: Gallery & { widths: number[]; width: number; selectWidth: (width: number) => void }) {
  const strip = useRef<HTMLOListElement>(null)
  const [edges, setEdges] = useState({ before: false, after: false })
  useEffect(() => {
    const el = strip.current!
    const update = () => {
      const before = el.scrollLeft > 1
      const after = el.scrollLeft + el.clientWidth < el.scrollWidth - 1
      setEdges((old) => (before === old.before && after === old.after ? old : { before, after }))
    }
    const size = new ResizeObserver(update)
    size.observe(el)
    el.addEventListener("scroll", update, { passive: true })
    update()
    return () => {
      size.disconnect()
      el.removeEventListener("scroll", update)
    }
  }, [width, screens.length])
  const scroll = (direction: number) => {
    const el = strip.current!
    el.scrollBy({ left: direction * Math.max(130, el.clientWidth - 140) })
  }
  return (
    <section class="story" aria-label="Screenshot storyboard">
      <div class="row wrap story-header">
        <h3>Screenshots</h3>
        <span class="minor">
          {screens.length} {screens.length === 1 ? "screen" : "screens"}
        </span>
        <div class="grow" />
        {widths.length > 1 ? (
          <select
            aria-label="Screenshot width"
            value={width}
            onChange={(e) => selectWidth(Number(e.currentTarget.value))}
          >
            {widths.map((w) => (
              <option key={w} value={w}>
                {w} px
              </option>
            ))}
          </select>
        ) : (
          <span class="minor">{width} px</span>
        )}
        {(edges.before || edges.after) && (
          <div class="row story-buttons">
            <button
              class="icon"
              aria-label="Scroll to earlier screenshots"
              disabled={!edges.before}
              onClick={() => scroll(-1)}
            >
              <Icon name="back" size={16} />
            </button>
            <button
              class="icon"
              aria-label="Scroll to later screenshots"
              disabled={!edges.after}
              onClick={() => scroll(1)}
            >
              <Icon name="arrow" size={16} />
            </button>
          </div>
        )}
      </div>
      {screens.length === 0 && <p class="minor">No screenshots at this width.</p>}
      <ol key={width} ref={strip} class="filmstrip">
        {screens.map(({ rows, primary }, index) => {
          const label = rows.map((r) => statuses[r.status] + " · " + r.title).join("\n")
          return (
            <li key={rows[0]!.evidence}>
              <button class="frame" onClick={() => openImage(primary)} aria-haspopup="dialog" title={label}>
                <span class="sr-only">Open screen </span>
                <span class="still">
                  <Screenshot runId={runId} row={primary} alt="" thumbnail />
                  <span class="step-index">{index + 1}</span>
                  <span class="sr-only">
                    {" "}
                    of {screens.length}. {statuses[primary.status]}.{" "}
                  </span>
                </span>
                <span class="frame-caption">
                  <span class={`dot ${primary.status}`} />
                  <span class="frame-name">{primary.title}</span>
                  {rows.length > 1 && <span class="frame-count">+{rows.length - 1}</span>}
                </span>
              </button>
            </li>
          )
        })}
      </ol>
    </section>
  )
}

export function Viewer({
  runId,
  screens,
  image,
  openImage,
  close,
  jump,
}: Gallery & {
  image: Row
  close: () => void
  jump: (row: Row) => void
}) {
  const index = screens.findIndex((s) =>
    s.rows.some((row) => row.check === image.check && row.id === image.id),
  )
  const screen = screens[index]
  const [zoom, setZoom] = useState(false)
  const [show, setShow] = useState(true)
  const scroller = useRef<HTMLDivElement>(null)
  const links = useRef<HTMLDivElement>(null)
  const center = () => {
    const box = scroller.current
    const target = box?.querySelector(".region")
    if (!box || !zoom || !target) return
    const parent = box.getBoundingClientRect()
    const area = target.getBoundingClientRect()
    box.scrollBy(
      area.left + area.width / 2 - parent.left - box.clientWidth / 2,
      area.top + area.height / 2 - parent.top - box.clientHeight / 2,
    )
  }
  useLayoutEffect(center, [zoom, image, show])
  useEffect(() => {
    const list = links.current
    const selected = list?.querySelector(".current")
    if (!list || !selected) return
    const reveal = () => {
      const row = selected.getBoundingClientRect()
      const bounds = list.getBoundingClientRect()
      if (row.top < bounds.top || row.bottom > bounds.bottom)
        list.scrollTop += row.top - bounds.top - (bounds.height - row.height) / 2
    }
    const observer = new ResizeObserver(reveal)
    observer.observe(list)
    reveal()
    return () => observer.disconnect()
  }, [image, index])
  const multiple = (screen?.rows.filter((row) => row.regions?.length).length ?? 0) > 1
  const shift = (by: number) => {
    const next = screens[index + by]
    if (next) {
      setZoom(false)
      openImage(next.primary)
    }
  }
  useLayoutEffect(() => {
    const nav = (e: KeyboardEvent) => {
      if (e.altKey || e.ctrlKey || e.metaKey || (e.key !== "ArrowLeft" && e.key !== "ArrowRight")) return
      e.preventDefault()
      shift(e.key === "ArrowRight" ? 1 : -1)
    }
    document.addEventListener("keydown", nav)
    return () => document.removeEventListener("keydown", nav)
  }, [index, screens])
  if (!screen || image.width === undefined) return null
  return (
    <Modal wide title={`Screen ${index + 1} of ${screens.length} · ${image.width} px`} onClose={close}>
      <div class={"viewer" + (image.width < 600 ? " portrait" : "")}>
        <div class="viewer-stage">
          {screens.length > 1 && (
            <button
              class="icon"
              aria-label="Previous screenshot"
              aria-keyshortcuts="ArrowLeft"
              disabled={index === 0}
              onClick={() => shift(-1)}
            >
              <Icon name="back" />
            </button>
          )}
          <div ref={scroller} class={"lightbox" + (zoom ? " zoomed" : "")} key={image.evidence}>
            <button
              aria-pressed={zoom}
              aria-label={zoom ? "Fit screenshot" : "Show original size"}
              onClick={() => setZoom(!zoom)}
            >
              <Screenshot runId={runId} row={image} alt={image.title} show={show} onLoad={center} />
            </button>
          </div>
          {screens.length > 1 && (
            <button
              class="icon"
              aria-label="Next screenshot"
              aria-keyshortcuts="ArrowRight"
              disabled={index === screens.length - 1}
              onClick={() => shift(1)}
            >
              <Icon name="arrow" />
            </button>
          )}
        </div>
        {!!image.regions?.length && (
          <label class="show-regions">
            <input type="checkbox" checked={show} onChange={(e) => setShow(e.currentTarget.checked)} />
            {image.regions.length === 1 ? "Highlight element" : `Highlight ${image.regions.length} elements`}
          </label>
        )}
        <div class="viewer-links" ref={links} key={index} aria-live="polite">
          {screen.rows.map((row, i) => {
            const selected = row.check === image.check && row.id === image.id
            return (
              <div key={row.check + "/" + row.id} class={`viewer-row${selected ? " current" : ""}`}>
                {!!row.regions?.length && (multiple || !image.regions?.length) && (
                  <button
                    class="icon mark-target"
                    aria-label={`Highlight target ${i + 1}`}
                    aria-describedby={`target-${i}`}
                    title={"Highlight " + row.title}
                    aria-pressed={selected && show}
                    onClick={() => {
                      openImage(row)
                      setShow(true)
                    }}
                  >
                    <Icon name="target" size={16} />
                  </button>
                )}
                <button class="jump-check" onClick={() => jump(row)}>
                  <span class={`dot ${row.status}`} />
                  <span class={`ink ${row.status}`}>{statuses[row.status]}</span>
                  <span id={`target-${i}`}>{row.title}</span>
                  <span class="row to-check">
                    <span>View check</span>
                    <Icon name="right" size={14} />
                  </span>
                </button>
              </div>
            )
          })}
        </div>
      </div>
    </Modal>
  )
}
