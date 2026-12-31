import { spawn } from "node:child_process"
import { createHash } from "node:crypto"
import { lstatSync, mkdirSync, mkdtempSync, realpathSync, renameSync, rmSync } from "node:fs"
import { open } from "node:fs/promises"
import { dirname, join, sep } from "node:path"
import { InputError } from "../model.ts"
import { regular } from "./emulator/files.ts"
import type { EmulatorId } from "./emulator/profile.ts"

export type Component = "tools" | "java" | "python" | "flutterEmulator"
type Product = { url: string; sha256: string; files: string[] }

const names = { tools: "Android command-line tools", java: "Java 21", python: "Python", flutterEmulator: "Android Emulator for Flutter" }
const google = "https://dl.google.com/android/repository/commandlinetools-"
const temurin = "https://github.com/adoptium/temurin21-binaries/releases/download/jdk-21.0.13.1%2B2/OpenJDK21U-jdk_"
const managers = ["bin/sdkmanager", "bin/avdmanager"]
// A new version always needs a new digest here. Nothing else selects a download.
const products: Record<EmulatorId, Partial<Record<Component, Product>>> = {
  "macos-hvf": {
    tools: {
      url: google + "mac_arm64-17093898_latest.zip",
      sha256: "ad8b5eb52d4c3138caa7cc23533d6ac2fb2768276c4c2ccf903965e89a39bb9a", files: managers,
    },
    java: {
      url: temurin + "aarch64_mac_hotspot_21.0.13.1_2.tar.gz",
      sha256: "48067f2b7c958ed104a9d8a5749be7d25220b0a356b4d2d1bcfaab3e16ad0b14", files: ["Contents/Home/bin/java"],
    },
    python: {
      url: "https://github.com/astral-sh/python-build-standalone/releases/download/20261215/cpython-3.13.18%2B20261215-aarch64-apple-darwin-install_only_stripped.tar.gz",
      sha256: "d48c41b0e03bb060c3a87e18b00e4b1947671fb0286fa6c9066e1637f40c82c8", files: ["bin/python3"],
    },
  },
  "linux-kvm": {
    // Google's emulator archive, 36.5.11 stable. This is a separate runtime
    // for the same SDK image, never an update to a user's emulator folder.
    flutterEmulator: {
      url: "https://dl.google.com/android/repository/emulator-linux_x64-15261927.zip",
      sha256: "faec087d7c23d5b7dee18b505f59e0f4e3dc23dfba4c7eb3551e79ade0bb2406",
      files: ["emulator/emulator", "emulator/qemu/linux-x86_64/qemu-system-x86_64-headless"],
    },
    tools: {
      url: google + "linux-17093898_latest.zip",
      sha256: "c71a5ad028f8cd0ed744b0876beb0007f93d082a7ba3e215685bb2b6420da9d3", files: managers,
    },
    java: {
      url: temurin + "x64_linux_hotspot_21.0.13.1_2.tar.gz",
      sha256: "bb8a93f9ae6e7a693b2b721e85dbeff26ae1a77447985a8d7afcdd9c7cf6222e", files: ["bin/java"],
    },
  },
}
const maxBytes = 512 * 1024 * 1024
const downloadLimit = 30 * 60_000
const unpackLimit = 5 * 60_000

// GitHub redirects a release to its file storage. Check every address before
// it is requested, because fetch itself would also follow a redirect to HTTP.
async function request(url: string, signal: AbortSignal, redirects = 5): Promise<Response> {
  if (new URL(url).protocol !== "https:") throw new InputError("The download was redirected to an address without HTTPS. This component was not installed.")
  const response = await fetch(url, {
    credentials: "omit", redirect: "manual", cache: "no-store", signal, headers: { "accept-encoding": "identity" },
  })
  if (response.status === 200) return response
  await response.body?.cancel()
  const next = response.headers.get("location")
  if (response.status > 300 && response.status < 400 && next && redirects)
    return request(new URL(next, url).href, signal, redirects - 1)
  throw new InputError("The download server answered with HTTP " + response.status + ". This component was not installed. Try again later.")
}

async function download({ url, sha256 }: Product, file: string, signal: AbortSignal) {
  const limit = AbortSignal.timeout(downloadLimit)
  const tooLarge = "The download is larger than expected. This component was not installed."
  const hash = createHash("sha256")
  try {
    const { body, headers } = await request(url, AbortSignal.any([signal, limit]))
    if (Number(headers.get("content-length")) > maxBytes) {
      await body?.cancel()
      throw new InputError(tooLarge)
    }
    const out = await open(file, "wx", 0o600)
    try {
      let size = 0
      for await (const chunk of body ?? []) {
        size += chunk.length
        if (size > maxBytes) throw new InputError(tooLarge)
        hash.update(chunk)
        await out.writeFile(chunk)
      }
    } finally {
      await out.close()
    }
  } catch (e) {
    if (e instanceof InputError) throw e
    throw new InputError(limit.aborted
      ? "The download took too long. This component was not installed. Try again on a faster connection."
      : "The download failed. This component was not installed. Check the internet connection and disk space, then try again.")
  }
  if (hash.digest("hex") !== sha256)
    throw new InputError("The download does not match its pinned SHA-256. This component was not installed. Try again, and do not use this file if it repeats.")
}

// Settle only after the tool has exited, so that it cannot write into a folder
// that is being removed. GNU tar finds gzip through PATH.
function unpack(zip: boolean, cwd: string, signal: AbortSignal) {
  const [file, args] = zip
    ? ["/usr/bin/unzip", ["-q", "archive", "-d", "files"]] as const
    : ["/usr/bin/tar", ["--no-same-owner", "--strip-components=1", "-xzf", "archive", "-C", "files"]] as const
  return new Promise<void>((done, reject) => {
    const fail = () => reject(new InputError("The download could not be unpacked with " + file + ". This component was not installed. Check that it is installed and that the disk has space."))
    const child = spawn(file, args, {
      cwd, env: { PATH: "/usr/bin:/bin", LC_ALL: "en_US.UTF-8" }, stdio: "ignore",
      signal, timeout: unpackLimit, killSignal: "SIGKILL",
    })
    child.once("close", (code) => code === 0 ? done() : fail())
    child.on("error", () => { if (!child.pid) fail() })
  })
}

// Python's launcher is a link, which may only lead to a file of its own package.
function contains(root: string, file: string) {
  try {
    const base = realpathSync(root)
    const path = realpathSync(join(base, file))
    return path.startsWith(base + sep) && regular(path, true)
  } catch {
    return false
  }
}

/** Install one pinned tool as a new folder. The caller owns the private parent of target. */
export async function bootstrap(host: EmulatorId, part: Component, target: string, signal: AbortSignal): Promise<void> {
  const product = products[host][part]
  if (!product) throw new InputError("There is no " + names[part] + " download for this computer. Use the system installation.")
  // Renaming a folder would silently replace an empty one.
  const refuseExisting = () => {
    if (lstatSync(target, { throwIfNoEntry: false })) throw new InputError("The folder for " + names[part] + " already exists. It was not changed. Choose a new folder.")
  }
  let temp: string | undefined
  try {
    signal.throwIfAborted()
    refuseExisting()
    temp = mkdtempSync(join(dirname(target), ".bootstrap-"))
    const files = join(temp, "files")
    mkdirSync(files, { mode: 0o700 })
    await download(product, join(temp, "archive"), signal)
    signal.throwIfAborted()
    await unpack(part === "tools" || part === "flutterEmulator", temp, signal)
    const root = part === "tools" ? join(files, "cmdline-tools") : files
    if (!product.files.every((file) => contains(root, file)))
      throw new InputError("The " + names[part] + " download lacks an expected program. This component was not installed.")
    signal.throwIfAborted()
    refuseExisting()
    renameSync(root, target)
  } catch (e) {
    if (signal.aborted) throw new InputError("The installation of " + names[part] + " was cancelled. This component was not installed.")
    if (e instanceof InputError) throw e
    throw new InputError(names[part] + " could not be installed. Check the permissions and disk space of the setup folder.")
  } finally {
    if (temp) rmSync(temp, { recursive: true, force: true })
  }
}
