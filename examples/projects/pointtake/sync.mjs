import assert from "node:assert/strict"
import { execFileSync, spawn } from "node:child_process"
import { once } from "node:events"
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import test from "node:test"
import { chromium } from "playwright-core"

const proof = (name) => join(process.env.QA_ARTIFACTS, name)
const run = (tool, args, input) => execFileSync(tool, args, { input, maxBuffer: 4_000_000, timeout: 30_000 })
const ffmpeg = (args, input) => run("ffmpeg", ["-nostdin", "-v", "error", ...args], input)
const pcm = ["-ac", "1", "-ar", "16000", "-f", "s16le"]
const cues = [
  [2050, "Blue button."],
  [28500, "Start here."],
  [30100, "Across to green."],
  [57500, "Green button."],
]
const marks = [
  { ms: 1950, x: 0.25, y: 0.6 },
  { ms: 14050, x: 0.5, y: 0.6 },
  {
    ms: 28550,
    x: 0.25,
    y: 0.6,
    strokes: [
      [
        [0.25, 0.6, 0],
        [0.5, 0.5, 1100],
        [0.75, 0.6, 2400],
      ],
    ],
  },
  { ms: 57550, x: 0.75, y: 0.6 },
]
const links = [[1], [3], [3], [4]]
const onset = (audio, from) => {
  for (let i = from * 32; i < audio.length; i += 2) if (Math.abs(audio.readInt16LE(i)) > 500) return i / 32
  assert.fail("Generated speech is missing")
}

function generate(folder) {
  const sound = Buffer.alloc(60 * 16_000 * 2)
  const segments = cues.map(([start_ms, text]) => {
    const voice = run("espeak-ng", ["--stdout", "-v", "en-us", "-s", "185", text])
    const raw = ffmpeg(["-i", "pipe:0", ...pcm, "-"], voice)
    const phrase = raw.subarray(onset(raw, 0) * 32)
    phrase.copy(sound, start_ms * 32)
    return { start_ms, end_ms: start_ms + Math.ceil(phrase.length / 32), text, marks: [] }
  })
  const video = join(folder, "take.webm")
  // Ten white squares encode the frame number, least significant bit first.
  const boxes = ["0x1772aa", "0x835077", "0x167450"].map(
    (c, i) => `drawbox=x=${100 + i * 160}:y=164:w=120:h=104:c=${c}:t=fill`,
  )
  for (let bit = 0; bit < 10; bit++)
    boxes.push(
      `drawbox=x=${32 + bit * 60}:y=24:w=36:h=32:c=white:t=fill:enable='mod(floor(n/${2 ** bit}),2)'`,
    )
  ffmpeg(
    [
      "-f",
      "lavfi",
      "-i",
      "color=c=0x172742:s=640x360:r=10:d=60",
      ...pcm,
      "-i",
      "pipe:0",
      "-vf",
      boxes.join(","),
      "-c:v",
      "libvpx",
      "-g",
      "20",
      "-deadline",
      "realtime",
      "-threads",
      "2",
      "-c:a",
      "libopus",
      video,
    ],
    sound,
  )
  writeFileSync(
    join(folder, "info.json"),
    JSON.stringify({ created: 1_700_000_000_000, surface: "window", marks }),
  )
  writeFileSync(
    join(folder, "transcript-1.json"),
    JSON.stringify({ engine: "fixture", requested_engine: "fixture", segments }),
  )
  return video
}

test("A synthetic minute keeps frame numbers, drawings, speech links and silence through replay and export", async (t) => {
  const root = mkdtempSync(join(tmpdir(), "pointtake-"))
  const folder = join(root, "1".repeat(32))
  mkdirSync(folder)
  let browser, app
  t.after(async () => {
    try {
      await browser?.close()
    } finally {
      app?.kill()
      rmSync(root, { force: true, recursive: true })
    }
  })
  const video = generate(folder)
  const audio = ffmpeg(["-i", video, "-vn", ...pcm, "-"])
  const onsets = cues.map(([at]) => onset(audio, at - 100))
  const frames = run("ffprobe", [
    "-v",
    "error",
    "-select_streams",
    "v:0",
    "-show_entries",
    "frame=best_effort_timestamp_time",
    "-of",
    "csv=p=0",
    video,
  ])
    .toString()
    .trim()
    .split("\n")
    .map((v) => Math.round(+v * 1000))
  assert.equal(frames.length, 600)
  assert.ok(Math.abs(audio.length / 32 - 60_000) < 30)
  assert.ok(
    onsets.every((ms, i) => Math.abs(ms - cues[i][0]) < 30),
    "the encoded speech moved",
  )

  app = spawn("python3", ["-B", "pointtake.py", "--no-browser"], {
    env: { ...process.env, POINTTAKE_HOME: root },
    stdio: ["ignore", "pipe", "ignore"],
  })
  const [line] = await once(app.stdout, "data", { signal: AbortSignal.timeout(10_000) })
  const url = line.toString().trim()
  assert.ok(url.startsWith("http://127.0.0.1:"), "Pointtake must stay on loopback")
  browser = await chromium.launch({ executablePath: process.env.CHROME, args: ["--mute-audio"] })
  const page = await browser.newPage({ viewport: { width: 1280, height: 900 } })
  page.setDefaultTimeout(10_000)
  await page.goto(url).catch(() => assert.fail("Cannot open the local library"))
  await page.locator("#library:enabled").selectOption({ index: 1 })
  await page.locator("#transcript").waitFor()
  const buttons = page.locator("#marks button")
  assert.equal(await buttons.count(), marks.length)
  const excerpts = await buttons.evaluateAll((rows) => rows.map((row) => row.title))
  assert.deepEqual(excerpts, [cues[0][1], "", cues[1][1] + " " + cues[2][1], cues[3][1]])
  const checks = []
  for (const [i, mark] of marks.entries()) {
    await buttons.nth(i).click()
    await page.locator(mark.strokes ? "#overlay .drawing" : "#overlay .pin").waitFor()
    const expected = Math.floor(mark.ms / 100)
    // Sample the visible image after a paused seek, including Pointtake's
    // still fallback. A correct player time alone cannot establish this.
    const replay = await page
      .waitForFunction(
        ({ ms, expected }) => {
          const video = document.querySelector("video"),
            still = document.querySelector("#still")
          if (video.seeking || video.readyState < 2 || Math.abs(video.currentTime * 1000 - ms) > 10) return
          const canvas = document.createElement("canvas")
          canvas.width = 640
          canvas.height = 360
          const ctx = canvas.getContext("2d")
          ctx.drawImage(still.hidden ? video : still, 0, 0, 640, 360)
          let n = 0
          for (let j = 0; j < 10; j++) if (ctx.getImageData(50 + j * 60, 40, 1, 1).data[0] > 127) n += 2 ** j
          if (n === expected) return { frame: n, seekMs: Math.round(video.currentTime * 1000) }
        },
        { ms: mark.ms, expected },
      )
      .then((h) => h.jsonValue())
    checks.push({ ms: mark.ms, expected, replay })
  }
  await page.screenshot({ path: proof("replay.png") })
  // Also watch the last mark arrive at normal speed. Use the actual audio
  // decoded from the WebM for the reference, not the player's list labels.
  await page.locator("#video").evaluate((v) => {
    v.currentTime -= 0.45
  })
  await page.waitForFunction(
    () => !document.querySelector("#video").seeking && !document.querySelector("#overlay .pin"),
  )
  await page.locator("#play").click()
  const pinMs = await page
    .waitForFunction(
      () => {
        if (!document.querySelector("#overlay .pin")) return
        const video = document.querySelector("#video")
        video.pause()
        return Math.round(video.currentTime * 1000)
      },
      null,
      { polling: "raf" },
    )
    .then((h) => h.jsonValue())
  const delayMs = pinMs - onsets.at(-1)
  assert.ok(delayMs >= 0 && delayMs <= 200, `Last pin appeared ${delayMs} ms after the generated word`)
  await page.locator("#export").click()
  await page.locator("#openExport").waitFor({ timeout: 60_000 })
  const dest = join(folder, "export")
  const timeline = JSON.parse(readFileSync(join(dest, "timeline.json")))
  const markdown = readFileSync(join(dest, "walkthrough.md"), "utf8")
  const exportBytes = readdirSync(dest).reduce((sum, f) => sum + statSync(join(dest, f)).size, 0)
  const mediaBytes = statSync(video).size
  // Keep the measurements up to the first failing assertion. A late
  // exported frame is exactly when its decoded number matters most.
  let complete = false
  t.after(() =>
    writeFileSync(
      proof("sync.json"),
      JSON.stringify(
        {
          transcript: "supplied",
          sample: "synthetic speech and 60 s of 640x360 VP8 at 10 fps",
          complete,
          mediaBytes,
          exportBytes,
          onsets,
          pinMs,
          delayMs,
          segments: timeline.segments,
          checks,
        },
        null,
        2,
      ) + "\n",
    ),
  )
  assert.deepEqual(
    timeline.segments.map((s) => [s.start_ms, s.text]),
    cues,
  )
  assert.deepEqual(
    timeline.segments.map((s) => s.marks),
    links,
  )
  assert.deepEqual(
    timeline.marks.map((m) => m.segments ?? (m.segment ? [m.segment] : [])),
    [[1], [], [2, 3], [4]],
  )
  for (const [i, mark] of timeline.marks.entries()) {
    assert.equal(mark.ms, marks[i].ms)
    const pts = frames[checks[i].expected]
    assert.equal(mark.frame_ms, pts, `Mark ${i + 1} needs frame ${pts} ms, exported ${mark.frame_ms} ms`)
    const rgb = ffmpeg([
      "-i",
      join(dest, mark.image),
      "-frames:v",
      "1",
      "-pix_fmt",
      "rgb24",
      "-f",
      "rawvideo",
      "-",
    ])
    let n = 0
    for (let j = 0; j < 10; j++) if (rgb[(40 * 640 + 50 + j * 60) * 3] > 127) n += 2 ** j
    checks[i].exported = { frame: n, ptsMs: mark.frame_ms }
    assert.equal(n, checks[i].expected, "exported frame " + (i + 1))
    // The test card has no yellow. Each exported image must have ink at
    // the requested location, including the end of the drawing.
    for (const [x, y] of marks[i].strokes?.[0] ?? [[marks[i].x, marks[i].y]]) {
      let ink = 0
      for (let dy = -22; dy <= 22; dy++)
        for (let dx = -22; dx <= 22; dx++) {
          const k = ((y * 360 + dy) * 640 + x * 640 + dx) * 3
          if (rgb[k] > 170 && rgb[k + 1] > 125 && rgb[k + 2] < 100) ink++
        }
      assert.ok(ink > 12, `Missing yellow annotation on mark ${i + 1} at ${x},${y}`)
    }
    const stamp = new Date(mark.ms).toISOString().slice(14, 23)
    assert.ok(markdown.includes(`[${stamp} · ${mark.strokes ? "Drawing" : "Mark"} ${i + 1}](${mark.image})`))
  }
  complete = true
})
