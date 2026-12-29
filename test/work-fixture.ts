import { temp } from "./support.ts"
import { execFileSync, spawnSync } from "node:child_process"
import { mkdtempSync, realpathSync } from "node:fs"
import { join } from "node:path"
import { isolationProbe } from "../src/work/sandbox.ts"

export const directory = () => realpathSync(mkdtempSync(join(temp, "fixture-")))
const hasGit = process.platform !== "win32" && spawnSync("git", ["--version"], { timeout: 2000 }).status === 0
export const gitOnly = { skip: !hasGit && "Needs Git and POSIX file modes" }
// A container may have bubblewrap installed without permitting new namespaces.
const canRun = hasGit && isolationProbe().available
export const linux = {
  skip: !canRun && "Needs Linux with private bubblewrap namespaces and temporary overlays",
  timeout: 30_000,
}

export function git(root: string, ...args: string[]) {
  return execFileSync("git", ["-c", "core.hooksPath=/dev/null", ...args], {
    cwd: root,
    encoding: "utf8",
    timeout: 5000,
    env: {
      PATH: process.env.PATH,
      GIT_CONFIG_NOSYSTEM: "1",
      GIT_CONFIG_GLOBAL: "/dev/null",
      GIT_ALLOW_PROTOCOL: "",
      GIT_AUTHOR_NAME: "Fixture",
      GIT_COMMITTER_NAME: "Fixture",
      GIT_AUTHOR_EMAIL: "qa@example.invalid",
      GIT_COMMITTER_EMAIL: "qa@example.invalid",
    },
  }).trim()
}
