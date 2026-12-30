import { temp } from "./support.ts"
import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import {
  mkdirSync,
  mkdtempSync,
  realpathSync,
  renameSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
} from "node:fs"
import { dirname, join } from "node:path"
import { test, type TestContext } from "node:test"
import { root } from "../src/local.ts"
import { InputError } from "../src/model.ts"
import { androidBuildBindings, androidToolsSchema, locateAndroid } from "../src/work/android-tools.ts"
import { needsPhone, notificationCheck, requirePhone } from "../src/work/android-device.ts"
import { inspectProject } from "../src/work/projects.ts"
import { orderSchema, profileSchema } from "../src/work/types.ts"
import { git, gitOnly } from "./work-fixture.ts"

const image = "system-images/android-36.1/google_apis_playstore/x86_64"
const linux = { skip: process.platform !== "linux" }
function file(path: string, value = "") {
  mkdirSync(dirname(path), { recursive: true })
  writeFileSync(path, value, { mode: 0o700 })
}

function fixture(t: TestContext) {
  const root = realpathSync(mkdtempSync(join(temp, "android-build-")))
  const tree = join(root, "tree")
  const sdk = join(root, "Android/Sdk")
  const java = join(root, ".sdkman/candidates/java/21.0.7-tem")
  const gradleHome = join(root, "gradle-user")
  const gradle = join(gradleHome, "wrapper/dists/gradle-8.14.3-all/cache-key/gradle-8.14.3")
  const cache = join(gradleHome, "caches/modules-2")
  const wrapper = join(tree, "android/gradle/wrapper/gradle-wrapper.properties")
  file(wrapper, "distributionUrl=https\\://services.gradle.org/distributions/gradle-8.14.3-all.zip\n")
  file(join(java, "release"), 'JAVA_VERSION="21.0.7"\n')
  file(join(java, "bin/java"))
  file(join(java, "bin/javac"))
  file(join(gradle, "bin/gradle"))
  file(join(gradle, "lib/gradle-launcher-8.14.3.jar"))
  for (const part of ["files-2.1", "metadata-2.107"]) mkdirSync(join(cache, part), { recursive: true })
  for (const name of [
    "platform-tools/source.properties",
    "platforms/android-35/android.jar",
    "platforms/android-35/source.properties",
    "platforms/android-36/android.jar",
    "platforms/android-36/source.properties",
    "build-tools/35.0.0/source.properties",
    "build-tools/35.0.0/aapt2",
    "build-tools/35.0.0/apksigner",
    "ndk/28.2.13676358/source.properties",
    "cmake/3.22.1/bin/cmake",
    "cmake/3.22.1/source.properties",
    image + "/system.img",
  ])
    file(join(sdk, name))

  for (const [key, value] of Object.entries({
    HOME: root,
    ANDROID_HOME: sdk,
    ANDROID_SDK_ROOT: sdk,
    JAVA_HOME: java,
    JAVA_HOME_21_X64: "",
    GRADLE_USER_HOME: gradleHome,
  })) {
    const saved = process.env[key]
    process.env[key] = value
    t.after(() => {
      if (saved === undefined) delete process.env[key]
      else process.env[key] = saved
    })
  }
  return { tree, wrapper, tools: { sdk, java, gradle, cache, image } as const }
}

test(
  "Android discovery finds the pinned Gradle distribution and local JDK 21 without running tools",
  linux,
  (t) => {
    const { tree, tools } = fixture(t)
    assert.deepEqual(locateAndroid(tree), tools)
    // The host may default to another JDK even when SDKMAN has a matching one.
    delete process.env.ANDROID_HOME
    process.env.JAVA_HOME = join(dirname(tools.java), "25")
    file(join(process.env.JAVA_HOME, "release"), 'JAVA_VERSION="25"')
    assert.deepEqual(locateAndroid(tree), tools)
    assert.equal(androidToolsSchema.safeParse({ ...tools, cache: "relative" }).success, false)
    assert.equal(androidToolsSchema.safeParse({ ...tools, image: "../../outside" }).success, false)
    assert.equal(androidToolsSchema.safeParse({ ...tools, adb: "/bin/adb" }).success, false)
    unlinkSync(join(tools.sdk, image, "system.img"))
    assert.throws(() => locateAndroid(tree), /image/)
  },
)

test("An ambiguous wrapper pin or missing dependency metadata blocks offline Android setup", linux, (t) => {
  const { tree, wrapper, tools } = fixture(t)
  const setting = "distributionUrl=https://services.gradle.org/distributions/gradle-8.14.3-all.zip"
  file(wrapper, setting + "\n" + setting)
  assert.throws(() => locateAndroid(tree), /wrapper/)
  file(wrapper, setting)
  renameSync(join(tools.cache, "metadata-2.107"), join(tools.cache, "unrelated"))
  assert.throws(() => locateAndroid(tree), /metadata/)
})

test(
  "Android build mounts isolated cache overlays and selected SDK parts without phone access",
  linux,
  (t) => {
    const { tree, tools } = fixture(t)
    file(join(tools.cache, "modules-2.lock"))
    file(join(tools.sdk, "platform-tools/adb"))
    const args: string[] = []
    const env: Record<string, string> = { PATH: "/sdk/bin:/usr/bin" }
    androidBuildBindings(tools, tree, args, env)
    assert.equal(env.ANDROID_USER_HOME, "/tmp/home/.android")
    assert.equal(env.GRADLE_USER_HOME, "/tmp/gradle-home")
    assert.ok(env.PATH?.includes("/sdk/bin"))
    for (const part of ["files-2.1", "metadata-2.107"]) {
      const i = args.indexOf(join(tools.cache, part))
      assert.deepEqual(args.slice(i - 1, i + 3), [
        "--overlay-src",
        join(tools.cache, part),
        "--tmp-overlay",
        "/tmp/gradle-home/caches/modules-2/" + part,
      ])
    }
    assert.ok(args.includes("/android/platform-tools/source.properties"))
    assert.ok(!args.includes(tools.cache) && !args.includes(tools.sdk))
    assert.doesNotMatch(
      args.join("\n"),
      /system-images|\/adb|\/dev\/|modules-2\.lock|\.android|\/licenses|--bind\b/,
    )
  },
)

test("Android build rechecks the pinned tool versions and required SDK files", linux, (t) => {
  const { tree, wrapper, tools } = fixture(t)
  const bind = () => androidBuildBindings(tools, tree, [], {})
  file(join(tools.java, "release"), 'JAVA_VERSION="25"')
  assert.throws(bind, /JDK 21/)
  file(join(tools.java, "release"), 'JAVA_VERSION="21"')
  file(wrapper, "distributionUrl=https://services.gradle.org/distributions/gradle-8.14.2-all.zip")
  assert.throws(bind, /Gradle/)
  assert.throws(() => locateAndroid(tree), /8.14.2/)
  file(wrapper, "distributionUrl=https://services.gradle.org/distributions/gradle-8.14.3-all.zip")
  unlinkSync(join(tools.sdk, "platforms/android-35/android.jar"))
  assert.throws(bind, /SDK/)
})

test("Linked Android build inputs fail before any mounts or environment are added", linux, (t) => {
  const { tree, wrapper, tools } = fixture(t)
  const args: string[] = []
  const env = {}
  for (const path of [
    wrapper,
    join(tools.cache, "files-2.1"),
    join(tools.java, "release"),
    join(tools.gradle, "bin/gradle"),
    join(tools.sdk, "build-tools/35.0.0"),
  ]) {
    const target = path + ".real"
    renameSync(path, target)
    symlinkSync(target, path)
    assert.throws(() => androidBuildBindings(tools, tree, args, env), InputError)
    assert.deepEqual(args, [])
    assert.deepEqual(env, {})
    unlinkSync(path)
    renameSync(target, path)
  }
})

test(
  "only explicit built-in registration offers a phone, using the committed tool pin",
  { skip: linux.skip || gitOnly.skip },
  (t) => {
    const { tree, wrapper, tools } = fixture(t)
    file(join(tree, "pubspec.yaml"), "name: timekeeper\n")
    git(tree, "init", "-q")
    git(tree, "add", ".")
    git(tree, "commit", "-qm", "Pin")
    file(wrapper, "unsafe local change")
    const normal = inspectProject(tree).project
    assert.ok(!normal.android)
    assert.ok(!normal.fixtures?.["android-build.sh"])
    assert.equal(
      normal.profile.checks.some((c) => c.id === "notifications"),
      false,
    )
    const enabled = inspectProject(tree, { android: true }).project
    assert.deepEqual(enabled.android?.tools, tools)
    assert.match(enabled.android!.driver, /^[0-9a-f]{64}$/)
    assert.ok(enabled.fixtures?.["android-build.sh"])
    assert.ok(enabled.profile.controls?.some((c) => c.id === "ignored-pause"))
    assert.ok(!normal.profile.controls?.some((c) => c.id === "ignored-pause"))
    assert.equal(enabled.profile.defaults?.includes("notifications"), false)
    assert.equal(needsPhone(enabled, notificationCheck), true)
    for (const c of normal.profile.checks) assert.equal(needsPhone(enabled, c), false)
    assert.throws(() => requirePhone(normal), /--android/)
    assert.throws(
      () => requirePhone({ ...enabled, android: { ...enabled.android!, driver: "0".repeat(64) } }),
      /driver changed/,
    )
    assert.throws(() => requirePhone(enabled), /emulator\/emulator/)
    const custom = { format: "qa.project/v1", name: "Timekeeper", checks: [notificationCheck] }
    assert.throws(() => inspectProject(tree, { android: true, profile: custom }), /built-in/)
    const fake = inspectProject(tree, { profile: custom }).project
    assert.equal(needsPhone(fake, notificationCheck), false)
    assert.throws(() => orderSchema.parse({ project: "timekeeper", android: true }))
    assert.throws(() => profileSchema.parse({ ...custom, android: enabled.android }))
    assert.throws(() => androidBuildBindings(tools, tree, [], {}), /wrapper/)
  },
)

test("Android separates guest restarts from product failures and keeps crash logs out of proofs", linux, () => {
  const script = String.raw`
import json, runpy, subprocess, tempfile, unittest
from pathlib import Path
driver = runpy.run_path("src/work/android/check.py")
why = driver["restart_reason"]
state = why.__globals__
signal = "Fatal signal 6 (SIGABRT), code -1 in tid 14 (TaskSnapshotPer), pid 756 (system_server)"
trace = "private guest log\nassertion hasReadColorBufferDma\nGoldfishMapper::readFromHost"
crash = signal + "\n" + trace
generic = "Android system services restarted during the check."
original = ["756", "757"]
state["shell"] = lambda *a, **kw: crash
assert "thumbnail" in why(original)
assert why(["100", "757"]) == generic
for log in [signal, trace, signal + "\nFatal signal 11 " + trace,
            crash.replace("hasReadColorBufferDma", ""), crash.replace("readFromHost", "")]:
    state["shell"] = lambda *a, **kw: log
    assert why(original) == generic
def timeout(*args, **kwargs):
    raise subprocess.TimeoutExpired("guest", 5)
state["shell"] = timeout
assert why(original) == generic
with tempfile.TemporaryDirectory() as folder:
    state["PROOFS"] = Path(folder)
    state["shell"] = lambda command, *a, **kw: crash if command == "logcat" else "test image"
    state["posted"] = lambda: True  # unexpected existing timer
    state["snapshot"] = lambda name: None
    for changed in [False, True]:
        pids = iter([original, ["757", "912"] if changed else original])
        state["services"] = lambda: next(pids)
        result = unittest.TestResult()
        driver["Android"]("test_notification_controls").run(result)
        raw = (Path(folder) / "android.json").read_text()
        assert "private guest log" not in raw
        proof = json.loads(raw)
        assert not proof["complete"] and not result.errors
        if changed:
            assert len(result.skipped) == 1 and not result.failures
            assert "thumbnail" in proof["deviceError"]
        else:
            assert not result.skipped and len(result.failures) == 1
            assert "Unexpected existing timer" in result.failures[0][1]
            assert "deviceError" not in proof
`
  const p = spawnSync("python3", ["-B", "-c", script], { cwd: root, encoding: "utf8", timeout: 5000 })
  assert.equal(p.status, 0, p.stderr)
})
