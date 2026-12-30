"""Run Bun's offline suites and convert its complete JUnit result to TAP."""

import json
from pathlib import Path
import subprocess
import sys
import time
from xml.etree import ElementTree

# Bun 1.3.14 emits the format string twice instead of the two argument
# values for these cases. Report each pair as one result. Never invent
# identities for the arguments or accept a lone member of either pair.
PAIRS = {
    ("src/cli/index-cmd.test.ts", "runIndexCommand",
     "configured dry runs leave no database (prune %s)"),
    ("src/embedding/client.test.ts", "EmbeddingClient",
     "rejects values outside finite Float32 range (%s)"),
}


def read_report(data, selected, status):
    if len(data) > 4_000_000 or b"<!" in data:
        raise ValueError("Unexpected report size or document declaration.")
    root = ElementTree.fromstring(data.decode("utf-8"))
    if root.tag != "testsuites" or root.get("name") != "bun test":
        raise ValueError("Expected Bun's testsuites report.")
    paths = [s.get("file") for s in root]
    if set(paths) != set(selected) or len(paths) != len(selected):
        raise ValueError("Expected exactly the requested test files.")
    cases = {}

    def visit(node, path, parents):
        if node.tag not in ("testsuite", "testcase") or node.get("file") != path:
            raise ValueError("Unexpected or misplaced report entry.")
        name = node.attrib["name"]
        if not name.strip() or not name.isprintable():
            raise ValueError("Missing or unreadable suite or test name.")
        key = (*parents, name)
        if node.tag == "testcase":
            if [c.tag for c in node] not in ([], ["failure"], ["skipped"]):
                raise ValueError("Unsupported or ambiguous test outcome.")
            outcome = node[0].tag if len(node) else "pass"
            cases.setdefault(key, []).append(outcome)
            return
        for child in node:
            visit(child, path, key)
        totals(node)

    def totals(suite):
        rows = list(suite.iter("testcase"))
        expected = {
            "tests": len(rows),
            "failures": len(list(suite.iter("failure"))),
            "skipped": len(list(suite.iter("skipped"))),
            "assertions": sum(int(t.attrib["assertions"]) for t in rows),
        }
        if not rows or int(suite.get("errors", "0")) or any(
            str(v) != suite.get(k) for k, v in expected.items()
        ):
            raise ValueError("Inconsistent totals in " + suite.attrib["name"])
        return expected

    for suite in root:
        path = suite.attrib["file"]
        if suite.tag != "testsuite" or suite.get("name") != path:
            raise ValueError("Expected a file suite.")
        visit(suite, path, ())
        if int(suite.attrib["tests"]) < selected[path]:
            raise ValueError("Fewer cases than expected in " + path)
    counts = totals(root)
    if status != int(counts["failures"] > 0):
        raise ValueError("The test process and the JUnit results disagree.")
    rows = {}
    for key, outcomes in cases.items():
        paired = key in PAIRS
        if len(outcomes) != (2 if paired else 1):
            raise ValueError("Missing or repeated test identity in " + key[0])
        title = " > ".join(key) + (" [2 examples]" if paired else "")
        if title in rows:
            raise ValueError("A test label is ambiguous.")
        rows[title] = ("failure" if "failure" in outcomes else
                       "skipped" if "skipped" in outcomes else "pass")
    return counts, rows


def tap(rows, started):
    print("TAP version 13")
    for n, (name, state) in enumerate(rows.items(), 1):
        prefix = "not ok" if state == "failure" else "ok"
        suffix = " # SKIP" if state == "skipped" else ""
        print(prefix, n, "-", name.replace("#", "\\#") + suffix)
    print("1.." + str(len(rows)))
    results = list(rows.values())
    for name, count in (("tests", len(rows)), ("suites", 0), ("pass", results.count("pass")),
                        ("fail", results.count("failure")), ("cancelled", 0),
                        ("skipped", results.count("skipped")), ("todo", 0)):
        print("#", name, count)
    print("# duration_ms", round((time.monotonic() - started) * 1000))


def main(args):
    selected = {}
    for arg in args:
        path, count = arg.rsplit("=", 1)
        if path in selected or not path.startswith("src/") or not path.endswith(".test.ts"):
            raise ValueError("Choose distinct source test files.")
        selected[path] = int(count)
    if not selected:
        raise ValueError("No suites selected.")
    started = time.monotonic()
    report = Path("/proofs/bun-test.txt")
    status = subprocess.run(
        ["bun", "test", "--no-install", "--reporter=junit", "--reporter-outfile=" + str(report),
         *("./" + path for path in selected)],
        stdout=sys.stderr,
    ).returncode
    with report.open("rb") as file:
        counts, rows = read_report(file.read(4_000_001), selected, status)
    Path("/proofs/native.json").write_text(json.dumps({
        "files": len(selected), "results": len(rows), "bun": counts,
        "parameterGroups": [name for name in rows if name.endswith("[2 examples]")],
    }, indent=2) + "\n")
    tap(rows, started)
    return status


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
