# From a request to a tested repair

The [regression request](../examples/regressions.json) describes 15 acceptance criteria across three projects. It exercises real applications on disposable Git snapshots. The names, tasks, accounts, recordings and time entries come from local fixtures. There is no model call or external delivery in this workflow.

## Run it

Register the three trusted checkouts as described in the [project guide](projects.md). Use paths and local refs available on your machine. Run the following from the Workbench checkout.

```sh
qa project doctor
qa verify --file examples/regressions.json --plan
qa verify --file examples/regressions.json --expect STAMP --background
qa verify --result ID --wait --brief --out report.zip --include evidence
qa verify --audit report.zip
```

Use the preview's `stamp` and the returned verification ID. The preview binds the resolved revisions and checks. The command that collects the result exits 1 for a measured failure, even when it writes a valid ZIP. The audit checks the delivery itself. Read `ready` and the failed criteria to decide what still needs work.

## What this caught

These are observations at particular Git revisions. The request follows each registered ref so it can also measure later repairs.

| Project and revision | Original pass / fail | Private repair pass / fail | What changed for the user |
| --- | ---: | ---: | --- |
| [Family Week Planner](../examples/projects/planner/README.md) `90cd400d97ab` | 41 / 6 | 47 / 0 | A second screen reflected carried tasks, recurring chores, first meals and walks without reload. Undo preserved a newer change even when the earlier request was already in flight. |
| [Onlink V](../examples/projects/onlink/recovery.md) `d6ad250cb4d3` | 26 / 1 | 27 / 0 | After a module failed, the loading timer stopped replacing the focused retry button. Enter still recovered the phone desk after 12 seconds. |
| [Timekeeper](../examples/projects/timekeeper/README.md) `2d6806d07adc` | 46 / 1 | 47 / 0 | With accessibility enabled in the mobile web view, tapping Next moved the report forward. The adjacent export action had intercepted that tap and downloaded a CSV. |

All eight original failures repeated. Each candidate changed only application code. A second clean copy of its original revision had to reproduce the failures with matching named tests. None of the 121 examples was skipped. The trials leave each request open until committed code is measured. A browser emulating a phone cannot establish physical device behavior.

For Timekeeper, a first-parent search using `qa verify timekeeper --checks navigation --investigate --against HEAD~9 --brief` narrowed the transition to adjacent commits. The check passed at `25e334d9bac6` and failed at `c5802d8c9cee`. Choose an earlier known good commit when using another history. The search isolates a measured transition. Inspect the diff and the failing interaction before assigning a cause.

## Try a fix and check it again

```sh
qa work list --open
qa work trial WORK_ID --patch candidate.patch --plan
qa work trial WORK_ID --patch candidate.patch --expect STAMP --summary
qa verify --result ID --brief
qa work sweep --mode updates --plan --brief
```

Use the project's original work ID for a trial and the combined verification ID to read its follow-ups. A trial works against the measured commit. The original verdict stays visible. Download the tested patch from the open request or use `qa work patch TRIAL_ID --out reviewed.patch`. After a repair lands, the [updates sweep](updates.md) can recheck changed projects and their open requests. Use `qa verify --repeat ID --plan` for a fresh measurement of the complete original request.

## How wide was the test?

- In a separate request, all registered checks at the time passed on Factory (196 examples), Dynamite Deluxe (533), md-search (788) and Pointtake (124). [Factory's bridge](../examples/projects/factory/interop/README.md) was exercised against a disposable ledger. Pointtake used generated media. Search used a local corpus and controlled model responses.
- [Known faults](projects.md#check-that-the-tests-can-catch-faults) tested sensitivity separately. The seven application profiles caught 26 deliberate defects twice each with clean reference checks. This includes the opt-in Android notification control on an ephemeral emulator. Many checks have no such control.
- On 59 historical first-parent changes from five projects, the defaults fully selected 17 of 162 changed test paths. [File selection](changes.md) raised that to 151, with five partly covered and six outside the selected commands. These are selection counts, including repeat edits to a file across commits. They do not measure pass rates. Historical snapshots missing today's test files still require review.
- The Onlink request above covers six checks. Wider native end-to-end runs also exposed timing and generated-world assumptions. A different result on retry stays visible. Use [recorded inputs](replay.md) to compare the same world before changing a product or a test. Keep test-only changes separate from product trials.

## Check the Workbench

Use the [self-test profile](../examples/projects/workbench/README.md) to run isolated worker and browser suites, or run the host suite from a clean checkout with matching dependencies. Supply a trusted local Factory path for the optional contract test.

```sh
npm run check
QA_FACTORY_CONTRACT=../factory npm test
```

Review skips and failed test names. For a smaller exercise of the feedback loop, run `qa verify qa-workbench --checks discovery --challenge --brief`. Workbench must find the nested Python test on a clean copy. Its deliberate fault leaves the root smoke test working while hiding that test directory. Both modified copies must trip the expected assertion.
