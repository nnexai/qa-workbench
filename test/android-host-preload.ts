// Loaded with --import into one CLI subprocess, never into a test runner. It
// reports another computer, then records which processes the CLI starts and
// which Linux facilities it looks at. No emulator, SDK or Mac is involved.
import cp from "node:child_process"
import fs from "node:fs"
import { syncBuiltinESMExports } from "node:module"

const { QA_FAKE_HOST: host, QA_FAKE_PYTHON: python, QA_FAKE_TRACE: trace } = process.env
for (const name of ["QA_FAKE_HOST", "QA_FAKE_PYTHON", "QA_FAKE_TRACE"]) delete process.env[name]
const [platform, arch] = host!.split("/")
Object.defineProperties(process, { platform: { value: platform }, arch: { value: arch } })

const append = fs.appendFileSync
const note = (event: object) => append(trace!, JSON.stringify(event) + "\n")

const { spawnSync, execFileSync } = cp
cp.spawnSync = ((file: string, args: string[], options: cp.SpawnSyncOptions) => {
  note({ file, args, cwd: options.cwd, env: options.env })
  return spawnSync(file, args, options)
}) as typeof spawnSync
cp.execFileSync = ((file: string, args: string[], options: cp.ExecFileSyncOptions) => {
  note({ file, args, cwd: options.cwd, env: options.env })
  return execFileSync(file, args, options)
}) as typeof execFileSync
// Every asynchronous child, including a promisified execFile, starts here.
type Start = { file: string; args: string[]; cwd?: string; envPairs: string[] }
const child = cp.ChildProcess.prototype as unknown as { spawn(options: Start): unknown }
const { spawn } = child
child.spawn = function (options) {
  const { file, args, cwd, envPairs } = options
  const env = Object.fromEntries(envPairs.map((pair) => [pair.slice(0, pair.indexOf("=")), pair.slice(pair.indexOf("=") + 1)]))
  note({ file, args: args.slice(1), cwd, env })
  return spawn.call(this, options)
}

const linuxOnly = /^\/(?:dev\/kvm|usr\/bin\/bwrap|usr\/lib\/jvm|opt\/android-studio|sys\/|proc\/)/
const pythons = ["/opt/homebrew/bin/python3", "/usr/local/bin/python3", "/usr/bin/python3"]
type Lookup = "existsSync" | "accessSync" | "lstatSync" | "statSync" | "readFileSync" | "readdirSync" | "realpathSync"
for (const name of ["existsSync", "accessSync", "lstatSync", "statSync", "readFileSync", "readdirSync", "realpathSync"] satisfies Lookup[]) {
  const original = fs[name] as (...args: unknown[]) => unknown
  const wrapped = (path: unknown, ...rest: unknown[]) => {
    if (linuxOnly.test(String(path))) note({ looked: path })
    // Keep an installed copy of Android Studio on a real Mac out of this fixture.
    if (platform === "darwin" && name === "realpathSync" && String(path).startsWith("/Applications/Android Studio.app/"))
      return original("/nonexistent/Android Studio.app", ...rest)
    // The fixed macOS Python locations are the only paths a fixture cannot
    // place in its own home. The supplied ones stand in for them, in order.
    if (platform === "darwin" && name === "realpathSync" && pythons.includes(String(path)))
      return original(python?.split(":")[pythons.indexOf(String(path))] || "/nonexistent/python3", ...rest)
    return original(path, ...rest)
  }
  Object.assign(fs, { [name]: Object.assign(wrapped, original) })
}
syncBuiltinESMExports()
