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

## Optional exact submissions and review forms

Use the built-in profile to check what an owner is told before submitting a revision, which review is still due after a reply and what the Desk shows. The defaults remain `acceptance`, `gateway` and `desk`.

```sh
(
  set -eu
  export QA_WORKBENCH_HOME="$(mktemp -d)"
  echo "Local results in $QA_WORKBENCH_HOME"
  node src/cli.ts project add ../factory --id factory
  node src/cli.ts work run factory --checks exact,components --summary
  node src/cli.ts work verify latest
  node src/cli.ts work calibrate factory --controls missing-warning,wrong-recipient
)
```

`exact` runs Factory’s Python suites `test_exact`, `test_review_at_intake` and `test_submit_preview` against temporary repositories and ledgers. One test compares the item and review endpoints on private loopback. Acceptance, merge and delivery steps take place only in the test fixtures.

`components` uses the installed dependencies in `factory/web`. In a disposable copy, Vite compiles the original `Repair.test.tsx`, `ItemOutcome.test.tsx` and `ReviewTime.test.tsx` for Node. Each file runs in its own test process. The tests use static rendering, a mock document and scripted requests. Use `desk` for actual Chrome layout and downloads.

| Ticket links | Scope |
| --- | --- |
| `exact/preview`, `exact/atomic` | Warn about automatic delivery. Make the submission and its review request visible together. |
| `exact/request`, `exact/reply`, `exact/stopped` | A request survives retry and correction. A reply at Accept uses it up. A reply after a stopped review keeps it open. |
| `exact/pinned`, `exact/recheck`, `exact/reopened` | Keep the reviewed revision pinned, require fresh verification after correction and protect a previously accepted revision. |
| `components/recipient`, `components/warning` | Explain where a reply goes and when it ends a requested review. |
| `components/outcome`, `components/target`, `components/time` | Distinguish findings from approval, discard an obsolete confirmation and account for time between reviews. |

On `822b473`, 42 Python tests and 30 component tests passed. The two controls hide the automatic-delivery warning and misidentify the recipient on an exact submission. Each fault failed its own named test twice and passed on the unchanged revision. The evidence includes the command, preparation log and verbose test output.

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

## Optional checks for recent changes

The built-in profile uses the committed Factory tests. To preview changes to this revision and then run only the new checks, use a private Workbench home.

```sh
(
  set -eu
  export QA_WORKBENCH_HOME="$(mktemp -d)"
  echo "Local results in $QA_WORKBENCH_HOME"
  node src/cli.ts project add ../factory --id factory
  node src/cli.ts work plan factory --affected
  node src/cli.ts work run factory --checks item,combined,probe,registry,reports --summary
  node src/cli.ts work verify latest
  node src/cli.ts work calibrate factory --controls open-as-merged,hide-late-error,lost-as-kept,retry-any-error,admit-duplicates
)
```

| Check | What the committed tests exercise | Example ticket links |
| --- | --- | --- |
| `item` | Vite compiles only `ItemOutcome.test.tsx` for static React rendering. This works on revisions that predate the other component tests. `components` still includes this file. | `item/merged`, `item/release` |
| `combined` | Factory records failures from disposable shell commands through retries, timeouts and large output. No Onlink service or release runs. | `combined/timeout`, `combined/excerpt` |
| `probe` | A real Chromium instance opens synthetic pages on private loopback. Several edge cases use page stubs. The setup resolves Factory’s expected Chrome path only inside the isolated filesystem. | `probe/once`, `probe/focus`, `probe/unknown` |
| `registry` | Allowlist parsing and two simulated service removal tests. Two mocked npm response tests also run on revisions that include them. | `registry/retry`, `registry/failure` |
| `reports` | Temporary JUnit reports, an isolated outcome journal and disposable attachments. | `reports/duplicate`, `reports/changed`, `reports/bytes` |

`--affected` selects `item` independently of the wider component suite. Selecting both repeats the item assertions. A change to `test_registry.py` remains **partial** even when the selected tests pass. Changes to registry, allowlist or container code still require separate review. These checks cover no live registry, certificate management, container operations or public services.
