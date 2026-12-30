import { register } from "./verify-fixture.ts"
import { gitOnly } from "./work-fixture.ts"
import assert from "node:assert/strict"
import { randomUUID } from "node:crypto"
import { test } from "node:test"
import { planWork } from "../src/work/projects.ts"
import { deleteWork, enqueue, stopWork, workScopes } from "../src/work/store.ts"

test("work scopes are read once, limited to the request and gone with the work", gitOnly, () => {
  register("ledger")
  const queue = (title: string) => {
    const { id } = enqueue(planWork({ project: "ledger", title }))
    stopWork(id)
    return id
  }
  const a = queue("First")
  const b = queue("Second")
  const both = workScopes([a, b, a, randomUUID()])
  assert.deepEqual([...both.keys()].sort(), [a, b].sort())
  assert.deepEqual([both.get(a)!.project, both.get(a)!.trial, both.get(a)!.checks], ["ledger", false, ["persist"]])
  assert.equal(workScopes([a, b]).get(a), both.get(a))

  // Only the last request is kept, and an earlier answer is left alone.
  assert.deepEqual([...workScopes([b]).keys()], [b])
  assert.equal(both.size, 2)
  assert.notEqual(workScopes([a]).get(a), both.get(a))

  deleteWork(a)
  assert.equal(workScopes([a, b]).has(a), false)
  assert.equal(workScopes([]).size, 0)
})
