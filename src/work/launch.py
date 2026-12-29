"""Enter a single check in a private Linux namespace, without a login shell."""
import json
import os
import resource
import subprocess
import sys

spec = json.loads(sys.argv[1])
os.umask(0o077)
resource.setrlimit(resource.RLIMIT_CORE, (0, 0))
# Gradle unpacks a 390 MB debug Flutter library before producing the APK.
limit = (512 if spec.get("androidBuild") else 256) << 20
resource.setrlimit(resource.RLIMIT_FSIZE, (limit, limit))
print("Python", sys.version.split()[0], file=sys.stderr)
if spec.get("node") or os.path.isfile("/tools/node") or os.path.isfile("/usr/bin/node"):
    node = "/tools/node" if os.path.isfile("/tools/node") else "node"
    version = subprocess.check_output([node, "--version"], text=True).strip()
    print("Node", version, file=sys.stderr)
    if spec.get("node") and not version.startswith("v" + str(spec["node"]) + "."):
        print("This project requires Node", spec["node"], file=sys.stderr)
        sys.exit(125)
if os.path.isfile("/tools/bun"):
    print("Bun", subprocess.check_output(["/tools/bun", "--version"], text=True).strip(), file=sys.stderr)
for argv in spec["setup"]:
    # Keep preparation output separate from the test protocol on stdout.
    print("Preparing with", argv[0], file=sys.stderr, flush=True)
    rc = subprocess.run(argv, stdin=subprocess.DEVNULL, stdout=sys.stderr).returncode
    if rc:
        print("Preparation exited with", rc, file=sys.stderr)
        sys.exit(125)
argv = spec["command"]
try:
    sys.stderr.write("\0qa:started\0")
    sys.stderr.flush()
    os.execvp(argv[0], argv)
except OSError as exc:
    print("\0qa:missing\0", exc, file=sys.stderr)
    sys.exit(125)
