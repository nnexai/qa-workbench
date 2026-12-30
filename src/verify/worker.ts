import { configDir, dataDir } from "../local.ts"
import { explain } from "../model.ts"
import { execute, type Start } from "./jobs.ts"

// Private entrypoint. No user-authored code, file path or model settings
// arrive through this channel. Validation and planning happen in verify().
if (!process.send || process.env.QA_PARENT_CONFIG !== configDir || process.env.QA_PARENT_DATA !== dataDir)
  throw new Error("Unexpected verification worker workspace.")
const stop = new AbortController()
process.once("SIGINT", () => stop.abort())
process.once("SIGTERM", () => stop.abort())
const job = await new Promise<Start>((resolve, reject) => {
  process.once("message", (input: Start) => resolve(input))
  process.once("disconnect", () => reject(new Error("No request received.")))
})
let admitted = false
try {
  await execute(job, {
    signal: stop.signal,
    admitted: (progress) => {
      admitted = true
      if (process.connected) process.send?.({ progress }, () => {})
    },
  })
} catch (e) {
  if (!admitted && process.connected) process.send?.({ error: explain(e) }, () => {})
  process.exitCode = 2
}
