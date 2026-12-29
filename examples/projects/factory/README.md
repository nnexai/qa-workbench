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
