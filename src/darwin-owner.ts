import { execFileSync } from "node:child_process"

// Fixed system tools and nothing inherited, so neither PATH nor the user's
// locale, time zone or PS_FORMAT can change what an identity looks like.
// Callers can hold a SQLite write lock. Stay well below its 5s busy timeout.
function command(file: string, args: string[]) {
  return execFileSync(file, args, {
    cwd: "/", env: { LC_ALL: "C", TZ: "UTC0" }, encoding: "utf8", timeout: 1000, killSignal: "SIGKILL",
    maxBuffer: 4096, stdio: ["ignore", "pipe", "ignore"],
  })
}

const months = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"]
const uuid = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/
const verifiedFor = 5000

// One "pid stat lstart" row. Returns the start in epoch seconds, "zombie", or
// undefined for anything else. An unreadable row never proves an exit.
export function parsePs(text: string, pid: number) {
  const row = /^(\d+)\s+([A-Z]\S*)(?:\s+(.*))?$/.exec(text.trim())
  if (!row || Number(row[1]) !== pid) return
  if (row[2]!.startsWith("Z")) return "zombie"
  const date = /^[A-Z][a-z]{2} ([A-Z][a-z]{2}) +(\d{1,2}) (\d\d):(\d\d):(\d\d) (\d{4})$/.exec(row[3] ?? "")
  if (!date) return
  const month = months.indexOf(date[1]!)
  const [day, hour, minute, second, year] = date.slice(2).map(Number) as [number, number, number, number, number]
  const time = new Date(Date.UTC(year, month, day, hour, minute, second))
  if (month < 0 || time.getTime() <= 0 || time.getUTCDate() !== day || hour > 23 || minute > 59 || second > 59) return
  return String(time.getTime() / 1000)
}

// Identities are pid/start/boot, pid/start without a boot session, or the PID
// alone. The parts have no underscore: file names use one in place of "/".
export function darwinOwner({
  run = command, self = process.pid, now = () => performance.now(),
  signal = (pid: number): unknown => process.kill(pid, 0),
} = {}) {
  let session: { id?: string } | undefined
  let own: string | undefined
  const verified = new Map<string, number>()

  // Asked once. Without it the start time alone still tells processes apart.
  function boot() {
    if (!session) {
      session = {}
      try {
        const id = run("/usr/sbin/sysctl", ["-n", "kern.bootsessionuuid"]).trim().toLowerCase()
        if (uuid.test(id)) session.id = id
      } catch { /* Unavailable. */ }
    }
    return session.id
  }
  function probe(pid: number) {
    try {
      return parsePs(run("/bin/ps", ["-o", "pid=", "-o", "stat=", "-o", "lstart=", "-p", String(pid)]), pid)
    } catch {
      // Denied, timed out, or gone since the signal. The next check sees an exit.
      return
    }
  }
  function encode(pid: number, start: string | undefined) {
    if (start === "zombie") return ""
    return [pid, ...(start ? [start, boot()] : [])].filter((part) => part !== undefined).join("/")
  }
  function identity(pid: number) {
    if (pid !== self) return encode(pid, probe(pid))
    // Owners compare this for equality. Even a fallback must stay the same
    // for the rest of the process.
    return own ??= encode(pid, probe(pid) ?? probe(pid))
  }
  // Only a missing process, a zombie or a known difference releases an owner.
  function check(owner: string, pid: number) {
    try {
      signal(pid)
    } catch (e) {
      // Another user's process can still be identified below.
      if ((e as NodeJS.ErrnoException).code === "ESRCH") return false
    }
    if (pid === self && owner === own) return true
    // Only successes are remembered. A new process can reuse the PID of a dead one.
    if (now() < (verified.get(owner) ?? -Infinity)) return true
    const [, start = "", session = ""] = owner.split("/")
    if (uuid.test(session) && session !== (boot() ?? session)) return false
    const current = pid === self ? identity(pid).split("/")[1] : probe(pid)
    if (current === "zombie") return false
    return !current || !/^\d+$/.test(start) || start === current
  }
  function live(owner: string, pid: number) {
    const alive = check(owner, pid)
    if (!alive) verified.delete(owner)
    else if (pid !== self && !(now() < (verified.get(owner) ?? -Infinity))) {
      if (verified.size >= 64) verified.clear()
      verified.set(owner, now() + verifiedFor)
    }
    return alive
  }
  return { identity, live }
}
