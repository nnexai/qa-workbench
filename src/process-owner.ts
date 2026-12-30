import { readFileSync } from "node:fs"

// Include the boot and start ticks on Linux. A recycled PID isn't the owner.
export function identity(pid: number) {
  try {
    const stat = readFileSync("/proc/" + pid + "/stat", "utf8")
    const fields = stat.slice(stat.lastIndexOf(")") + 2).split(" ")
    if (fields[0] === "Z" || fields[0] === "X") return ""
    return [pid, fields[19], readFileSync("/proc/sys/kernel/random/boot_id", "utf8").trim()].join("/")
  } catch {
    return String(pid)
  }
}
export function live(owner: string) {
  const pid = Number(owner.split("/")[0])
  if (!Number.isSafeInteger(pid) || pid <= 0) return false
  try {
    process.kill(pid, 0)
  } catch (e) {
    return (e as NodeJS.ErrnoException).code !== "ESRCH"
  }
  const who = identity(pid)
  return who === owner || who === String(pid)
}
