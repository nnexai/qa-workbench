import "./support.ts"
import { directory, git } from "./work-fixture.ts"
import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { writeFileSync } from "node:fs"
import { join } from "node:path"
import { editCollection } from "../src/collections.ts"
import { init, root } from "../src/local.ts"
import { unzipSync } from "fflate"
import { pack } from "../src/proof-zip.ts"
import { hash, inspectProject, installProject } from "../src/work/projects.ts"

init()
export function register(id: string, value = "yes", wait = 0) {
  const dir = directory()
  git(dir, "init", "-q")
  writeFileSync(
    join(dir, "probe.mjs"),
    [
      'import {test} from "node:test"',
      'import assert from "node:assert/strict"',
      'import {readFileSync,writeFileSync} from "node:fs"',
      'test("The reviewer <can> save", async () => {',
      " await new Promise(resolve => setTimeout(resolve, " + wait + "))",
      ' const value = readFileSync("input","utf8").trim()',
      ' writeFileSync("/proofs/result.json",JSON.stringify({value}))',
      ' assert.equal(value,"yes","Private diagnostic canary")',
      "})",
    ].join("\n"),
  )
  function commit(value: string) {
    writeFileSync(join(dir, "input"), value + "\n")
    git(dir, "add", ".")
    git(dir, "commit", "-qm", "update " + value)
    return git(dir, "rev-parse", "HEAD")
  }
  const base = commit(value)
  const profile = {
    format: "qa.project/v1",
    name: "Review " + id,
    defaults: ["persist"],
    checks: [
      {
        id: "persist",
        title: "A reviewer can save",
        report: "tap",
        command: ["node", "--test", "--test-reporter=tap", "probe.mjs"],
        artifacts: ["result.json"],
      },
      { id: "file", title: "A file exists", report: "exit", command: ["test", "-f", "input"] },
    ],
  }
  installProject(inspectProject(dir, { profile, id }).project)
  return { base, commit, dir }
}
export function cli(args: string[], status = 0, cwd = root, input = "") {
  const child = spawnSync(process.execPath, [join(root, "src/cli.ts"), "verify", ...args, "--json"], {
    cwd,
    encoding: "utf8",
    timeout: 30000,
    input,
  })
  assert.equal(child.status, status, child.stderr + child.stdout.slice(0, 800))
  return JSON.parse(child.stdout)
}

export const setup = (id: string) =>
  editCollection({ op: "create", id, title: "Release " + id, description: "Private team note" })

export function update(buffer: Buffer, path: string, edit: (v: any) => void) {
  const files = unzipSync(buffer)
  const change = (at: string, fn: (v: any) => void) => {
    const raw = JSON.parse(Buffer.from(files[at]!).toString())
    fn(raw)
    files[at] = Buffer.from(JSON.stringify(raw))
  }
  change(path, edit)
  const folder = path.substring(0, path.lastIndexOf("/") + 1)
  for (const dir of folder ? [folder, ""] : [""]) {
    const name = dir + "manifest.json"
    change(name, (v) => {
      for (const file of v.files) {
        const value = files[dir + file.path]!
        file.size = value.length
        file.sha256 = hash(Buffer.from(value))
      }
    })
  }
  return pack(files)
}
