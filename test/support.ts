import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { after } from "node:test"

export const temp = mkdtempSync(join(tmpdir(), "qa-test-"))
process.env.QA_WORKBENCH_HOME = temp
process.env.PI_CODING_AGENT_DIR = join(temp, "pi")
after(() => rmSync(temp, { recursive: true, force: true }))
