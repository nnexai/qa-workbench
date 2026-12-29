# Pointtake

Run from the workbench on Linux with Python 3, Node 22.18+, Chrome, FFmpeg with VP8 and Opus, ffprobe and eSpeak NG. The runner uses a disposable checkout, library and browser profile. No display, microphone, capture permission, installed Pointtake instance or personal library is needed.

```sh
export QA_WORKBENCH_HOME="$(mktemp -d)"
node src/cli.ts project add ../pointtake
node src/cli.ts work run pointtake --summary
```

- **fast** runs the project's `check.sh` and counts its verbose Python tests. On Linux this also checks Python, JavaScript and shell syntax. Without NumPy, one optional Parakeet test skips and workbench reports `review`.
- **sync** uses headless Chrome to replay and export a generated minute of 640×360 WebM at 10 fps. White squares encode a frame number. The check reads those pixels in the paused player and four exported JPEGs, looks for the exported ink, and checks Markdown timestamps and links in both directions. It covers a mark just before speech, a silent mark, a drawing across two phrases and a late mark. On the final cue it observes the pin during normal playback within 200 ms of the decoded audio onset.
- **footage** runs the project's `tests/footage.py` on synthetic footage. It checks crops, missed changes, pointers, drawings and clip timing. This is a separate command result with no inferred test count.

Use `--checks sync` for the short journey. `replay.png` shows the player. `sync.json` records frames, timing, phrase links and byte counts. The fixture supplies marks and transcript timings alongside synthetic speech. It does not measure live capture, speech recognition, real desktop storage rates or macOS behavior.

On `b2a3139` this low-motion sample occupied 264,491 bytes and its export 179,171 bytes. A disposable patch moving every exported frame 100 ms ahead failed twice on the first mark. The unmodified reference passed.
