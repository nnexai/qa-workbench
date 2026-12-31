import { temp } from "./support.ts"
import { simulatedPhoneSuite } from "./phone-suite-fixture.ts"
import fs, { existsSync, writeFileSync } from "node:fs"
import { syncBuiltinESMExports } from "node:module"
import { basename, join } from "node:path"
import { mock } from "node:test"
import { doctor } from "../src/android/driver.ts"
import { emulatorId } from "../src/android/emulator/profile.ts"

// Scripts stand in for the SDK. The host adapter that starts them is real and
// no phone starts. An APK that says so is unsigned or slow to read.
simulatedPhoneSuite()
export const shared = process.env.TMPDIR
process.env.TMPDIR = temp
const mac = emulatorId() === "macos-hvf"

// Linux shows the tools one fixed path in a sandbox. A Mac runs them beside the
// private copy, with a home of its own. Neither may pass on our environment.
const [apk, home] = mac ? ['"$(pwd -P)/app.apk"', '"$(pwd -P)/home"'] : ["/app.apk", "/tmp/home"]
const tool = (name: string, body: string) =>
  writeFileSync(join(process.env.ANDROID_HOME!, "build-tools/35.0.0", name),
    `#!/bin/sh\ntest "$HOME" = ${home} && test -z "$QA_WORKBENCH_HOME" || exit 1\n${body}\n`, { mode: 0o755 })
tool("apksigner", `test "$2" = ${apk} || exit 1\n! head -c 4000 "$2" | grep -q unsigned`)
// A Mac has no sandbox to stop a child of this script, so the long wait replaces it.
tool("aapt2", `test "$3" = ${apk} || exit 1
case $(head -c 4000 "$3") in *slowly*) exec sleep 14;; *briefly*) sleep 1;; esac
head -c 4000 "$3"`)

// A Mac keeps the inspected copies in /private/tmp, whatever TMPDIR says. Follow
// the folders made by this process, apart from any other run on this machine.
const made = mock.method(fs, "mkdtempSync").mock
syncBuiltinESMExports()
export const scratch = () => made.calls.map((call) => String(call.result))
  .filter((dir) => basename(dir).startsWith("qa-apk-") && existsSync(dir))
/** Matches host paths that no answer may contain, including those outside temp. */
export const privatePaths = temp + "|qa-apk-"

// Linux can lack KVM or namespaces. The stand-ins need neither on a Mac, so a
// problem there must fail these tests instead of skipping them.
const { ok, issues } = await doctor()
export const ready = { timeout: 60_000, skip: !ok && !mac && issues.join(" ") }
