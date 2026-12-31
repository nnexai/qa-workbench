import { spawnSync } from "node:child_process"

// The real Python behind the stand-ins. On a fresh Mac, /usr/bin/python3 is
// only a stub, so prefer the one its operator pinned. Empty if it cannot run.
const pin = process.platform === "darwin" && process.env.QA_ANDROID_PYTHON
export const python = spawnSync(pin || "python3", ["-ISB", "-c",
  "import os, sys; print(os.path.realpath(sys.executable) if sys.version_info >= (3, 9) else '')"],
{ encoding: "utf8", timeout: 5000 }).stdout?.trim() ?? ""
