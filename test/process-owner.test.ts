import { test } from "node:test"
import assert from "node:assert/strict"
import { spawn } from "node:child_process"
import { once } from "node:events"
import { existsSync, readFileSync } from "node:fs"
import { setTimeout as wait } from "node:timers/promises"
import { darwinOwner, parsePs } from "../src/darwin-owner.ts"
import { identity, live } from "../src/process-owner.ts"

const boot = "0A1B2C3D-0000-4000-8000-00000000ABCD"
const started = "Wed Dec 30 10:11:12 2026"
const start = String(Date.UTC(2026, 11, 30, 10, 11, 12) / 1000)
const full = (pid: number, at = start) => [pid, at, boot.toLowerCase()].join("/")
const failure = (code: string) => Object.assign(new Error(code), { code })

// A Mac with a few processes. Nothing here starts or signals a real one.
function fakeMac(self = 10) {
  const state = {
    rows: new Map([[10, "Ss " + started], [20, "S+ " + started]]),
    boot: boot as string | undefined, broken: 0, denied: false, clock: 0, calls: [] as string[],
  }
  const owner = darwinOwner({
    self,
    now: () => state.clock,
    signal: (pid) => {
      if (!state.rows.has(pid)) throw failure("ESRCH")
      if (state.denied) throw failure("EPERM")
    },
    run: (file, args) => {
      state.calls.push(file)
      if (file === "/usr/sbin/sysctl") {
        assert.deepEqual(args, ["-n", "kern.bootsessionuuid"])
        if (!state.boot) throw failure("EPERM")
        return state.boot + "\n"
      }
      assert.equal(file, "/bin/ps")
      if (state.broken-- > 0) throw failure("ETIMEDOUT")
      const pid = Number(args.at(-1))
      return "  " + pid + " " + state.rows.get(pid) + "    \n"
    },
  })
  const check = (id: string) => owner.live(id, Number(id.split("/")[0]))
  return { state, identity: owner.identity, live: check }
}

test("a ps row gives a start time only when all of it is understood", () => {
  assert.equal(parsePs("   20 Ss   " + started + "    \n", 20), start)
  assert.equal(parsePs("20 S+ Sat Jan  2 00:00:00 2027\n", 20), String(Date.UTC(2027, 0, 2) / 1000))
  for (const row of ["20 Z    " + started, "20 Z+", "20 Z -"]) assert.equal(parsePs(row, 20), "zombie")
  for (const row of [
    "", "\n", "21 S " + started, "20 S", "20 S -", "20 S Wed 30 Dec 10:11:12 2026", "20 S Mit Dez 30 10:11:12 2026",
    "20 S Wed Feb 30 10:11:12 2026", "20 S Wed Dec 30 25:11:12 2026", "20 S Thu Jan  1 00:00:00 1970",
    "20 S " + started + "\n20 S " + started, "ps: illegal option",
  ]) assert.equal(parsePs(row, 20), undefined, row)
})

test("a Mac identity survives being part of a file name", () => {
  const mac = fakeMac()
  assert.equal(mac.identity(20), full(20))
  assert.match(mac.identity(10), /^\d+\/\d+\/[0-9a-f-]{36}$/)
  assert(mac.identity(10).length <= 128)
  assert.equal(mac.identity(10).replaceAll("/", "_").split("_").join("/"), mac.identity(10))
})

test("a process keeps one identity and asks for it once", () => {
  const mac = fakeMac()
  mac.state.broken = 1
  assert.equal(mac.identity(10), full(10))
  const asked = mac.state.calls.length
  mac.state.broken = 100
  for (let i = 0; i < 50; i++) assert(mac.identity(10) === full(10) && mac.live(full(10)))
  assert.equal(mac.state.calls.length, asked)

  // A fallback also stays, so the process can still finish its own records.
  const limited = fakeMac()
  limited.state.broken = 2
  assert.equal(limited.identity(10), "10")
  assert.equal(limited.identity(10), "10")
  assert(limited.live("10"))
  assert(limited.live(full(10)))
})

test("a reused PID, an earlier boot, a zombie and an exit release an owner", () => {
  const mac = fakeMac()
  assert(mac.live(full(20)))
  assert(!mac.live(full(20, "1700000000")))
  assert(!mac.live(full(10, "1700000000")))
  const asked = mac.state.calls.length
  assert(!mac.live("20/" + start + "/ffffffff-0000-4000-8000-000000000000"))
  assert.equal(mac.state.calls.length, asked)
  mac.state.rows.set(20, "Z+")
  mac.state.clock = 5000
  assert(!mac.live(full(20)))
  assert(!mac.live("20"))
  assert.equal(mac.identity(20), "")
  mac.state.rows.delete(20)
  assert(!mac.live(full(20)))
  assert(!mac.live("20"))
})

test("a living PID that cannot be checked keeps its owner", () => {
  const mac = fakeMac()
  for (const broken of ["S garbled", ""]) {
    mac.state.rows.set(20, broken)
    assert(mac.live(full(20)))
    assert(mac.live(full(20, "1700000000")))
    assert.equal(mac.identity(20), "20")
    mac.state.clock += 5000
  }
  mac.state.rows.set(20, "S " + started)
  mac.state.broken = 1
  assert(mac.live(full(20, "1700000000")))
  // The next check that works still notices the reuse.
  mac.state.clock += 5000
  assert(!mac.live(full(20, "1700000000")))
  // Older records have only a PID. Newer formats are not understood either.
  assert(mac.live("20"))
  assert(mac.live("20/next"))
})

test("another user's process and a missing boot session use the start time", () => {
  const mac = fakeMac()
  mac.state.denied = true
  assert(mac.live(full(20)))
  assert(!mac.live(full(20, "1700000000")))

  const old = fakeMac()
  old.state.boot = undefined
  assert.equal(old.identity(10), "10/" + start)
  assert(old.live("10/" + start))
  assert(old.live(full(20)))
  assert(!old.live(full(20, "1700000000")))
  assert(mac.live("20/" + start))
  assert.equal(old.state.calls.filter((c) => c.endsWith("sysctl")).length, 1)
})

test("repeated checks share one result without hiding an exit or a new owner", () => {
  const mac = fakeMac()
  const checks = () => mac.state.calls.filter((c) => c === "/bin/ps").length
  for (let i = 0; i < 50; i++) assert(mac.live(full(20)))
  assert.equal(checks(), 1)
  mac.state.rows.delete(20)
  assert(!mac.live(full(20)))
  assert.equal(checks(), 1)
  mac.state.rows.set(20, "S Wed Dec 30 10:11:14 2026")
  assert(mac.live(full(20, String(Number(start) + 2))))
  assert(!mac.live(full(20)))
})

test("this process and its children are identified on this system", async (t) => {
  const mine = identity(process.pid)
  assert.equal(identity(process.pid), mine)
  assert(live(mine))
  for (const id of ["", "0", "-1", "x/1"]) assert(!live(id))
  if (process.platform === "linux") {
    const stat = readFileSync("/proc/self/stat", "utf8")
    const ticks = stat.slice(stat.lastIndexOf(")") + 2).split(" ")[19]
    assert.equal(mine, [process.pid, ticks, readFileSync("/proc/sys/kernel/random/boot_id", "utf8").trim()].join("/"))
    assert(!live(String(process.pid)))
  } else if (process.platform === "darwin") {
    assert.match(mine, /^\d+\/\d+\/[0-9a-f-]{36}$/)
    assert(live(String(process.pid)))
  } else return
  assert(!live([process.pid, "1", mine.split("/")[2]].join("/")))

  // The shell becomes a sleep that never collects its own finished child.
  const child = spawn("/bin/sh", ["-c", "sleep 0 & echo $!; exec sleep 30"], { stdio: ["ignore", "pipe", "ignore"] })
  t.after(() => child.kill("SIGKILL"))
  const zombie = Number(String((await once(child.stdout, "data"))[0]))
  for (let i = 0; i < 100 && identity(zombie); i++) await wait(50)
  assert.equal(identity(zombie), "")
  assert(!live(zombie + "/1/gone"))
  const other = identity(child.pid!)
  assert(live(other))
  child.kill("SIGKILL")
  await once(child, "exit")
  assert(!live(other))
})

test("the real ps accepts the request and prints the expected date", { skip: !existsSync("/bin/ps") }, () => {
  // procps shares these options. It derives the start, so allow some drift.
  const at = Number(darwinOwner().identity(process.pid).split("/")[1])
  assert(Math.abs(at - (Date.now() / 1000 - process.uptime())) < 5, String(at))
})
