import { temp } from "./support.ts"
import assert from "node:assert/strict"
import { execFile, execFileSync } from "node:child_process"
import { randomUUID } from "node:crypto"
import { once } from "node:events"
import { cpSync, mkdirSync, readFileSync, writeFileSync } from "node:fs"
import { request as http } from "node:http"
import { createServer, request as https } from "node:https"
import { join } from "node:path"
import { before, test, type TestContext } from "node:test"
import { fileURLToPath } from "node:url"
import { environment, startPair, twoSites } from "../examples/android/hybrid/two-sites.ts"
import { doctor } from "../src/android/driver.ts"
import { bindStaging } from "../src/android/staging.ts"
import { stagedJourney } from "../src/android/staging-run.ts"
import { init, saveConfig } from "../src/local.ts"
import { configSchema } from "../src/model.ts"
import { background, open, prepareJob } from "../src/verify/jobs.ts"
import { addJourney, apk as fixture, simulatedPhone } from "./phone-suite-fixture.ts"

// Everything here is on 127.0.0.1. Set QA_TEST_TWO_SITES_APK to a trusted
// `build.sh FILE --two-sites` build to repeat the journey on a real emulator.
const apk = process.env.QA_TEST_TWO_SITES_APK
const folder = join(temp, "issuer-tls")
const certificate = join(folder, "cert.pem")
let tls: { key: string; cert: string }

// A certificate for this test only. It cannot sign others, nothing installs it
// and support.ts deletes the private folder with its key afterwards.
before(() => {
  init()
  mkdirSync(folder, { mode: 0o700 })
  const settings = join(folder, "openssl.cnf"), key = join(folder, "key.pem")
  writeFileSync(settings, `[req]
prompt = no
distinguished_name = name
x509_extensions = leaf
[name]
CN = QA sandbox issuer
[leaf]
subjectAltName = IP:127.0.0.1
basicConstraints = critical, CA:FALSE
keyUsage = critical, digitalSignature
extendedKeyUsage = serverAuth
`)
  execFileSync("openssl", ["req", "-x509", "-config", settings, "-newkey", "ec", "-pkeyopt", "ec_paramgen_curve:P-256",
    "-nodes", "-days", "1", "-keyout", key, "-out", certificate], { stdio: "ignore", timeout: 15_000 })
  tls = { key: readFileSync(key, "utf8"), cert: readFileSync(certificate, "utf8") }
})

async function pairFor(t: TestContext) {
  const pair = await startPair(tls)
  t.after(() => pair.close())
  return pair
}

test("the hybrid journey signs in at a separate TLS issuer" + (apk ? " · with KVM" : ""), { timeout: 720_000 }, async (t) => {
  // Node reads extra roots only at startup, so one child process gets this one.
  const env: NodeJS.ProcessEnv = { ...process.env, NODE_EXTRA_CA_CERTS: certificate, QA_TEST_TWO_SITES_TLS: folder }
  delete env.NODE_TEST_CONTEXT
  delete env.NODE_TLS_REJECT_UNAUTHORIZED
  const child = fileURLToPath(new URL("android-hybrid-origins-journey.ts", import.meta.url))
  const { failed, output } = await new Promise<{ failed: boolean; output: string }>((resolve) => {
    execFile(process.execPath, [child], { env, signal: t.signal, maxBuffer: 4 * 1024 ** 2 },
      (error, stdout, stderr) => resolve({ failed: !!error, output: stdout + stderr }))
  })
  // Synthetic codes can appear in addresses. Keep them out of the log anyway.
  assert.ok(!failed, output.replace(/\?[^\s"'`]+/g, "?…").slice(-8000))
})

test("a run cannot use the issuer without trusting its certificate, and still cleans up", async (t) => {
  const pair = await pairFor(t)
  saveConfig(configSchema.parse({ environments: { two: environment(pair) } }))
  const pin = bindStaging({ environment: "two", staging: twoSites(pair.issuer).policy })
  const result = await stagedJourney(pin, true, async ({ directory }) => {
    const get = (port: number, path: string) => new Promise<number>((resolve, reject) => {
      http({ socketPath: join(directory, String(port)), path, agent: false, headers: { Host: "127.0.0.1:" + (18766 + port) } },
        (res) => { res.resume(); resolve(res.statusCode!) }).on("error", reject).end()
    })
    assert.equal(await get(0, "/catalog"), 200)
    assert.equal(await get(1, "/jwks"), 502)
    // The first port has no sign-in routes any more, and the second has nothing else.
    assert.equal(await get(0, "/jwks"), 403)
    assert.equal(await get(1, "/catalog"), 403)
    return { observations: [{ index: 0, title: "Stopped", status: "fail", reason: "No issuer." }] }
  }, () => {})
  assert.equal(result.staging.problem?.kind, "transport")
  assert.deepEqual([result.staging.verification, result.staging.cleanup], ["not run", "verified"])
  assert.deepEqual(pair.seen.issuer, [])
})

test("the issuer refuses anything that belongs to the primary site", async (t) => {
  const pair = await pairFor(t)
  const run = { "X-QA-Run-Id": randomUUID() }
  const ask = (origin: string, path: string, headers: Record<string, string> = {}) => new Promise<number>((resolve, reject) => {
    const call = origin.startsWith("https:") ? https(origin + path, { headers, agent: false, ca: tls.cert })
      : http(origin + path, { headers, agent: false })
    call.on("response", (res) => { res.resume(); resolve(res.statusCode!) }).on("error", reject).end()
  })
  assert.equal(await ask(pair.issuer, "/jwks"), 409)
  assert.equal(await ask(pair.primary, "/catalog", run), 200)
  assert.equal(await ask(pair.primary, "/catalog", { "X-QA-Run-Id": randomUUID() }), 409)
  assert.equal(await ask(pair.issuer, "/jwks"), 200)
  for (const [name, value] of [["X-QA-Run-Id", run["X-QA-Run-Id"]], ["Cookie", "a=b"], ["Authorization", "Bearer synthetic"]] as const)
    assert.equal(await ask(pair.issuer, "/jwks", { [name]: value }), 400)
  for (const path of ["/catalog", "/callback", "/reservation", "/state"]) assert.equal(await ask(pair.issuer, path), 404)
  for (const path of ["/authorize", "/jwks"]) assert.equal(await ask(pair.primary, path, run), 404)
})

test("a background verification uses the runner's additional staging certificate", { timeout: 45_000 }, async (t) => {
  simulatedPhone()
  if (!doctor().ok) return t.skip("A private Android namespace is required.")
  let requests = 0
  const site = createServer(tls, (req, res) => {
    if (req.url === "/build" && req.method === "GET") requests++
    res.end("online")
  }).listen(0, "127.0.0.1")
  await once(site, "listening")
  t.after(() => { site.closeAllConnections(); site.close() })
  const addr = site.address()
  assert.ok(addr && typeof addr !== "string")
  saveConfig(configSchema.parse({ environments: { own: { url: "https://127.0.0.1:" + addr.port } } }))
  const android = "own-site"
  await addJourney(android, fixture("1"), ["Online"], {
    environment: "own", staging: { format: "qa.android.staging/v1", routes: [{ path: "/build", method: "GET" }] },
  })
  const input = { format: "qa.verify/v1", android }
  const { stamp } = await prepareJob({ input })
  const before = process.env.NODE_EXTRA_CA_CERTS
  try {
    process.env.NODE_EXTRA_CA_CERTS = certificate
    const { id } = await background({ input, expect: stamp })
    const { verified } = await open(id, true)
    assert.ok(verified)
    assert.equal(verified.result.verdict, "pass", verified.result.items[0]?.issues.join(", "))
    assert.equal(requests, 1)
  } finally {
    if (before === undefined) delete process.env.NODE_EXTRA_CA_CERTS
    else process.env.NODE_EXTRA_CA_CERTS = before
  }
})

test("--two-sites changes one constant of the app, and only in a copy", () => {
  // Stands in for build-sample.sh and keeps the source it was given.
  const work = join(temp, "build"), sample = join(work, "hybrid")
  cpSync(new URL("../examples/android/hybrid", import.meta.url), sample, { recursive: true })
  writeFileSync(join(work, "build-sample.sh"), 'cp -R "$1" "$2"\n')
  const build = (...args: string[]) => execFileSync("bash", [join(sample, "build.sh"), ...args], { cwd: work, stdio: "pipe" })
  const source = (name: string) => readFileSync(join(work, name, "Sandbox.java"), "utf8")
  const original = source("hybrid")
  build("one")
  build("two", "--two-sites")
  assert.equal(source("one"), original)
  assert.equal(source("hybrid"), original)
  assert.equal(original.split("boolean TWO_SITES = false;").length, 2)
  assert.equal(source("two"), original.replace("boolean TWO_SITES = false;", "boolean TWO_SITES = true;"))
  for (const args of [["--two-sites"], ["three", "--other"]]) assert.throws(() => build(...args))
})
