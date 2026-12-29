import { accessSync, constants, lstatSync, readFileSync, readdirSync, realpathSync } from "node:fs"
import { homedir } from "node:os"
import { basename, dirname, isAbsolute, join, resolve } from "node:path"
import { z } from "zod"
import { InputError } from "../model.ts"

const image = "system-images/android-36.1/google_apis_playstore/x86_64"
const absolute = z
  .string()
  .max(4096)
  .regex(/^[^\0\r\n]+$/)
  .refine(isAbsolute)
export const androidToolsSchema = z.strictObject({
  sdk: absolute,
  java: absolute,
  gradle: absolute,
  cache: absolute,
  image: z.literal(image),
})
export type AndroidTools = z.infer<typeof androidToolsSchema>

const platformMetadata = "platform-tools/source.properties"
const sdkParts = [
  "platforms/android-35",
  "platforms/android-36",
  "build-tools/35.0.0",
  "ndk/28.2.13676358",
  "cmake/3.22.1",
]

function entries(path: string) {
  try {
    return readdirSync(path).sort((a, b) => b.localeCompare(a, "en", { numeric: true }))
  } catch {
    return []
  }
}

function regular(path: string, executable = false) {
  try {
    if (realpathSync(path) !== path || !lstatSync(path).isFile()) return false
    accessSync(path, executable ? constants.X_OK : constants.R_OK)
    return true
  } catch {
    return false
  }
}

function directory(path: string) {
  try {
    return path !== "/" && path !== homedir() && realpathSync(path) === path && lstatSync(path).isDirectory()
  } catch {
    return false
  }
}

function wrapper(tree: string | Buffer) {
  const file = typeof tree === "string" && resolve(tree, "android/gradle/wrapper/gradle-wrapper.properties")
  const raw = Buffer.isBuffer(tree)
    ? tree
    : file && regular(file) && lstatSync(file).size <= 64 * 1024
      ? readFileSync(file)
      : undefined
  if (raw && raw.length <= 64 * 1024) {
    const urls = raw
      .toString("utf8")
      .split(/\r?\n/)
      .filter((line) => /^\s*distributionUrl\b/.test(line))
    const match = urls[0]
      ?.trim()
      .match(
        /^distributionUrl\s*=\s*https\\?:\/\/services\.gradle\.org\/distributions\/gradle-(\d+(?:\.\d+){1,2})-(bin|all)\.zip$/,
      )
    if (urls.length === 1 && match) {
      const version = match[1]!
      const folder = "gradle-" + version
      return { folder, dist: folder + "-" + match[2], version }
    }
  }
  throw new InputError("Use a regular Android wrapper properties file with a pinned Gradle distribution.")
}

function jdk21(path: string) {
  const file = join(path, "release")
  return (
    directory(path) &&
    regular(join(path, "bin/java"), true) &&
    regular(join(path, "bin/javac"), true) &&
    regular(file) &&
    lstatSync(file).size <= 64 * 1024 &&
    /^JAVA_VERSION="21(?:[.+-][^"]*)?"$/m.test(readFileSync(file, "utf8"))
  )
}

function distribution(path: string, pin: ReturnType<typeof wrapper>) {
  return (
    directory(path) &&
    basename(path) === pin.folder &&
    basename(dirname(dirname(path))) === pin.dist &&
    regular(join(path, "bin/gradle"), true) &&
    regular(join(path, "lib/gradle-launcher-" + pin.version + ".jar"))
  )
}

function validate(tools: AndroidTools, tree: string | Buffer) {
  if (!androidToolsSchema.safeParse(tools).success) throw new InputError("Invalid Android tool paths.")
  const { sdk, java, gradle, cache } = tools
  if (!jdk21(java)) throw new InputError("A local JDK 21 is required to build Timekeeper.")
  if (!distribution(gradle, wrapper(tree)))
    throw new InputError("The cached Gradle distribution must match this revision’s Android wrapper.")
  if (!directory(sdk) || !regular(join(sdk, platformMetadata)))
    throw new InputError("Set ANDROID_HOME to an Android SDK with platform-tools metadata.")
  for (const part of sdkParts)
    if (!regular(join(sdk, part, "source.properties")))
      throw new InputError("Missing or linked Android SDK package " + part + ".")
  if (
    !regular(join(sdk, "platforms/android-35/android.jar")) ||
    !regular(join(sdk, "platforms/android-36/android.jar")) ||
    !regular(join(sdk, "build-tools/35.0.0/aapt2"), true) ||
    !regular(join(sdk, "build-tools/35.0.0/apksigner"), true) ||
    !regular(join(sdk, "cmake/3.22.1/bin/cmake"), true)
  )
    throw new InputError(
      "Timekeeper needs Android SDK platforms 35 and 36, build-tools 35.0.0 and CMake 3.22.1.",
    )
  if (basename(cache) !== "modules-2" || !directory(cache))
    throw new InputError("Choose a local Gradle modules-2 dependency cache.")
  const parts = ["files-2.1", ...entries(cache).filter((name) => /^metadata-2\.\d+$/.test(name))]
  if (parts.length < 2 || !parts.every((part) => directory(join(cache, part))))
    throw new InputError(
      "Cache the Gradle dependencies and metadata in caches/modules-2 before building offline.",
    )
  return parts
}

// Discover tools without starting Java, Gradle, adb or any part of the project.
export function locateAndroid(tree: string | Buffer): AndroidTools {
  const home = homedir()
  const pin = wrapper(tree)
  const sdk = resolve(process.env.ANDROID_HOME || process.env.ANDROID_SDK_ROOT || join(home, "Android/Sdk"))
  const gradleHome = process.env.GRADLE_USER_HOME || join(home, ".gradle")
  const versions = [join(home, ".sdkman/candidates/java"), "/usr/lib/jvm"]
  const candidates = [
    process.env.JAVA_HOME,
    process.env.JAVA_HOME_21_X64,
    ...versions.flatMap((dir) =>
      entries(dir)
        .filter((v) => v.includes("21"))
        .map((v) => join(dir, v)),
    ),
    "/opt/android-studio/jbr",
  ]
  const java = candidates
    .flatMap((path) => {
      try {
        return path && isAbsolute(path) ? [realpathSync(path)] : []
      } catch {
        return []
      }
    })
    .find(jdk21)
  if (!java) throw new InputError("Set JAVA_HOME to a local JDK 21 for the Android build.")
  const dists = join(gradleHome, "wrapper/dists", pin.dist)
  const gradle = entries(dists)
    .map((id) => join(dists, id, pin.folder))
    .find((path) => distribution(path, pin))
  if (!gradle) throw new InputError("The local Gradle wrapper cache is missing " + pin.dist + ".")
  const tools = { sdk, java, gradle, cache: join(gradleHome, "caches/modules-2"), image } as const
  validate(tools, tree)
  if (!regular(join(sdk, image, "system.img")))
    throw new InputError("The Android 36.1 x86_64 Google Play image is unavailable.")
  return tools
}

// The separate emulator namespace gets the APK only. Never mount the Gradle
// user home, Android user state, adb, a system image or a device in this build.
export function androidBuildBindings(
  tools: AndroidTools,
  tree: string,
  args: string[],
  env: Record<string, string>,
): void {
  const parts = validate(tools, tree)
  args.push("--ro-bind", tools.java, "/jdk", "--ro-bind", tools.gradle, "/gradle")
  for (const part of [platformMetadata, ...sdkParts])
    args.push("--ro-bind", join(tools.sdk, part), "/android/" + part)
  for (const part of parts)
    args.push(
      "--overlay-src",
      join(tools.cache, part),
      "--tmp-overlay",
      "/tmp/gradle-home/caches/modules-2/" + part,
    )
  Object.assign(env, {
    PATH: "/jdk/bin:/gradle/bin:" + (env.PATH ?? "/sdk/bin:/tools:/usr/bin:/bin"),
    JAVA_HOME: "/jdk",
    JAVA_TOOL_OPTIONS:
      "-Duser.home=/tmp/home -Dfile.encoding=UTF-8 -Djava.awt.headless=true -XX:ActiveProcessorCount=4",
    GRADLE_USER_HOME: "/tmp/gradle-home",
    ANDROID_HOME: "/android",
    ANDROID_SDK_ROOT: "/android",
    ANDROID_USER_HOME: "/tmp/home/.android",
  })
}
