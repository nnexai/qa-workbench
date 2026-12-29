import { temp } from "./support.ts"
import { directory, git, gitOnly, linux } from "./work-fixture.ts"
import assert from "node:assert/strict"
import { execFile, fork } from "node:child_process"
import { once } from "node:events"
import { chmodSync, existsSync, mkdirSync, writeFileSync } from "node:fs"
import { dirname, join } from "node:path"
import { DatabaseSync } from "node:sqlite"
import { afterEach, test } from "node:test"
import { setTimeout as delay } from "node:timers/promises"
import { promisify } from "node:util"
import { configDir, dataDir, init, root } from "../src/local.ts"
import { attemptFor, auditEvidence, evidence, evidenceDir, workDir } from "../src/work/artifacts.ts"
import { retry, submit, supervise, wait, wake } from "../src/work/dispatch.ts"
import { inspectProject, installProject, planWork } from "../src/work/projects.ts"
import { deleteWork, enqueue, recent, scratch, stopWork, work } from "../src/work/store.ts"
import type { Attempt, Summary, Work } from "../src/work/types.ts"

init()
const env = { HOME: temp, PATH: process.env.PATH, QA_WORKBENCH_HOME: temp }
// Release blocked fixtures if an assertion fails before a gate is answered.
afterEach(async () => {
  for (const item of recent().filter((w) => !w.ended)) {
    try {
      stopWork(item.id)
    } catch (error) {
      if (!work(item.id).ended) throw error
    }
    await wait(item.id, { timeout: 3 })
  }
})

// The gate reports readiness from inside its namespace. The harness answers in
// that attempt's private directory, so no sleeps or shared checkout state decide
// which attempt is interrupted or which one fails.
function fixture(id: string) {
  const dir = directory()
  git(dir, "init", "-q")
  function commit(version: string) {
    writeFileSync(join(dir, "version.txt"), version)
    writeFileSync(
      join(dir, "suite.py"),
      `import os, time, unittest
from pathlib import Path

class Stable(unittest.TestCase):
    def test_feature(self):
        self.assertEqual(Path('version.txt').read_text(), 'base')

class Renamed(unittest.TestCase):
    def test_${version}(self):
        pass

class Gate(unittest.TestCase):
    def test_response(self):
        folder = Path(os.environ['QA_ARTIFACTS'])
        (folder / 'ready.txt').write_text('waiting')
        while not ((folder / 'pass.txt').exists() or (folder / 'fail.txt').exists()):
            time.sleep(.025)
        self.assertTrue((folder / 'pass.txt').exists())
`,
    )
    git(dir, "add", "version.txt", "suite.py")
    git(dir, "commit", "-qm", version)
    return git(dir, "rev-parse", "HEAD")
  }
  const base = commit("base")
  const profile = {
    format: "qa.project/v1",
    name: id,
    checks: [
      {
        id: "record",
        title: "Record the source",
        report: "exit",
        artifacts: ["version.txt"],
        command: ["sh", "-ec", 'cp version.txt "$QA_ARTIFACTS/version.txt"'],
      },
      ...["Stable", "Gate", "Renamed"].map((name) => ({
        id: name.toLowerCase(),
        title: name,
        report: "unittest",
        timeout: 20,
        command: ["python3", "-B", "-m", "unittest", "-v", "suite." + name],
      })),
    ],
  }
  installProject(inspectProject(dir, { id, profile }).project)
  return { base, commit }
}

async function gate(id: string, kind: Attempt["kind"] = "candidate") {
  const folder = join(scratch(id), "gate-" + kind)
  const until = Date.now() + 10000
  while (!existsSync(join(folder, "ready.txt"))) {
    const w = work(id)
    if (w.ended || Date.now() > until) assert.fail("Gate did not start: " + JSON.stringify(w))
    await delay(25)
  }
  return (answer: "pass" | "fail") => writeFileSync(join(folder, answer + ".txt"), answer, { flag: "wx" })
}

function recorded(w: Work) {
  const a = attemptFor(w, "record", "candidate")
  assert.equal(auditEvidence(w).intact, true)
  return evidence(
    w.id,
    a,
    a.artifacts.findIndex((a) => a.name === "version.txt"),
  ).toString()
}

async function completed(id: string) {
  // wait() can wake a stalled queue. Observe passively to prove the worker
  // drains later jobs even if no CLI or dashboard is actively waiting.
  const until = Date.now() + 12000
  let w = work(id)
  while (!w.ended && Date.now() < until) {
    await delay(50)
    w = work(id)
  }
  assert.ok(w.ended, JSON.stringify(w))
  assert.equal(w.current, undefined)
  assert.equal(existsSync(scratch(id)), false)
  return w
}

async function cli(...args: string[]) {
  const { stdout } = await promisify(execFile)(
    process.execPath,
    [join(root, "src/cli.ts"), "work", ...args],
    {
      cwd: temp,
      timeout: 15000,
      env,
    },
  )
  return JSON.parse(stdout)
}

test("delivery keys belong to one project and redelivery cannot reopen cancelled work", gitOnly, () => {
  fixture("one")
  fixture("two")
  const order = { project: "one", key: "shared", checks: ["record"] }
  const first = enqueue(planWork(order))
  const second = enqueue(planWork({ ...order, project: "two" }))
  assert.notEqual(first.id, second.id)
  assert.equal(enqueue(planWork(order)).id, first.id)
  assert.throws(() => enqueue(planWork({ ...order, checks: ["gate"] })), /different work order/)
  stopWork(first.id)
  const redelivered = enqueue(planWork(order))
  assert.equal(redelivered.id, first.id)
  assert.equal(redelivered.verdict, "cancelled")
  assert.equal(work(second.id).verdict, "queued")
  stopWork(second.id)
})

test("wake, stop and removal recover an interrupted last item without a status read", gitOnly, async (t) => {
  const project = "orphan"
  fixture(project)
  async function abandoned() {
    const item = enqueue(planWork({ project, checks: ["record"] }))
    // Let our own child exit after claiming the item, with no following job.
    const { stdout } = await promisify(execFile)(
      process.execPath,
      ["--input-type=module", "-e", 'import { claim } from "./src/work/store.ts"; console.log(claim().id)'],
      { cwd: root, env, timeout: 5000 },
    )
    assert.equal(stdout.trim(), item.id)
    mkdirSync(scratch(item.id), { recursive: true })
    writeFileSync(join(scratch(item.id), "unfinished.txt"), "partial")
    return item.id
  }
  const last = await abandoned()
  // work() and recent() would perform their own recovery and mask a missed wake.
  const db = new DatabaseSync(join(workDir, "queue.sqlite"), { readOnly: true })
  t.after(() => db.close())
  const status = (id: string) => db.prepare("SELECT verdict FROM work WHERE id=?").get(id)?.verdict
  assert.equal(status(last), "running")
  await wake()
  assert.equal(status(last), "inconclusive")
  assert.equal(existsSync(scratch(last)), false)

  const stopped = await abandoned()
  assert.throws(() => stopWork(stopped), /already finished/)
  assert.equal(status(stopped), "inconclusive")
  assert.equal(existsSync(scratch(stopped)), false)

  const removed = await abandoned()
  assert.equal(deleteWork(removed).removed, true)
  assert.equal(status(removed), undefined)
  assert.equal(existsSync(scratch(removed)), false)
  assert.equal(status(last), "inconclusive")
})

test("failed cleanup leaves the receipt available for retry and never removes sibling files", gitOnly, (t) => {
  if (process.getuid?.() === 0) return t.skip("Root can remove files in read-only directories")
  const project = "cleanup"
  fixture(project)
  function cancelled() {
    const { id } = enqueue(planWork({ project, checks: ["record"] }))
    stopWork(id)
    mkdirSync(evidenceDir(id), { recursive: true })
    writeFileSync(join(evidenceDir(id), "proof.txt"), "retained")
    return id
  }
  const id = cancelled()
  const sibling = cancelled()
  mkdirSync(scratch(id), { recursive: true })
  const parent = dirname(scratch(id))
  chmodSync(parent, 0o500)
  try {
    assert.throws(() => deleteWork(id), /retry removal/)
    assert.equal(work(id).verdict, "cancelled")
    assert.ok(existsSync(join(evidenceDir(id), "proof.txt")))
  } finally {
    chmodSync(parent, 0o700)
  }
  assert.equal(deleteWork(id).removed, true)
  assert.throws(() => work(id), /not found/)
  assert.equal(existsSync(scratch(id)), false)
  assert.equal(existsSync(evidenceDir(id)), false)
  assert.equal(work(sibling).verdict, "cancelled")
  assert.ok(existsSync(join(evidenceDir(sibling), "proof.txt")))
})

test(
  "a killed worker preserves completed evidence and wake recovers the queue without repeating work",
  linux,
  async (t) => {
    const project = "interrupted"
    fixture(project)
    const first = enqueue(planWork({ project, checks: ["record", "gate"] }))
    const next = enqueue(planWork({ project, checks: ["record"] }))
    // Kill only our own ChildProcess, never a PID read from the queue.
    const child = fork(join(root, "src/work/worker.ts"), [], {
      cwd: root,
      execArgv: [],
      stdio: ["ignore", "ignore", "inherit", "ipc"],
      env: { ...env, QA_PARENT_CONFIG: configDir, QA_PARENT_DATA: dataDir },
    })
    const exited = once(child, "exit")
    t.after(async () => {
      if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL")
      await exited
    })
    await gate(first.id)
    const before = work(first.id)
    assert.equal(before.verdict, "running")
    assert.deepEqual(
      before.results.map((r) => [r.id, r.outcome]),
      [["record", "pass"]],
    )
    assert.equal(work(next.id).verdict, "queued")
    assert.ok(child.kill("SIGKILL"))
    assert.deepEqual(await exited, [null, "SIGKILL"])

    // No read of the dead owner's receipt or wait() call should be needed to resume.
    await wake()
    const recovered = work(first.id)
    assert.equal(recovered.verdict, "inconclusive")
    assert.ok(recovered.ended)
    assert.equal(recovered.current, undefined)
    assert.match(recovered.error!, /worker stopped/i)
    assert.deepEqual(recovered.results, before.results)
    assert.equal(recorded(recovered), "base")
    assert.equal(existsSync(scratch(first.id)), false)
    assert.notEqual(work(next.id).verdict, "queued")
    assert.equal((await completed(next.id)).verdict, "pass")
    assert.deepEqual(
      recent(project).map((w) => w.id),
      [next.id, first.id],
    )
  },
)

test("concurrent delivery and wakeups drain once in FIFO order using each pinned commit", linux, async () => {
  const project = "delivery"
  const { base, commit } = fixture(project)
  const order = { project, key: "first", checks: ["record", "gate"] }
  const first = enqueue(planWork(order))
  const current = commit("updated")
  assert.equal(enqueue(planWork(order)).id, first.id)
  const second = enqueue(planWork({ project, key: "second", checks: ["record"] }))
  const list: Summary[] = await cli("list", "--project", project)
  assert.deepEqual(
    list.map((w) => [w.id, w.verdict, w.commit]),
    [
      [second.id, "queued", current],
      [first.id, "queued", base],
    ],
  )
  const send = (): Promise<Summary> => cli("submit", project, "--key", "third", "--checks", "record")
  const [third, duplicate] = await Promise.all([send(), send(), wake(), wake()])
  assert.equal(duplicate.id, third.id)
  const release = await gate(first.id)
  assert.deepEqual(
    recent(project).map((w) => [w.id, w.verdict]),
    [
      [third.id, "queued"],
      [second.id, "queued"],
      [first.id, "running"],
    ],
  )
  release("pass")
  const c = await completed(third.id)
  const a = work(first.id),
    b = work(second.id)
  assert.deepEqual([a.verdict, b.verdict, c.verdict], ["pass", "pass", "pass"])
  assert.ok(a.ended! <= b.started! && b.ended! <= c.started!)
  assert.deepEqual([recorded(a), recorded(b), recorded(c)], ["base", "updated", "updated"])
  assert.equal((await submit(order)).id, first.id)
  assert.equal(recent(project).length, 3)
})

test(
  "confirmation distinguishes repeated failures from changing results and incomparable suites",
  linux,
  async () => {
    const project = "comparison"
    const { base, commit } = fixture(project)
    commit("updated")
    const stable = await completed((await submit({ project, against: base, checks: ["stable"] })).id)
    assert.equal(stable.verdict, "fail")
    assert.equal(stable.results[0]!.confirmation, "reproduced")
    assert.equal(stable.results[0]!.comparison, "regression")
    assert.equal(auditEvidence(stable).intact, true)

    const w = await submit({ project, against: base, checks: ["gate"] })
    const release = await gate(w.id)
    release("fail")
    const retry = await gate(w.id, "confirmation")
    retry("pass")
    const reference = await gate(w.id, "reference")
    reference("pass")
    const done = await completed(w.id)
    assert.equal(done.verdict, "fail")
    const changed = done.results[0]!
    assert.equal(changed.outcome, "fail")
    assert.equal(changed.confirmation, "changed")
    assert.equal(changed.comparison, "uncertain")
    assert.deepEqual(
      changed.attempts.map((a) => [a.kind, a.outcome]),
      [
        ["candidate", "fail"],
        ["confirmation", "pass"],
        ["reference", "pass"],
      ],
    )
    assert.equal(auditEvidence(done).intact, true)

    const renamed = await completed((await submit({ project, against: base, checks: ["renamed"] })).id)
    assert.equal(renamed.verdict, "review")
    assert.equal(renamed.results[0]!.comparison, "uncertain")
    assert.deepEqual(
      renamed.results[0]!.attempts.map((a) => a.outcome),
      ["pass", "pass"],
    )
  },
)

test(
  "stopping queued and running work retires both and releases the worker for the next order",
  linux,
  async () => {
    const project = "cancel"
    fixture(project)
    const running = await submit({ project, checks: ["record", "gate"] })
    await gate(running.id)
    const queued = enqueue(planWork({ project, checks: ["gate"] }))
    const following = enqueue(planWork({ project, checks: ["record"] }))
    assert.equal(stopWork(queued.id).verdict, "cancelled")
    assert.equal(stopWork(running.id).stopped, true)
    const stopped = await completed(running.id)
    assert.equal(stopped.verdict, "cancelled")
    assert.equal(recorded(stopped), "base")
    assert.equal(attemptFor(stopped, "gate", "candidate").outcome, "inconclusive")
    assert.equal((await completed(following.id)).verdict, "pass")
    const skipped = await completed(queued.id)
    assert.equal(skipped.verdict, "cancelled")
    assert.equal(skipped.started, undefined)
    assert.deepEqual(skipped.results, [])
    assert.throws(() => stopWork(stopped.id), /already finished/)
  },
)

test("the order budget interrupts a longer check and leaves remaining work unverified", linux, async () => {
  const project = "budget"
  fixture(project)
  const w = await submit({ project, checks: ["gate", "renamed"], budget: 1 })
  const done = await completed(w.id)
  assert.equal(done.verdict, "inconclusive")
  assert.deepEqual(
    done.plan.checks.map((c) => c.id),
    ["gate", "renamed"],
  )
  assert.deepEqual(
    done.results.map((r) => r.id),
    ["gate"],
  )
  assert.equal(done.results[0]!.attempts.length, 1)
  assert.match(done.results[0]!.reason, /time budget/)
  assert.equal(done.stopped, undefined)
})

test("a foreground stop survives a queue writer lock while a fast worker starts", linux, async () => {
  const project = "busy-stop"
  fixture(project)
  const item = enqueue(planWork({ project, checks: ["record"] }))
  const before = new Set(process.listeners("SIGTERM"))
  const lock = new DatabaseSync(join(workDir, "queue.sqlite"))
  try {
    // Both the worker's claim and the stop need a write lock. Release it just
    // after the first stop times out, before the fast check can finish.
    lock.exec("BEGIN IMMEDIATE")
    const waiting = wait(item.id, { stopOnSignal: true, timeout: 10 })
    // Invoke only this waiter's handler. No process receives an OS signal.
    const interrupt = process.listeners("SIGTERM").find((handler) => !before.has(handler))
    assert.ok(interrupt)
    interrupt("SIGTERM")
    lock.exec("ROLLBACK")
    const done = await waiting
    assert.equal(done.verdict, "cancelled")
    assert.equal(done.stopped, true)
    assert.equal(existsSync(scratch(item.id)), false)
    assert.deepEqual(process.listeners("SIGTERM"), [...before])
  } finally {
    lock.close()
  }
})

test(
  "the open server resumes outstanding deliveries and latest refers to the original item",
  linux,
  async (t) => {
    const project = "oversee"
    fixture(project)
    // Start with an idle queue. This delivery deliberately arrives without
    // an explicit wake, like an interrupted client after a committed enqueue.
    t.after(supervise())
    const first = enqueue(planWork({ project, checks: ["record"] }))
    const done = await completed(first.id)
    assert.equal(recorded(done), "base")
    const followup = await retry("latest", undefined, undefined, true)
    assert.equal(followup.previous, first.id)
    assert.equal(followup.verdict, "pass")
    const running = await submit({ project, checks: ["gate"] })
    const release = await gate(running.id)
    const waiting = wait("latest")
    const last = enqueue(planWork({ project, checks: ["record"] }))
    release("pass")
    assert.equal((await waiting).id, running.id)
    assert.equal((await completed(last.id)).verdict, "pass")
  },
)
