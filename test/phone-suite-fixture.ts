import { temp } from "./support.ts"
import { ChildProcess } from "node:child_process"
import { randomUUID } from "node:crypto"
import { mkdirSync, writeFileSync } from "node:fs"
import { dirname, join } from "node:path"
import { after, mock, type TestContext } from "node:test"
import { pathToFileURL } from "node:url"
import { macos } from "../src/android/emulator/macos.ts"
import { phoneDir, phoneResult } from "../src/android/evidence.ts"
import { androidList, registerAndroid, type AndroidPlan } from "../src/android/registry.ts"
import { finishRecord, startRecord } from "../src/verify/records.ts"
import { proofFolder, totals, type Target, type Verification } from "../src/verify/result.ts"
import type { Verified } from "../src/verify/run.ts"
import { hash } from "../src/work/projects.ts"
import { plan, screen, type Mark } from "./phone-diff-fixture.ts"
import { link } from "./suite-history-fixture.ts"

type Journey = { name: string; marks?: Mark[]; app?: Partial<AndroidPlan>; image?: (step: number) => Buffer }

// Several journeys with real receipts in one stored report. They share the app
// and every step title, so only their names and evidence tell them apart.
export function phonesRun(journeys: Journey[], previous?: Verification, others: Target[] = []): Verified {
  const id = randomUUID()
  const started = new Date().toISOString()
  const proofs: Verified["proofs"] = []
  const items = journeys.map(({ name, marks, app, image }, place): Target => {
    if (!marks) return { kind: "android", id: name, title: name, verdict: "inconclusive", rows: [], issues: ["Blocked."] }
    const folder = proofFolder(place)
    mkdirSync(phoneDir(id, folder), { recursive: true })
    const own = { ...plan, name, title: "Keep " + name, identity: hash(name), ...app }
    const observations = marks.map((status, index) => {
      const file = String(index + 1).padStart(2, "0") + ".png"
      const box: [number, number, number, number] = [40, 100 + place * 200, 300, 200 + place * 200]
      writeFileSync(join(phoneDir(id, folder), file), image?.(index) ?? screen(index, [box]))
      return { index, title: own.steps[index]!.title, status, image: file, reason: status === "pass" ? "Observed control." : "The control did not appear." }
    })
    const { target, proof } = phoneResult(id, own, { observations }, folder)
    proofs.push(proof)
    return target
  }).concat(others)
  const result: Verification = {
    format: "qa.verification/v1", id, started, title: "Release", stamp: hash(id), ended: new Date().toISOString(),
    previous: previous && link(previous), ...totals(items), items,
  }
  startRecord({ id, started, title: result.title, stamp: result.stamp,
    targets: items.map((t) => ({ kind: t.kind, id: t.id, title: t.title, phase: t.android ? "measured" : "blocked" })) })
  finishRecord(id, result)
  return { result, proofs }
}

// Replace only the supervisor. Keep both host adapters, the event protocol,
// APK checks, evidence validation and staging relay in the test.
const phoneScript = (request: "GET /build" | "POST /reserve") => String.raw`
import base64, hashlib, json, os, socket, struct, sys, time, zlib
_, script, abi, manifest, directory, stage = sys.argv
if abi == "x86_64":
    assert os.environ["QA_PHONE_NAMESPACE"] == "1"
    assert [script, manifest, directory] == ["/bench/inspect/emulator.py", "/bench/inspect/AndroidManifest.xml", "/bench"]
else:
    assert abi == "arm64-v8a" and "QA_PHONE_NAMESPACE" not in os.environ
    assert os.getcwd() == directory and os.environ["HOME"] == os.path.join(directory, "home")
    assert script.endswith("/device/emulator.py") and manifest.endswith("/android/AndroidManifest.xml")
plan = json.load(open(os.path.join(directory, "plan.json")))
apk = open(os.path.join(directory, "app.apk")).read()
used = os.path.join(os.environ["HOME"], "used")
fresh = not os.path.exists(used)
open(used, "w").close()
def out(**event): print(json.dumps(event), flush=True)
def png(name):
    color = hashlib.sha256(name.encode()).digest()[:3]
    chunk = lambda kind, data: struct.pack(">I", len(data)) + kind + data + struct.pack(">I", zlib.crc32(kind + data))
    rows = (b"\0" + color * 540) * 1140
    return base64.b64encode(b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", struct.pack(">IIBBBBB", 540, 1140, 8, 2, 0, 0, 0))
        + chunk(b"IDAT", zlib.compress(rows)) + chunk(b"IEND", b"")).decode()
# The app reads its site once, in its first step.
def read():
    if plan.get("guest"):
        out(guest="get")
        json.loads(base64.b64decode(sys.stdin.readline()))
        out(guest="sent")
    elif plan.get("staging"):
        s = socket.socket(socket.AF_UNIX)
        s.connect(os.path.join(stage, "0"))
        s.sendall(b"${request} HTTP/1.1\r\nHost: 127.0.0.1:%d\r\nContent-Length: 0\r\nConnection: close\r\n\r\n" % plan["staging"]["first"])
        while s.recv(65536): pass
shown = not plan.get("staging") or plan["staging"]["screenshots"]
for index, step in enumerate(plan["steps"]):
    out(index=index, started=True)
    if not index: read()
    if step["label"] == "Hold": time.sleep(90)
    status = "fail" if "breaks " + step["label"] in apk else "pass"
    out(index=index, status=status, reason=("Fresh" if fresh else "Reused") + " phone.", **({"png": png(plan["title"] + str(index))} if shown else {}))
    if status != "pass": break
out(done=True)
`
// The web app checks host readiness before showing its controls. Give each
// suite its own SDK, even when the real machine has none or is opted out.
export function simulatedPhoneSuite() {
  const preload = simulatedPhone(undefined, { after, mock })
  if (!preload.length) return preload
  // Detached verification workers deliberately start without Node flags.
  // Give just that process the same test Python as its parent.
  const worker = join(import.meta.dirname, "../src/verify/worker.ts")
  type Launch = { args: string[] }
  const child = ChildProcess.prototype as unknown as { spawn(options: Launch): unknown }
  const { spawn } = child
  const stub = mock.method(child, "spawn", function (this: typeof child, options: Launch) {
    if (options.args[1] === worker) options.args.splice(1, 0, ...preload)
    return spawn.call(this, options)
  })
  after(() => stub.mock.restore())
  return preload
}

type Scope = { mock: TestContext["mock"]; after(cleanup: () => void): void }
export function simulatedPhone(request: "GET /build" | "POST /reserve" = "GET /build", t?: Scope) {
  const sdk = join(temp, "sdk")
  const java = join(temp, "jdk")
  const tool = (path: string, body: string) => {
    mkdirSync(dirname(path), { recursive: true })
    writeFileSync(path, body, { mode: 0o755 })
  }
  const sh = (path: string, body: string) => tool(path, "#!/bin/sh\n" + body + "\n")
  const native = t && process.platform === "darwin"
  const accelerator = native ? "Hypervisor.Framework OS X Version 15" : "KVM (version 12)"
  const python = native ? macos.pythons()[0]! : "/usr/bin/python3"
  const wrapper = join(sdk, "emulator/python3")
  // Readiness probes ask these three for features. Everything else fails.
  sh(join(sdk, "emulator/emulator"), String.raw`case "$*" in
-accel-check) printf 'accel:\n0\n${accelerator} is installed and usable.\naccel\n';;
-help-net-socket) echo '  <option> is one of fd=, listen=, or connect=.';;
*) exit 1;;
esac`)
  sh(wrapper, `test "$2" = -c && exec "${python}" "$@"\nshift; exec "${python}" -ISB "$ANDROID_HOME/emulator/phone.py" "$@"`)
  tool(join(sdk, "emulator/phone.py"), phoneScript(request))
  sh(join(sdk, "cmdline-tools/latest/bin/avdmanager"), "exit 1")
  sh(join(sdk, "platform-tools/adb"), 'test "$*" = help || exit 1\necho " --one-device SERIAL|USB"')
  sh(join(sdk, "build-tools/35.0.0/aapt2"), 'if test "$1" = dump; then cat "$3"; else : > base.apk; fi')
  sh(join(sdk, "build-tools/35.0.0/d8"), ": > classes.dex")
  sh(join(sdk, "build-tools/35.0.0/apksigner"), 'test "$1" = verify || : > signed.apk')
  tool(join(sdk, "platforms/android-36/android.jar"), "jar")
  tool(join(sdk, "system-images/android-36.1/google_apis_playstore", native ? "arm64-v8a" : "x86_64", "system.img"), "image")
  tool(join(java, "release"), 'JAVA_VERSION="21.0.1"\n')
  for (const name of ["java", "javac", "jar", "keytool"]) sh(join(java, "bin", name), ":")
  process.env.ANDROID_HOME = sdk
  process.env.JAVA_HOME = java
  if (!t) return []
  const before = process.env.QA_ANDROID_BACKEND
  process.env.QA_ANDROID_BACKEND = native ? "macos-hvf" : "linux-kvm"
  t.after(() => {
    if (before === undefined) delete process.env.QA_ANDROID_BACKEND
    else process.env.QA_ANDROID_BACKEND = before
  })
  if (!native) return []

  // Python on macOS is outside the SDK. Point just this test and any CLI
  // child at our stand-in. The real launcher accepts no Python override.
  const stub = t.mock.method(macos, "pythons", () => [wrapper])
  t.after(() => stub.mock.restore())
  tool(join(sdk, "cmdline-tools/latest/lib/avdmanager-classpath.jar"), "jar")
  const adapter = import.meta.resolve("../src/android/emulator/macos.ts")
  const preload = join(temp, "phone-standin.mjs")
  writeFileSync(preload, `import { macos } from ${JSON.stringify(adapter)}; macos.pythons = () => [${JSON.stringify(wrapper)}]`)
  return ["--import", pathToFileURL(preload).href]
}

// "breaks" names a label that this build no longer shows.
export function apk(version: string, breaks = "", name = "org.qa.notes") {
  const file = join(temp, name + "-" + version + ".apk")
  writeFileSync(file, `package: name='${name}' versionCode='1' versionName='${version}'\nlaunchable-activity: name='${name}.Main'\nbreaks ${breaks}\n`)
  return file
}
export const addJourney = (name: string, file: string, labels = ["Open", "Saved"], connect?: Parameters<typeof registerAndroid>[4]) =>
  registerAndroid(name, file, {
    title: "Check " + name, package: file.split("/").at(-1)!.replace(/-[^-]+\.apk$/, ""),
    steps: labels.map((label) => ({ action: "visible", label })),
  }, androidList().journeys.some((j) => j.name === name), connect)
