import "./support.ts"
import assert from "node:assert/strict"
import { randomUUID } from "node:crypto"
import { mkdirSync, readFileSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { test } from "node:test"
import { setTimeout as sleep } from "node:timers/promises"
import { deviceName, deviceNames, emulatorOf, readDevice, type DeviceName, type PhoneNetwork } from "../src/android/emulator/device.ts"
import type { EmulatorId } from "../src/android/emulator/profile.ts"
import { phoneDir, phoneResult } from "../src/android/evidence.ts"
import type { AndroidPlan } from "../src/android/registry.ts"
import type { StageProof } from "../src/android/staging-spec.ts"
import { pack, unpack } from "../src/proof-zip.ts"
import { makeBundle, verifyPackage } from "../src/verify/bundle.ts"
import { comparePhones } from "../src/verify/phone-diff.ts"
import { record } from "../src/verify/records.ts"
import { releaseHistory } from "../src/verify/release-history.ts"
import { reopen } from "../src/verify/reopen.ts"
import { checkedResult, totals, type Target } from "../src/verify/result.ts"
import { activity } from "../src/work/activity.ts"
import { hash } from "../src/work/projects.ts"
import { next, phoneRun, plan, screen, type Mark } from "./phone-diff-fixture.ts"

const linux = "Android 36.1 · x86_64"
const mac = "Android 36.1 · arm64-v8a · macOS Hypervisor.framework"
const networks: PhoneNetwork[] = ["offline", "guest JSON", "staging"]
const guest = { environment: "team", source: "news", host: "stage.example.org", binding: hash("guest") }
const staging: NonNullable<AndroidPlan["staging"]> = {
  environment: "team", origins: ["https://stage.example.org"], requiresCommit: false, binding: hash("staging"),
  policy: {
    format: "qa.android.staging/v1", screenshots: true,
    routes: [{ method: "GET", path: "/catalog", query: [], body: "none", fields: [], bearer: false, required: true, limit: 1 }],
  },
}
const all: Mark[] = ["pass", "pass", "pass", "pass"]

// A complete report through the real receipt and screenshots. No phone runs.
function report(network: PhoneNetwork, emulator?: EmulatorId) {
  const id = randomUUID()
  const app: AndroidPlan = {
    ...plan, ...(emulator && { emulator }), ...(network === "guest JSON" && { guest }), ...(network === "staging" && { staging }),
  }
  mkdirSync(phoneDir(id), { recursive: true })
  const observations = app.steps.map(({ title }, index) => {
    const image = "0" + (index + 1) + ".png"
    writeFileSync(join(phoneDir(id), image), screen(index))
    return { index, title, status: "pass" as const, reason: "Observed control.", image }
  })
  const proof: StageProof = {
    ...staging, run: randomUUID(), traffic: [{ received: 1, delivered: 1 }], blocked: 0, errors: 0,
    verification: "not requested", cleanup: "not requested",
  }
  const { target, proof: files } = phoneResult(id, app, {
    observations,
    ...(network === "guest JSON" && { guest: { requests: 1, delivered: 1, bytes: 42 } }),
    ...(network === "staging" && { staging: proof }),
  }, "proof/01/")
  return { result: checkedResult(envelope(id, [target])), proofs: [files] }
}
const envelope = (id: string, items: Target[]) => ({
  format: "qa.verification/v1", id, title: "Release", stamp: hash(id),
  started: "2026-03-16T12:34:56.000Z", ended: "2026-03-16T12:35:58.500Z", ...totals(items),
  items: JSON.parse(JSON.stringify(items)) as Target[],
})
const relabel = (value: { android?: object }, device: string) => Object.assign(value.android!, { device })

test("device names are exact, keep the recorded Linux text and default older plans to Linux", () => {
  assert.deepEqual(deviceNames, [linux, mac].flatMap((platform) => networks.map((network) => platform + " · " + network)))
  assert.equal(emulatorOf({}), "linux-kvm")
  for (const [emulator, platform] of [["linux-kvm", linux], ["macos-hvf", mac]] as const)
    for (const network of networks) assert.deepEqual(readDevice(deviceName(emulator, network)), { emulator, network, platform })
  assert.throws(() => readDevice("constructor" as DeviceName), /Unknown Android device/)
})

test("receipts, results and both ZIPs name the emulator and network that ran", () => {
  for (const [emulator, platform] of [[undefined, linux], ["linux-kvm", linux], ["macos-hvf", mac]] as const)
    for (const network of networks) {
      const made = report(network, emulator)
      const device = platform + " · " + network
      assert.equal(made.result.verdict, "pass")
      assert.equal(made.result.items[0]!.android!.device, device)
      assert.equal(JSON.parse(readFileSync(join(phoneDir(made.result.id), "receipt.json"), "utf8")).android.device, device)
      for (const mode of ["summary", "evidence"] as const) {
        const audit = verifyPackage(makeBundle(made, mode))
        assert.deepEqual([audit.intact, audit.verdict, audit.reasons], [true, "pass", []])
      }
    }
})

test("a result rejects every device that does not match its network, and any near miss", () => {
  for (const emulator of ["linux-kvm", "macos-hvf"] as const)
    for (const network of networks) {
      const { result } = report(network, emulator)
      const right = deviceName(emulator, network)
      for (const other of networks.filter((n) => n !== network)) {
        const wrong = structuredClone(result)
        relabel(wrong.items[0]!, deviceName(emulator, other))
        assert.throws(() => checkedResult(wrong), /does not match its rows/)
      }
      for (const bogus of [
        "", right + " ", " " + right, right + " · offline", right.toLowerCase(), right.replace("36.1", "36"),
        "Android 36.1 · arm64-v8a · " + network, linux + " · macOS Hypervisor.framework · " + network,
        mac.replace("arm64-v8a", "x86_64") + " · " + network, linux, mac, "Android 36.1 · arm64-v8a · KVM · " + network,
      ]) {
        const wrong = structuredClone(result)
        relabel(wrong.items[0]!, bogus)
        assert.throws(() => checkedResult(wrong), bogus)
      }
    }
})

test("a relabeled receipt or ZIP is refused even with a rebuilt manifest", () => {
  // Rewrites documents and their listed digests, as a careful forger would.
  function forge(zip: Buffer, device: string, documents: string[]) {
    const { files } = unpack(zip, () => true)
    const read = (name: string) => JSON.parse(Buffer.from(files[name]!).toString())
    for (const name of documents) {
      const doc = read(name)
      relabel(name === "verification.json" ? doc.items[0] : doc, device)
      files[name] = Buffer.from(JSON.stringify(doc))
    }
    const manifest = read("manifest.json")
    for (const f of manifest.files) Object.assign(f, { size: files[f.path]!.length, sha256: hash(Buffer.from(files[f.path]!)) })
    files["manifest.json"] = Buffer.from(JSON.stringify(manifest))
    return verifyPackage(pack(files))
  }
  const receipt = "proof/01/receipt.json"
  for (const [emulator, other] of [["linux-kvm", "macos-hvf"], ["macos-hvf", "linux-kvm"]] as const)
    for (const network of networks) {
      const made = report(network, emulator)
      const zip = makeBundle(made, "evidence")
      const right = deviceName(emulator, network)
      const wrong = deviceName(emulator, network === "offline" ? "staging" : "offline")
      assert.equal(forge(zip, right, ["verification.json", receipt]).intact, true)
      assert.equal(forge(zip, deviceName(other, network), [receipt]).intact, false)
      assert.equal(forge(zip, deviceName(other, network), ["verification.json"]).intact, false)
      assert.equal(forge(zip, wrong, ["verification.json", receipt]).intact, false)
      assert.equal(forge(zip, right + " beta", ["verification.json", receipt]).intact, false)

      // The local receipt has to name the same emulator as the ledger.
      assert.equal(reopen(made.result).result.verdict, "pass")
      const file = join(phoneDir(made.result.id), "receipt.json")
      const local = JSON.parse(readFileSync(file, "utf8"))
      relabel(local, deviceName(other, network))
      writeFileSync(file, JSON.stringify(local))
      const { result } = reopen(made.result)
      assert.deepEqual([result.verdict, result.items[0]!.proof], ["inconclusive", undefined])
    }
})

test("one report cannot combine journeys from two kinds of emulator", () => {
  const pair = (second: DeviceName) => {
    const [first] = report("offline", "macos-hvf").result.items
    const other = structuredClone(first!)
    Object.assign(other, { id: "other", proof: { ...other.proof, folder: "proof/02/" } })
    relabel(other, second)
    return checkedResult(envelope(randomUUID(), [first!, other]))
  }
  assert.equal(pair(deviceName("macos-hvf", "offline")).verdict, "pass")
  assert.throws(() => pair(deviceName("linux-kvm", "offline")), /does not match its rows/)
})

test("a repeat on another emulator is not compared, in either direction", () => {
  for (const [from, to] of [[undefined, "macos-hvf"], ["macos-hvf", undefined]] as const) {
    const first = phoneRun({ marks: all, app: { emulator: from } })
    const moved = phoneRun({ marks: ["pass", "fail"], app: { emulator: to }, previous: first })
    const { diff, images } = comparePhones(moved.id)
    assert(diff.state === "unavailable")
    assert.match(diff.reason, /different emulators/)
    assert(diff.reason.includes((from ? mac : linux) + " before and " + (to ? mac : linux) + " now"))
    assert.equal(images, undefined)
    assert.equal(diff.previous?.available, true)
  }
  const first = phoneRun({ marks: all, app: { emulator: "macos-hvf" } })
  const same = comparePhones(phoneRun({ marks: ["pass", "fail"], app: { ...next, emulator: "macos-hvf" }, previous: first }).id).diff
  assert(same.state === "compared")
  assert.equal(same.steps[1]!.movement, "regressed")
  // Naming Linux is the same as an older plan without an emulator.
  const old = phoneRun({ marks: all })
  assert.equal(comparePhones(phoneRun({ marks: all, app: { emulator: "linux-kvm" }, previous: old }).id).diff.state, "compared")
})

test("history never uses x86 as a baseline for ARM or calls the same APK unreliable across them", () => {
  const app = { name: "history" }
  const arm = { ...app, emulator: "macos-hvf" as const }
  const read = () => releaseHistory({ kind: "android", id: "history" })
  const states = () => read().tests.map((t) => [t.id, t.state])
  phoneRun({ marks: all, app })
  phoneRun({ marks: ["fail"], app: arm })
  let h = read()
  assert.equal(h.tests.find((t) => t.id === "step-01")!.state, "unmatched")
  assert.deepEqual([h.reports[0]!.regressed, h.reports[0]!.compared, h.reports[0]!.platform], [[], 0, true])
  assert.equal(h.reports[0]!.changed.length, plan.steps.length)
  assert.deepEqual([h.reports[0]!.build?.same, h.reports[1]!.platform], [true, undefined])

  // Each side still finds its own earlier result past the other one.
  phoneRun({ marks: ["fail"], app: { ...app, ...next } })
  assert.deepEqual(states()[0], ["step-01", "regressed"])
  phoneRun({ marks: all, app: { ...arm, ...next } })
  h = read()
  assert.equal(h.tests.find((t) => t.id === "step-01")!.state, "recovered")
  assert.equal(h.answer, "clear")
})

test("a pass on ARM does not settle an x86 failure in Results", async () => {
  const app = { name: "settled" }
  const failed = phoneRun({ marks: ["fail"], app })
  await sleep(5)
  phoneRun({ marks: all, app: { ...app, emulator: "macos-hvf" } })
  const entry = () => activity().find((r) => r.id === failed.id)!
  assert.deepEqual([entry().attention, entry().newer], [true, undefined])
  await sleep(5)
  const passed = phoneRun({ marks: all, app })
  assert.deepEqual([entry().attention, entry().newer?.id], [false, passed.id])
  assert.equal(record(failed.id).result!.items[0]!.android!.device, linux + " · offline")
})
