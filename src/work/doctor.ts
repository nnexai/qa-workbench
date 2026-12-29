import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { explain, key } from "../model.ts"
import { materialize, source } from "./git.ts"
import { fingerprint, project, projectList } from "./projects.ts"
import { checkBindings, isolationProbe } from "./sandbox.ts"

function inspect(id: string) {
  const folder = mkdtempSync(join(tmpdir(), "qa-check-"))
  try {
    const p = project(id)
    const snapshot = source(p.root, p.ref)
    const tree = join(folder, snapshot.commit)
    materialize(p.root, snapshot.commit, tree)
    const checks = p.profile.checks.map((check) => {
      try {
        checkBindings(p, check, tree)
        return { id: check.id, available: true }
      } catch (e) {
        return { id: check.id, available: false, issue: explain(e) }
      }
    })
    return { id, available: checks.every((c) => c.available), profile: fingerprint(p), snapshot, checks }
  } catch (e) {
    return { id, available: false, issue: explain(e) }
  } finally {
    rmSync(folder, { force: true, recursive: true })
  }
}

export function projectDoctor(id?: string) {
  const isolation = isolationProbe()
  const found = projectList()
  const selection = id ? [key.parse(id)] : [...found.projects.map((p) => p.id), ...found.unavailable]
  const projects = isolation.available ? selection.map(inspect) : []
  return {
    format: "qa.project.setup/v1",
    available: isolation.available && projects.every((p) => p.available),
    isolation,
    projects,
    scope: "Local Git trees, tool and dependency bindings. No project commands executed.",
  }
}
