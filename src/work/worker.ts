import { drain } from "./runner.ts"
import { configDir, dataDir } from "../local.ts"

// The owner may outlive either UI. It exits as soon as the queue is empty.
const stop = new AbortController()
if (process.env.QA_PARENT_CONFIG !== configDir || process.env.QA_PARENT_DATA !== dataDir)
  throw new Error("Worker workspace changed.")
process.once("SIGINT", () => stop.abort())
process.once("SIGTERM", () => stop.abort())
await drain(stop.signal, () => {
  if (process.connected) process.send?.("ready", () => {})
})
