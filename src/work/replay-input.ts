import { writeFileSync } from "node:fs"
import { join } from "node:path"
import { InputError } from "../model.ts"
import { evidence } from "./artifacts.ts"
import { replayJSON, replayLimit, replaySource } from "./replay.ts"
import { work } from "./store.ts"
import type { Attempt, CheckSpec, Work } from "./types.ts"

// Only the installed check chooses the artifact. A linked candidate reuses
// the corresponding original candidate. A confirmation and a reference
// always start from this work's candidate, never the latest attempt.
export function replayInput(w: Work, spec: CheckSpec, kind: Attempt["kind"], dir: string) {
  const name = spec.replayArtifact
  if (!name) return
  const { trial, isolation, control } = w.plan
  const { linked, original, retryTrial, required } = replaySource(
    { trial, isolation, previous: w.previous, calibration: control },
    spec.id,
  )
  if (kind === "candidate" && !linked) return
  const source = kind === "candidate" ? work(linked!) : w
  const plan = source.plan
  const check = plan.checks.find((c) => c.id === spec.id)
  const result = source.results.find((r) => r.id === spec.id)
  if (kind === "candidate") {
    if (
      !source.ended ||
      source.integrity ||
      source.stopped ||
      source.verdict === "cancelled" ||
      source.id !== linked ||
      plan.profile !== w.plan.profile ||
      plan.order.project !== w.plan.order.project ||
      plan.control ||
      plan.isolation ||
      ((trial || control) && plan.source.commit !== w.plan.source.commit) ||
      (retryTrial
        ? !plan.stamp || plan.stamp !== w.plan.stamp || plan.trial?.id !== trial?.id
        : (trial || control) && plan.source.patch) ||
      (control && (control.check !== spec.id || result?.outcome !== "pass")) ||
      (isolation && isolation.check !== spec.id)
    )
      throw new InputError("The linked work cannot supply replay evidence for this check.")
    // A revised assignment or changed-file rule may legitimately add a new
    // check. An unfinished or removed check is never treated as new.
    if (!required && !check && !result && plan.omitted.includes(spec.id)) return
  }
  const first = result?.attempts[0]
  const index = first?.artifacts.findIndex((f) => f.name === name) ?? -1
  const file = first?.artifacts[index]
  if (
    check?.replayArtifact !== name ||
    !first ||
    first.kind !== "candidate" ||
    first.check !== spec.id ||
    !file ||
    file.size > replayLimit ||
    first.replay?.name !== name ||
    first.replay.sha256 !== file.sha256 ||
    (original && file.sha256 !== original.replay)
  )
    throw new InputError("Replay evidence is missing or changed. Start a fresh request.")
  const bytes = evidence(source.id, first, index)
  if (!replayJSON(bytes)) throw new InputError("The replay input is invalid.")
  const path = join(dir, spec.id + "-" + kind + ".json")
  writeFileSync(path, bytes, { mode: 0o400, flag: "wx" })
  return { path, proof: { name, sha256: file.sha256, from: source.id } }
}
