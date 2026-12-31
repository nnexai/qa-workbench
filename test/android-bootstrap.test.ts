import { temp } from "./support.ts"
import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { createHash, Hash } from "node:crypto"
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, symlinkSync, writeFileSync } from "node:fs"
import { dirname, join } from "node:path"
import { test, type TestContext } from "node:test"
import { strToU8, zipSync, type Zippable } from "fflate"
import { bootstrap, type Component } from "../src/android/bootstrap.ts"
import type { EmulatorId } from "../src/android/emulator/profile.ts"
import { InputError } from "../src/model.ts"

const google = "https://dl.google.com/android/repository/commandlinetools-"
const temurin = "https://github.com/adoptium/temurin21-binaries/releases/download/jdk-21.0.13.1%2B2/OpenJDK21U-jdk_"
const pins = {
  macTools: [google + "mac_arm64-17093898_latest.zip", "ad8b5eb52d4c3138caa7cc23533d6ac2fb2768276c4c2ccf903965e89a39bb9a"],
  macJava: [temurin + "aarch64_mac_hotspot_21.0.13.1_2.tar.gz", "48067f2b7c958ed104a9d8a5749be7d25220b0a356b4d2d1bcfaab3e16ad0b14"],
  macPython: [
    "https://github.com/astral-sh/python-build-standalone/releases/download/20261215/cpython-3.13.18%2B20261215-aarch64-apple-darwin-install_only_stripped.tar.gz",
    "d48c41b0e03bb060c3a87e18b00e4b1947671fb0286fa6c9066e1637f40c82c8",
  ],
  linuxTools: [google + "linux-17093898_latest.zip", "c71a5ad028f8cd0ed744b0876beb0007f93d082a7ba3e215685bb2b6420da9d3"],
  linuxJava: [temurin + "x64_linux_hotspot_21.0.13.1_2.tar.gz", "bb8a93f9ae6e7a693b2b721e85dbeff26ae1a77447985a8d7afcdd9c7cf6222e"],
} as const satisfies Record<string, readonly [string, string]>
const linuxJava = pins.linuxJava[1]
const script = "#!/bin/sh\nexit 99\n"

function zip(...files: string[]) {
  const entries: Zippable = {}
  for (const file of files) entries[file] = [strToU8(script), { os: 3, attrs: 0o755 << 16 }]
  return zipSync(entries)
}
function tar(files: Record<string, { mode?: number; link?: string }>) {
  const dir = mkdtempSync(join(temp, "archive-"))
  for (const [file, { mode = 0o755, link }] of Object.entries(files)) {
    const path = join(dir, "release", file)
    mkdirSync(dirname(path), { recursive: true })
    if (link) symlinkSync(link, path)
    else writeFileSync(path, script, { mode })
  }
  const archive = join(dir, "release.tar.gz")
  execFileSync("/usr/bin/tar", ["-czf", archive, "-C", dir, "release"], { env: { PATH: "/usr/bin:/bin", COPYFILE_DISABLE: "1" } })
  return readFileSync(archive)
}
const managers = ["cmdline-tools/bin/sdkmanager", "cmdline-tools/bin/avdmanager"]

function fresh() {
  const parent = mkdtempSync(join(temp, "setup-"))
  return { parent, target: join(parent, "tool") }
}
type Reply = (url: string, signal: AbortSignal) => Response
// No fixture can have the digest of a real release. Only the digest of exactly
// these bytes is reported as the pin. Any other bytes keep their own digest.
function serve(t: TestContext, bytes: Uint8Array, pin?: string, reply?: Reply, hashed?: () => void) {
  const archive = new Uint8Array(bytes)
  const actual = createHash("sha256").update(archive).digest("hex")
  const digest = Hash.prototype.digest
  t.mock.method(Hash.prototype, "digest", function (this: Hash, encoding: "hex") {
    const value = digest.call(this, encoding) as unknown as string
    if (value !== actual) return value
    hashed?.()
    return pin ?? value
  })
  const urls: string[] = []
  t.mock.method(globalThis, "fetch", async (url: string, init: RequestInit) => {
    assert.equal(init.redirect, "manual")
    assert.equal(init.credentials, "omit")
    urls.push(url)
    return reply ? reply(url, init.signal!) : new Response(archive)
  })
  return urls
}
const install = (target: string, { host = "linux-kvm", part = "java", signal = new AbortController().signal }: {
  host?: EmulatorId; part?: Component; signal?: AbortSignal
} = {}) => bootstrap(host, part, target, signal)
const refuses = (pending: Promise<void>, message: RegExp) => assert.rejects(pending, (e) => {
  assert.ok(e instanceof InputError)
  assert.match(e.message, message)
  assert.doesNotMatch(e.message, /https?:\/\//)
  return true
})

for (const [host, part, [url, pin], archive, files] of [
  ["macos-hvf", "tools", pins.macTools, () => zip(...managers), ["bin/sdkmanager", "bin/avdmanager"]],
  ["linux-kvm", "tools", pins.linuxTools, () => zip(...managers), ["bin/sdkmanager", "bin/avdmanager"]],
  ["macos-hvf", "java", pins.macJava, () => tar({ "Contents/Home/bin/java": {} }), ["Contents/Home/bin/java"]],
  ["linux-kvm", "java", pins.linuxJava, () => tar({ "bin/java": {} }), ["bin/java"]],
  ["macos-hvf", "python", pins.macPython, () => tar({ "bin/python3.13": {}, "bin/python3": { link: "python3.13" } }), ["bin/python3"]],
] as const)
  test("installs the pinned " + part + " for " + host, async (t) => {
    const { parent, target } = fresh()
    const urls = serve(t, archive(), pin)
    await install(target, { host, part })
    assert.deepEqual(urls, [url])
    for (const file of files) assert.equal(readFileSync(join(target, file), "utf8"), script)
    assert.deepEqual(readdirSync(parent), ["tool"])
  })

test("Linux has no Python download", async (t) => {
  const { parent, target } = fresh()
  const urls = serve(t, new Uint8Array())
  await refuses(install(target, { part: "python" }), /no Python download/)
  assert.deepEqual([urls, readdirSync(parent)], [[], []])
})

test("other bytes are refused before they are unpacked", async (t) => {
  const { parent, target } = fresh()
  serve(t, strToU8("not an archive"))
  await refuses(install(target), /does not match its pinned SHA-256/)
  assert.deepEqual(readdirSync(parent), [])
})

for (const [name, archive, message] of [
  ["a damaged archive", () => strToU8("not an archive"), /could not be unpacked/],
  ["a missing program", () => tar({ "bin/javac": {} }), /lacks an expected program/],
  ["a program that is not executable", () => tar({ "bin/java": { mode: 0o644 } }), /lacks an expected program/],
  ["a link out of the package", () => tar({ "bin/java": { link: "/bin/sh" } }), /lacks an expected program/],
] as const)
  test(name + " leaves nothing behind", async (t) => {
    const { parent, target } = fresh()
    serve(t, archive(), linuxJava)
    await refuses(install(target), message)
    assert.deepEqual(readdirSync(parent), [])
  })

test("an existing file, folder or broken link is never replaced", async (t) => {
  const urls = serve(t, new Uint8Array())
  for (const create of [
    (path: string) => writeFileSync(path, "mine"), (path: string) => mkdirSync(path), (path: string) => symlinkSync("missing", path),
  ]) {
    const { parent, target } = fresh()
    create(target)
    const before = lstatSync(target).ino
    await refuses(install(target), /already exists/)
    assert.equal(lstatSync(target).ino, before)
    assert.deepEqual(readdirSync(parent), ["tool"])
  }
  assert.deepEqual(urls, [])
})

test("a folder that appears during the download is kept", async (t) => {
  const { parent, target } = fresh()
  serve(t, tar({ "bin/java": {} }), linuxJava, undefined, () => mkdirSync(target))
  await refuses(install(target), /already exists/)
  assert.deepEqual([readdirSync(parent), readdirSync(target)], [["tool"], []])
})

test("redirects are followed over HTTPS only", async (t) => {
  const storage = "https://release-assets.githubusercontent.com/file?token=secret"
  const archive = tar({ "bin/java": {} })
  const moved = (location: string) => new Response(null, { status: 302, headers: { location } })
  await t.test("to the file storage", async (t) => {
    const { target } = fresh()
    const urls = serve(t, archive, linuxJava, (url) => url === storage ? new Response(new Uint8Array(archive)) : moved(storage))
    await install(target)
    assert.deepEqual(urls, [pins.linuxJava[0], storage])
    assert.ok(existsSync(join(target, "bin/java")))
  })
  await t.test("not to HTTP", async (t) => {
    const { parent, target } = fresh()
    const urls = serve(t, archive, linuxJava, () => moved("http://example.test/java"))
    await refuses(install(target), /without HTTPS/)
    assert.deepEqual([urls.length, readdirSync(parent)], [1, []])
  })
  await t.test("not forever", async (t) => {
    const { parent, target } = fresh()
    const urls = serve(t, archive, linuxJava, () => moved(storage))
    await refuses(install(target), /HTTP 302/)
    assert.deepEqual([urls.length, readdirSync(parent)], [6, []])
  })
})

for (const [name, reply, message] of [
  ["a server error", () => new Response("no", { status: 503 }), /HTTP 503/],
  ["an oversized download", () => new Response("big", { headers: { "content-length": String(2 ** 40) } }), /larger than expected/],
  ["a lost connection", () => { throw new TypeError("fetch failed for https://secret.test") }, /Check the internet connection/],
] as const satisfies readonly (readonly [string, Reply, RegExp])[])
  test(name + " leaves nothing behind", async (t) => {
    const { parent, target } = fresh()
    serve(t, new Uint8Array(), linuxJava, reply)
    await refuses(install(target), message)
    assert.deepEqual(readdirSync(parent), [])
  })

test("cancellation leaves nothing behind", async (t) => {
  await t.test("before the download", async (t) => {
    const { parent, target } = fresh()
    const urls = serve(t, new Uint8Array())
    await refuses(install(target, { signal: AbortSignal.abort() }), /was cancelled/)
    assert.deepEqual([urls, readdirSync(parent)], [[], []])
  })
  await t.test("during the download", async (t) => {
    const { parent, target } = fresh()
    const controller = new AbortController()
    let pulls = 0
    serve(t, new Uint8Array(), linuxJava, (_, signal) => new Response(new ReadableStream({
      start(stream) { signal.addEventListener("abort", () => stream.error(signal.reason), { once: true }) },
      pull(stream) {
        if (pulls++) return controller.abort()
        stream.enqueue(strToU8("first part"))
      },
    })))
    await refuses(install(target, { signal: controller.signal }), /was cancelled/)
    assert.equal(pulls, 2)
    assert.deepEqual(readdirSync(parent), [])
  })
  await t.test("while unpacking", async (t) => {
    const { parent, target } = fresh()
    const controller = new AbortController()
    // Runs after the check that follows the download, once tar has been started.
    serve(t, tar({ "bin/java": {} }), linuxJava, undefined, () => setImmediate(() => controller.abort()))
    await refuses(install(target, { signal: controller.signal }), /was cancelled/)
    assert.deepEqual(readdirSync(parent), [])
  })
})
