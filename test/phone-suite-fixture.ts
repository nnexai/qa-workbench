import { temp } from "./support.ts"
import { randomUUID } from "node:crypto"
import { mkdirSync, writeFileSync } from "node:fs"
import { dirname, join } from "node:path"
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

// Replace the supervisor in the isolated SDK path. The real namespace,
// event protocol, APK checks and evidence validation still run.
const phoneScript = (request: "GET /build" | "POST /reserve") => String.raw`
import base64, hashlib, json, os, socket, struct, sys, time, zlib
assert os.environ["QA_PHONE_NAMESPACE"] == "1"
assert sys.argv[1:5] == ["/bench/inspect/emulator.py", "x86_64", "/bench/inspect/AndroidManifest.xml", "/bench"]
plan = json.load(open("/bench/plan.json"))
apk = open("/bench/app.apk").read()
fresh = not os.path.exists("/tmp/home/used")
open("/tmp/home/used", "w").close()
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
        s.connect("/bench/stage/0")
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
export function simulatedPhone(request: "GET /build" | "POST /reserve" = "GET /build") {
  const sdk = join(temp, "sdk")
  const java = join(temp, "jdk")
  const tool = (path: string, body: string) => {
    mkdirSync(dirname(path), { recursive: true })
    writeFileSync(path, body, { mode: 0o755 })
  }
  const sh = (path: string, body: string) => tool(path, "#!/bin/sh\n" + body + "\n")
  // Readiness probes ask these three for features. Everything else fails.
  sh(join(sdk, "emulator/emulator"), String.raw`case "$*" in
-accel-check) printf 'accel:\n0\nKVM (version 12) is installed and usable.\naccel\n';;
-help-net-socket) echo '  <option> is one of fd=, listen=, or connect=.';;
*) exit 1;;
esac`)
  sh(join(sdk, "emulator/python3"), 'test "$2" = -c && exec /usr/bin/python3 "$@"\nshift; exec /usr/bin/python3 -ISB /android/emulator/phone.py "$@"')
  tool(join(sdk, "emulator/phone.py"), phoneScript(request))
  sh(join(sdk, "cmdline-tools/latest/bin/avdmanager"), "exit 1")
  sh(join(sdk, "platform-tools/adb"), 'test "$*" = help || exit 1\necho " --one-device SERIAL|USB"')
  sh(join(sdk, "build-tools/35.0.0/aapt2"), 'if test "$1" = dump; then cat /app.apk; else : > base.apk; fi')
  sh(join(sdk, "build-tools/35.0.0/d8"), ": > classes.dex")
  sh(join(sdk, "build-tools/35.0.0/apksigner"), 'test "$1" = verify || : > signed.apk')
  tool(join(sdk, "platforms/android-36/android.jar"), "jar")
  tool(join(sdk, "system-images/android-36.1/google_apis_playstore/x86_64/system.img"), "image")
  tool(join(java, "release"), 'JAVA_VERSION="21.0.1"\n')
  for (const name of ["java", "javac", "jar", "keytool"]) sh(join(java, "bin", name), ":")
  process.env.ANDROID_HOME = sdk
  process.env.JAVA_HOME = java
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
