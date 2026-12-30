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

## Run the optional audio test

If you already have Pointtake’s Linux x86-64 Parakeet environment, pass the **venv root** to the built-in recipe. This supports the uv CPython 3.12 layout and NumPy 2.5.5 from Pointtake’s `setup-parakeet.sh`. Workbench never searches for a venv, downloads packages or loads a speech model.

From the workbench, in the same `QA_WORKBENCH_HOME` as above, inspect the new profile before replacing the registration. For a first registration omit `--replace`.

```sh
venv="$HOME/.local/opt/pointtake-parakeet/env"
node src/cli.ts project inspect ../pointtake --numpy "$venv"
node src/cli.ts project add ../pointtake --numpy "$venv" --replace
node src/cli.ts project doctor pointtake
node src/cli.ts work run pointtake --summary
```

Only `fast` gets the read-only Python interpreter, shared library, standard library and two package directories, `numpy` and `numpy.libs`. Both original site-packages directories stay hidden. The setup log records the versions used inside the sandbox. The receipt must show `fast/audio-chunks` passing, which covers timing and sample preservation for generated audio. A missing case, skipped test or failed import prevents a pass.

If the files change, rerun `project inspect` and `project add` with the same options after reviewing the environment. To return to the default Python, register again with `--replace` and omit `--numpy`.
