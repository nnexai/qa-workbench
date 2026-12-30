import { release, sites, suite } from "./suite-fixture.ts"
import { temp } from "./support.ts"
import { update } from "./verify-fixture.ts"
import { addJourney, apk, phonesRun, simulatedPhone } from "./phone-suite-fixture.ts"
import { next, screen } from "./phone-diff-fixture.ts"
import assert from "node:assert/strict"
import { execFile } from "node:child_process"
import { randomBytes } from "node:crypto"
import { cpSync, existsSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { beforeEach, test } from "node:test"
import { unzipSync } from "fflate"
import { PNG } from "pngjs"
import { doctor } from "../src/android/driver.ts"
import { phoneDir } from "../src/android/evidence.ts"
import { root } from "../src/local.ts"
import { brief } from "../src/verify/brief.ts"
import { makeBundle, verifyPackage } from "../src/verify/bundle.ts"
import { execute, open, prepareJob } from "../src/verify/jobs.ts"
import { junit } from "../src/verify/junit.ts"
import { comparePhones } from "../src/verify/phone-diff.ts"
import { phoneMask, phonePixels } from "../src/verify/phone-pixels.ts"
import { previewGaps, previewVerification, verificationSchema } from "../src/verify/plan.ts"
import { forget, latestRecords } from "../src/verify/records.ts"
import { historySubjects, releaseHistory } from "../src/verify/release-history.ts"
import { windowNotes, windowPlanNotes } from "../src/verify/release-window-notes.ts"
import { planWindow } from "../src/verify/release-window.ts"
import { reopen } from "../src/verify/reopen.ts"
import { checkedResult, totals, type Verification } from "../src/verify/result.ts"
import { verify } from "../src/verify/run.ts"

simulatedPhone()
const simulated = { skip: !doctor().ok && "No private namespace or KVM device on this machine." }
const all = ["pass", "pass", "pass", "pass"] as const
const pass = [...all]
const by = (v: Verification, id: string) => v.items.find((t) => t.id === id)!
const verdicts = (v: Verification) => v.items.map((t) => t.id + " " + t.verdict)
const errors = (input: unknown) => verificationSchema.safeParse(input).error?.issues.map((i) => i.message).join("\n") ?? ""
const cli = (...args: string[]) =>
  new Promise<{ code: number; out: any; text: string }>((resolve) =>
    execFile(process.execPath, [join(root, "src/cli.ts"), ...args, "--json"], { cwd: root, maxBuffer: 1 << 26 }, (error, stdout, stderr) => {
      let out: unknown
      try { out = JSON.parse(stdout) } catch { /* An error is plain text. */ }
      resolve({ code: Number(error?.code ?? 0), out, text: stdout + stderr })
    }))

beforeEach(() => { for (const { id } of latestRecords(-1)) forget(id) })

test("a suite takes four distinct journeys, keeps their order and leaves the single form alone", () => {
  const phones = (...names: string[]) => names.map((android) => ({ android }))
  const parse = (...entries: unknown[]) => verificationSchema.parse(suite(...entries)).deployments
  assert.deepEqual(parse(...phones("b", "a")), phones("b", "a"))
  assert.deepEqual(parse({ environment: "web" }, ...phones("b"), { environment: "api" }, ...phones("a")),
    [...phones("b", "a"), { environment: "web" }, { environment: "api" }])
  const web = Array.from({ length: 10 }, (_, i) => ({ environment: "s" + i }))
  assert.equal(parse(...web, ...phones("a", "b", "c", "d"))!.length, 14)
  assert.match(errors(suite(...phones("a", "b", "c", "d", "e"))), /up to 4 Android journeys/)
  assert.match(errors(suite(...web, ...phones("a", "b", "c", "d", "e"))), /10 environments and 4 Android journeys/)
  assert.match(errors(suite(...phones("a", "a"))), /each Android journey once/)
  assert.match(errors({ format: "qa.verify/v1", android: "a,b" }), /lowercase/)
  assert.deepEqual(Object.keys(verificationSchema.parse({ format: "qa.verify/v1", android: "a" })).sort(),
    ["android", "collections", "format", "projects"])
})

test("journeys with the same steps keep separate proof, images, exports and history", async () => {
  const done = phonesRun([{ name: "timer", marks: pass }, { name: "backup", marks: ["pass", "fail"] }, { name: "share", marks: pass }])
  const { result } = done
  const { id } = result
  assert.deepEqual(verdicts(result), ["timer pass", "backup fail", "share pass"])
  assert.equal(result.verdict, "fail")
  // The first journey stays where a single phone has always been.
  assert.deepEqual(readdirSync(phoneDir(id)).sort(), ["01.png", "02", "02.png", "03", "03.png", "04.png", "receipt.json"])
  assert.equal(phoneDir(id, "proof/01/"), phoneDir(id))

  const zip = makeBundle(done, "evidence")
  assert(verifyPackage(zip).intact)
  const files = unzipSync(zip)
  const images = result.items.map((t) => Buffer.from(files[t.proof!.folder + "01.png"]!).toString("base64"))
  assert.equal(new Set(images).size, 3)
  const page = Buffer.from(files["index.html"]!).toString()
  for (const n of ["01", "02", "03"]) assert(page.includes("proof/" + n + "/01.png"))
  assert(verifyPackage(makeBundle(done, "summary")).intact)
  const { xml, failures } = junit(done)
  assert.equal(failures, 1)
  for (const name of ["timer", "backup", "share"]) assert.match(xml, new RegExp('testsuite name="android/' + name + '"'))
  assert.match(xml, /classname="qa\.android\.backup" name="step-02[^>]*>\s*<failure/)
  assert.match(brief(result), /fail · 2\/3 targets passed[\s\S]*android backup · fail[\s\S]*android timer · pass[\s\S]*android share · pass/)

  // Loss of one journey's evidence never touches the others.
  rmSync(join(phoneDir(id, "proof/03/"), "02.png"))
  const lost = (await open(id)).verified!
  assert.deepEqual(verdicts(lost.result), ["timer pass", "backup fail", "share inconclusive"])
  assert(verifyPackage(makeBundle(lost, "evidence")).intact)
  const answer = (name: string) => releaseHistory({ kind: "android", id: name })
  assert.deepEqual(["timer", "backup", "share"].map((n) => answer(n).tests.map((t) => t.points[0]!.outcome).join()),
    ["pass,pass,pass,pass", "fail,gap,gap,pass", "gap,gap,gap,gap"])
  assert.deepEqual(answer("timer").reports[0]!.suite!.others.map((o) => o.id), ["backup", "share"])
  assert.deepEqual(historySubjects().subjects.map((s) => s.id + " " + s.recorded), ["backup fail", "timer pass", "share pass"])
  forget(id)
  assert(!existsSync(phoneDir(id)))
})

test("proof cannot be swapped, shared, dropped or combined across builds", async () => {
  const done = phonesRun([{ name: "timer", marks: pass }, { name: "backup", marks: pass }])
  const { result } = done
  const { id } = result
  assert(result.ready)
  const zip = makeBundle(done, "evidence")
  assert(verifyPackage(zip).ready)
  const altered = (edit: (v: Verification) => void) => {
    const v = structuredClone(result)
    edit(v)
    return { ...v, ...totals(v.items) }
  }
  const site = { kind: "environment" as const, id: "web", title: "web", verdict: "inconclusive" as const, rows: [], issues: ["Blocked."] }
  const rejected: [string, (v: Verification) => void][] = [
    ["another folder", (v) => (v.items[1]!.proof!.folder = "proof/01/")],
    ["a new order", (v) => v.items.reverse()],
    ["the same journey twice", (v) => (v.items[1]!.id = "timer")],
    ["a site between journeys", (v) => v.items.splice(1, 0, site)],
    ["two builds of one app", (v) => (v.items[1]!.android!.sha256 = "0".repeat(64))],
    ["a dropped journey", (v) => v.items.shift()],
    ["a fifth journey", (v) => { for (const n of ["c", "d", "e"]) v.items.push({ ...site, kind: "android", id: n }) }],
  ]
  for (const [name, edit] of rejected) {
    assert.throws(() => checkedResult(altered(edit)), /target/, name)
    assert(!verifyPackage(update(zip, "verification.json", (v: Verification) => Object.assign(v, altered(edit)))).intact, name)
  }
  // Another app may have its own build. A fourth journey is still allowed.
  checkedResult(altered((v) => Object.assign(v.items[1]!.android!, { package: "org.qa.other", sha256: "0".repeat(64) })))
  checkedResult(altered((v) => { for (const n of ["c", "d"]) v.items.push({ ...site, kind: "android", id: n }) }))
  // Names that trade places keep a valid structure. Each receipt disagrees.
  const swap = (v: Verification) => { [v.items[0]!.id, v.items[1]!.id] = [v.items[1]!.id, v.items[0]!.id] }
  checkedResult(altered(swap))
  assert(!verifyPackage(update(zip, "verification.json", swap)).intact)
  assert.deepEqual(reopen(altered(swap)).result.items.map((t) => !!t.proof), [false, false])
  // The same step of the neighbour is a valid PNG with a valid size.
  const [first, second] = [phoneDir(id), phoneDir(id, "proof/02/")]
  cpSync(join(first, "02.png"), join(second, "02.png"))
  assert.deepEqual(verdicts((await open(id)).verified!.result), ["timer pass", "backup inconclusive"])
  for (const file of readdirSync(second)) {
    renameSync(join(second, file), join(second, file + ".keep"))
    cpSync(join(first, file), join(second, file))
  }
  assert.deepEqual(verdicts((await open(id)).verified!.result), ["timer pass", "backup inconclusive"])
})

test("each journey is compared, pictured and addressed by its own name", async () => {
  const first = phonesRun([{ name: "timer", marks: ["pass", "fail"] }, { name: "backup", marks: pass }]).result
  const later = phonesRun([{ name: "timer", marks: pass, app: next }, { name: "backup", marks: ["pass", "pass", "fail"], app: next }], first).result
  const diff = (name: string, id = later.id) => {
    const found = comparePhones(id, name)
    assert(found.diff.state === "compared")
    return { ...found, diff: found.diff }
  }
  const timer = diff("timer"), backup = diff("backup")
  assert.deepEqual(timer.diff.steps.map((s) => s.movement), ["steady", "recovered", "reached", "reached"])
  assert.deepEqual(backup.diff.steps.map((s) => s.movement), ["steady", "steady", "regressed", "unreached"])
  assert.deepEqual([timer.diff.after.verdict, timer.diff.after.suite!.verdict], ["pass", "fail"])
  assert.deepEqual(timer.diff.after.suite!.open, [{ kind: "android", id: "backup", verdict: "fail" }])
  assert.match(timer.diff.scope!, /^timer passed but this suite failed\. Outside this comparison, backup failed\. This page compares timer only\.$/)
  assert.notDeepEqual(timer.images!.after["01.png"], backup.images!.after["01.png"])
  assert.equal((await phonePixels(later.id, undefined, false, "timer")).screens.length, 2)
  await assert.rejects(phoneMask(later.id, "03.png", undefined, "timer"), /No verified pair/)
  assert((await phoneMask(later.id, "03.png", undefined, "backup")).length)
  const waiting = comparePhones(first.id, "backup").diff
  assert.deepEqual(waiting.later.map((r) => [r.id, r.phone]), [[later.id, "fail"]])
  assert.equal(comparePhones(first.id, "timer").diff.later[0]!.phone, "pass")
  assert.throws(() => comparePhones(later.id), /several Android journeys\. Name one of them · timer, backup/)
  assert.throws(() => comparePhones(later.id, "share"), /no Android journey with that name\. Choose from timer, backup/)

  const [named, unnamed, single] = await Promise.all([
    cli("android", "compare", later.id, "timer"), cli("android", "compare", later.id),
    cli("android", "compare", later.id, "timer", "backup"),
  ])
  assert.equal(named.code, 1)
  assert.equal(named.out.view, "#runs/phone-diff/" + later.id + "/android-timer")
  assert.equal(named.out.steps[1].movement, "recovered")
  assert.notEqual(unnamed.code, 0)
  assert.match(unnamed.text, /Name one of them · timer, backup/)
  assert.notEqual(single.code, 0)

  // A journey that did not start has no pair, and the other still has one.
  const blocked = phonesRun([{ name: "timer" }, { name: "backup", marks: pass, app: next }], later).result
  const absent = comparePhones(blocked.id, "timer").diff
  assert(absent.state === "unavailable")
  assert.match(absent.reason, /^timer did not start in this suite/)
  assert.equal(absent.previous!.verdict, "pass")
  assert.deepEqual(diff("backup", blocked.id).diff.steps.map((s) => s.movement), ["steady", "steady", "recovered", "reached"])

})

test("evidence that cannot fit one ZIP is refused with a way forward and stays readable", async () => {
  const png = new PNG({ width: 540, height: 1140 })
  randomBytes(png.data.length).copy(png.data)
  const noise = PNG.sync.write(png, { deflateLevel: 0 })
  const steps = Array.from({ length: 24 }, (_, i) => ({ action: "visible" as const, title: "Step " + (i + 1) }))
  const large = (name: string) => ({ name, marks: steps.map(() => "pass" as const), app: { steps }, image: () => noise })
  const done = phonesRun([large("timer"), large("backup")])
  assert(done.result.ready)
  assert.throws(() => makeBundle(done, "evidence"), /screenshots need \d+ MiB and an evidence ZIP holds 96 MiB\. Export a summary/)
  assert(verifyPackage(makeBundle(done, "summary")).ready)
  assert(junit(done).xml.includes("android/backup"))
  const refused = join(temp, "large.zip"), small = join(temp, "small.zip")
  const [evidence, summary] = await Promise.all([
    cli("verify", "--result", done.result.id, "--out", refused, "--include", "evidence"),
    cli("verify", "--result", done.result.id, "--out", small),
  ])
  assert.deepEqual([evidence.code, evidence.out.verdict, evidence.out.bundle.intact, existsSync(refused)], [2, "pass", false, false])
  assert.match(evidence.out.bundle.error, /Export a summary/)
  assert.deepEqual([summary.code, summary.out.bundle.intact], [0, true])
})

test("release notes name every site that a journey reads without a check", () => {
  const phone = (id: string, environment: string) =>
    ({ kind: "android", id, title: id, plan: { guest: { environment } } }) as never
  const input = verificationSchema.parse({ ...suite({ android: "a" }, { android: "b" }, { android: "c" }, { environment: "shop", release }), releaseWindow: true })
  const site = { kind: "environment", id: "shop", title: "shop", blocked: "Missing." } as const
  const noted = (...sites: string[]) => windowPlanNotes(planWindow(input, [...sites.map((s, i) => phone("abc"[i]!, s)), site])!).gaps
  assert.deepEqual(noted("news", "shop", "feed"), ["Android journeys read news, feed, which have no release checks in this suite."])
  assert.deepEqual(noted("news", "news", "shop"), ["The Android app reads news, which has no release check in this suite."])
  assert.deepEqual(noted("shop", "shop", "shop"), [])
})

test("simulated phones run fresh, one at a time and before the sites", simulated, async (t) => {
  const { calls } = await sites(t, "shop")
  const build = apk("1.0")
  for (const name of ["timer", "backup"]) await addJourney(name, build)
  const input = suite({ environment: "shop" }, { android: "timer" }, { android: "backup" })
  const seen: string[] = []
  const { result } = await verify(input, {
    progress: (p) => {
      const now = p.targets.map((t) => t.phase + (t.phone ? "*" : "")).join(" ")
      if (now !== seen.at(-1)) seen.push(now)
    },
  })
  assert.deepEqual(verdicts(result), ["timer pass", "backup pass", "shop pass"], JSON.stringify(result.items))
  assert.deepEqual(seen, [
    "pending pending pending", "running pending pending", "running* pending pending", "measured pending pending",
    "measured running pending", "measured running* pending", "measured measured pending",
    "measured measured running", "measured measured measured",
  ])
  assert(result.items.slice(0, 2).every((s) => s.rows.every((r) => r.reason === "Fresh phone.")))
  assert.deepEqual(calls, ["shop /health"])
  // The two journeys share labels and a build. Their screens do not match.
  assert.notEqual(result.items[0]!.rows[0]!.screen!.sha256, result.items[1]!.rows[0]!.screen!.sha256)
})

test("a stuck emulator shutdown cannot hold a completed measurement", simulated, async (t) => {
  const emulator = join(temp, "sdk/emulator/emulator")
  const original = readFileSync(emulator)
  t.after(() => writeFileSync(emulator, original))
  writeFileSync(emulator, '#!/bin/sh\ntest "$1" = -accel-check && exit 0\ntrap "" TERM\nexec sleep 40\n')
  await addJourney("slow-exit", apk("1.0"))
  const { result } = await verify(suite({ android: "slow-exit" }), { signal: AbortSignal.timeout(20_000) })
  assert.deepEqual(verdicts(result), ["slow-exit pass"])
  assert.equal(result.items[0]?.proof?.verified, 2)
})

test("a journeys-only suite runs from the CLI, repeats on a new APK and never mixes two builds", simulated, async () => {
  const old = apk("1.0", "Saved")
  await addJourney("timer", old)
  await addJourney("backup", old, ["Open", "Exported"])
  const zip = join(temp, "phones.zip"), xml = join(temp, "phones.xml")
  const planned = await cli("verify", "--android", "timer,backup", "--title", "Phones", "--plan")
  assert.equal(planned.code, 0)
  assert.equal(planned.out.stamp, (await previewVerification({ ...suite({ android: "timer" }, { android: "backup" }), title: "Phones" })).stamp)
  const ran = await cli("verify", "--android", "timer,backup", "--title", "Phones", "--expect", planned.out.stamp, "--out", zip, "--include", "evidence", "--junit", xml)
  assert.equal(ran.code, 1, ran.text)
  assert.deepEqual(verdicts(ran.out), ["timer fail", "backup pass"])
  assert.equal(ran.out.view, "#runs/report/" + ran.out.id)
  assert.match(readFileSync(xml, "utf8"), /name="android\/timer"[\s\S]*name="android\/backup"/)
  const audit = await cli("verify", "--audit", zip)
  assert.deepEqual([audit.code, audit.out.ready], [0, false])

  // One journey moved to the next build and the other did not.
  const fixed = apk("1.1")
  await addJourney("timer", fixed)
  const mixed = await prepareJob({ repeat: ran.out.id })
  assert(previewGaps(mixed))
  for (const s of mixed.subjects) assert.match((s as { blocked: string }).blocked, /different builds of org\.qa\.notes · timer 1\.1 \(\w{10}\), backup 1\.0 \(\w{10}\)\. Move them to one APK/)
  const held = await execute({ repeat: ran.out.id })
  assert.deepEqual(verdicts(held.result), ["timer inconclusive", "backup inconclusive"])
  assert(!existsSync(phoneDir(held.result.id)))
  assert.equal((await previewVerification({ format: "qa.verify/v1", android: "timer" })).subjects.some((s) => "blocked" in s), false)

  await addJourney("backup", fixed, ["Open", "Exported"])
  const again = await execute({ repeat: ran.out.id })
  assert(again.result.ready, JSON.stringify(again.result.items))
  assert.deepEqual(["timer", "backup"].map((n) => {
    const { diff } = comparePhones(again.result.id, n)
    return diff.state === "compared" && diff.first
  }), ["step-02", undefined])
  // A changed journey blocks its own place in a repeat and no other.
  await addJourney("timer", fixed, ["Open"])
  const changed = await prepareJob({ repeat: again.result.id })
  assert.deepEqual(changed.subjects.map((s) => "blocked" in s), [true, false])
})

test("stopping the second journey keeps the first and starts nothing else", simulated, async (t) => {
  const { calls } = await sites(t, "shop")
  const build = apk("1.0")
  await addJourney("timer", build)
  await addJourney("backup", build, ["Open", "Hold", "Saved"])
  await addJourney("share", build)
  const controller = new AbortController()
  const input = {
    ...suite({ android: "timer" }, { android: "backup" }, { android: "share" }, { environment: "shop", release }), releaseWindow: true,
  }
  const done = await verify(input, {
    signal: controller.signal,
    progress: (p) => { if (p.targets[1]!.phone?.includes("Hold")) controller.abort() },
  })
  const { result } = done
  assert.equal(result.verdict, "cancelled")
  assert.deepEqual(verdicts(result), ["timer pass", "backup cancelled", "share cancelled", "shop cancelled"])
  assert.deepEqual(by(result, "backup").rows.map((r) => r.status), ["pass", "cancelled", "cancelled"])
  assert.equal(by(result, "share").proof, undefined)
  assert(!existsSync(phoneDir(result.id, "proof/03/")))
  // One release reading before the suite. A stopped suite has no final one.
  assert.deepEqual(calls, ["shop /build"])
  assert.equal(windowNotes(result)!.verified, false)
  assert(verifyPackage(makeBundle(done, "evidence")).intact)
  rmSync(phoneDir(result.id), { recursive: true })

  // A release that does not match keeps every phone off.
  calls.splice(0)
  const wrong = await verify({ ...input, deployments: [...input.deployments.slice(0, 3), { environment: "shop", release: { ...release, expected: "rc-9" } }] })
  assert.deepEqual(wrong.result.items.map((t) => t.verdict), Array(4).fill("inconclusive"))
  assert(!existsSync(phoneDir(wrong.result.id)))
  assert.deepEqual(calls, ["shop /build"])
})

test("an unregistered journey holds its place while the next one runs", simulated, async () => {
  await addJourney("timer", apk("1.0"))
  const done = await execute({ input: suite({ android: "gone" }, { android: "timer" }) })
  assert.deepEqual(verdicts(done.result), ["gone inconclusive", "timer pass"])
  assert.equal(done.result.ready, false)
  assert.equal(by(done.result, "timer").proof!.folder, "proof/02/")
  assert.deepEqual(readdirSync(phoneDir(done.result.id)), ["02"])
  assert(verifyPackage(makeBundle(done, "evidence")).intact)
  writeFileSync(join(phoneDir(done.result.id, "proof/02/"), "01.png"), screen(1))
  assert.deepEqual(verdicts((await open(done.result.id)).verified!.result), ["gone inconclusive", "timer inconclusive"])
})
