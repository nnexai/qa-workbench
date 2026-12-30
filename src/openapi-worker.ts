import { parentPort, workerData } from "node:worker_threads"
import { explain } from "./model.ts"
import { parseContract } from "./openapi.ts"

try {
  const { document, basePath } = workerData
  parentPort!.postMessage({ result: parseContract(Buffer.from(document), basePath) })
} catch (e) {
  parentPort!.postMessage({ error: explain(e) })
}
