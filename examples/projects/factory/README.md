# Factory Decision Desk

Run from the root of a disposable Factory archive with a freshly built `factory/web/dist`. The isolated runner provides loopback networking, Python 3, Git, Node 22+, Chrome in `CHROME`, a private `QA_ARTIFACTS` directory and the Workbench dependencies under `/bench/node_modules`.

```sh
node --test --test-reporter=tap /bench/examples/projects/factory/journey.mjs
```

The check starts Factory’s temporary preview on an ephemeral port and opens **Review the December export** from the Desk. It downloads the CSV, checks the preview text and SHA-256 against the bytes, and verifies three results.

| Sample criterion | Expected evidence |
| --- | --- |
| Hours | **Met**. The two rows sum to 14 hours. |
| Earliest date first | **Failed**. December 2 precedes December 1 in the file. |
| Hosted copy matches | **Unverified**. No external connection or hosted copy was recorded. |

At 390 pixels, only the date failure should offer triage. The unchecked proposal must receive focus and include the observed mismatch and CSV name. The test stops before submission. The runner saves desktop and narrow browser screenshots, the CSV and `factory-observations.json`.

A passing journey means the Desk accurately reported this mixed sample. The UI, ledger and download are real. Worker and reviewer replies are scripted. This exercises no hosted deployment, live ledger, agent or delivery.

## Optional report lifecycle

From the Workbench root, try the optional check in a private workspace with the sibling Factory checkout. This check needs Python 3, Git and working Linux bubblewrap isolation. It reads the Decision Desk's data directly and needs no browser build.

```sh
(
  set -eu
  export QA_WORKBENCH_HOME="$(mktemp -d)"
  echo "Local results in $QA_WORKBENCH_HOME"
  sample=examples/projects/factory
  node src/cli.ts project add ../factory --id factory-sim --file "$sample/project.json" --fixtures "$sample"
  node src/cli.ts work run factory-sim --checks lifecycle --summary
  node src/cli.ts work retry latest --summary
  node src/cli.ts work verify latest
)
```

The built-in profile also offers `lifecycle`. Its defaults remain `acceptance`, `gateway` and `desk`. Workbench freezes the fixture scripts at registration.

Each scenario uses Factory's disposable `LedgerCase` with local repositories, a fresh SQLite ledger and separate scripted writer and reviewer slots. No AI, live users, remote services, approvals or deliveries are involved. The JSON files preserve the Desk states, agreement and attempt IDs, assessment sources, open findings and proposed investigations.

| Criterion link | What the check proves | Evidence |
| --- | --- | --- |
| `lifecycle/gap` | One omitted header check goes back for correction. The explicit hosted gap and the reversed dates stay visible. Only the date mismatch offers triage after recheck. | `lifecycle-gap.json`, `reviewed.csv` |
| `lifecycle/revision` | A new agreement clears current assessments and rejects a stale edit. A second CSV with the same filename has 15 hours in order. The original 14-hour report remains in history. | `lifecycle-revision.json`, `before.csv`, `after.csv` |
| `lifecycle/replay` | A replay cannot inherit an earlier reviewer's capture, even with a byte-identical worker upload under the same name. The one-pixel image is Factory's synthetic test fixture. | `lifecycle-replay.json` |

For targeted requests, put the suite ID in the order's `checks` list and the exact behavior in a criterion's `checks` list. For example, `{"project":"factory-sim","checks":["lifecycle"],"criteria":[{"text":"Changing the agreement clears old assessments.","checks":["lifecycle/revision"]}]}` runs all three tests and reports that criterion separately.

The existing suites expose `acceptance/reply`, `acceptance/withdrawal`, `acceptance/deployment`, `acceptance/triage` and `desk/preview`, `desk/hours`, `desk/dates`, `desk/hosted`, `desk/triage`. The [offline agreement example](interop/README.md) shows how to prepare a local reviewer note.
