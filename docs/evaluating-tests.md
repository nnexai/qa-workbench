# Evaluating a test

Open a completed run and choose **Evaluate**. The original measurements and verdict are immutable. Test feedback, independent reviews and review ratings are stored alongside them.

1. Rate whether the test answered the question. A good test can catch a defect and a passing test can miss an important requirement.
2. Open **What will the model see?** to inspect the structured review input. Select a model and choose **Review evidence** to ask for a second opinion. This explicit action can incur provider charges.
3. Compare another model on the same input. Follow the links in each opinion back to the original measurements. Rate whether the review was useful, too strict, missed an issue or made an unsupported claim.
4. To change the test, choose **Replan from request** when a concern is available. The fresh editor shows the review hint separately. Edit the requirement as needed. Choose any sign-in and restricted data again. To verify a product fix with the same test, choose **Run again** on the original result.

**Model settings** summarizes ratings, same-evidence comparisons, tokens, cost and timing. **Run insights** in a collection narrows feedback to the runs in that collection. Agreement measures consistency. Neither model agreement nor human ratings rewrite the original result.

The Checks tab surfaces the reason when a reviewer disputes the verdict or finds missing evidence. Evaluate opens with the opinions and their evidence links. If you mark an opinion too strict, unsupported or missing an issue, its objection stays in the review history and stops prompting a replan. A fresh opinion from that model setting replaces its previous advice.

To find out whether a saved API test can fail when it should, [try changes to its response](api-strength.md). This uses the test’s own checks and no model.

## Follow up on unreliable evidence

Rate a test **Missing evidence**, **Misleading result** or **Blocked by setup** to open a private follow-up. For example, a test may pass by counting two bookings without checking that both were confirmed. The measured count remains a pass, and the evidence still needs review. Model opinions alone do not open or resolve feedback.

Find **Open feedback** in **Model settings**, or open **Run insights** in a collection. **Inspect evidence** opens the exact run. **Review feedback** opens its evaluation. **Replan** opens an editable draft with the original question and screen sizes. It leaves out private notes, saved accounts, data selections, previous actions and approvals. No check or model review runs automatically.

Use **Resolve feedback** only after inspecting the evidence and deciding it answers the question. This keeps the original rating, note and measurement. **Reopen feedback** or save a new negative rating to put it back on the list. A withdrawal removes that run from the open list while its expectation is withdrawn. Running a different test does not resolve feedback on the original evidence.

```sh
qa lab list --collection COLLECTION_ID
qa lab show RUN_ID
qa lab resolve RUN_ID --revision REVISION
qa lab reopen RUN_ID
```

`lab list` returns the open items in `followUp`, most recently rated first. The list includes run IDs, measured verdicts, ratings and dates. Read private notes in `lab show`. A resolved rating has a `feedback.resolvedAt` timestamp. Use the latest `revision` from `lab show` to guard an edit.

[Saved-test exports](agent-exports.md#hand-off-every-saved-test) mark current results with open feedback as needing a recheck. The generic flag keeps the suite from reporting an unqualified pass. It contains no reason, note or rating. Unreadable evaluations also require a recheck. Single-run exports and exploratory collection exports are unchanged.

## What is held constant

The reviewer gets the requirement, planned criteria, individual measurements, their measured statuses and any missing evidence. It does not get the overall verdict, other reviews, human notes, screenshots, scratch files, account state or raw source documents. It has only the structured answer tool. It cannot rerun the browser, execute scripts, or repeat a submission.

The first review freezes the evidence packet locally. Subsequent opinions use the same packet. The evidence and review instructions have separate fingerprints. Comparisons group the latest completed opinion per model and thinking setting with identical fingerprints on the same run. Failed or cancelled attempts are recorded separately. A new review checks current model permissions, even for an old result.

The review input is bounded. Direct and failing observations take priority over incidental diagnostics. The input reports omitted observations. An incomplete packet cannot support a positive conclusion. Every definite decision needs measured evidence and every concern needs an existing observation reference or a quote from the request. The runner validates references. Use the evidence links to check the model’s judgment yourself.

## Correct a mistaken expectation

When a test used the wrong premise, open its run details near the title and select **This test used the wrong expectation**. Optionally select a later completed run for the same target. Use this when the test itself needs a correction. For example, two documents may reference a single shared label. Changing that label everywhere only violates a requirement if isolation was expected and the test established that setup.

The original verdict and measurements remain visible. New exports flag the withdrawn expectation and include the linked run ID when supplied. Names, notes, pins, ratings and model reviews remain private. Any copies already saved still reflect the time they were produced. Open the corrected result separately to check its outcome. To undo a correction, clear the checkbox and save.

```sh
qa mark "$original" --wrong-expectation
qa mark "$original" --wrong-expectation --corrected-by "$corrected"
qa mark "$original" --clear-correction
```

### How collections handle a correction

`qa collection status ID` uses the latest completed, non-cancelled run matching each saved test in that collection. When its expectation is withdrawn, the test moves from `latest` to `withdrawn`, including the original run ID, measured verdict and any correction link. An older pass or a linked run cannot substitute for the withdrawn result. The original measurements remain available. Clear a mistaken withdrawal on the original run, or correct the test and run the new plan. If you saved a replacement under a new name, remove the old test from the collection once you no longer need it there.

An earlier result for a changed environment or trusted script appears under `stale`. Review the saved plan with the current setup, then update and run it. A new test version without matching evidence is `untested`. An unreadable or missing saved test is `unavailable`. The summary counts each of these states separately.

`qa collection preview ID` identifies withdrawn tests before execution. A full batch skips them and records the reason. Selecting one explicitly stops the batch before it starts. A recheck includes only current failures, inconclusive results and results needing review. If an expectation is withdrawn while its test is waiting in the queue, the batch stops before starting that test.

`qa collection preview ID --remaining` shows the exact rechecks plus untested plans in `items`. Use `qa collection run ID --remaining` to run them. A changed target, request or prepared script needs a fresh result. Only a matching earlier result in this collection gets a `before` link. The preview and run both list blockers in `skipped`, including unreadable files, outdated plans, withdrawn expectations, submissions and agent plans without `--agent`. Other eligible tests can still run. Add `--tests A,B` to choose a subset of the eligible tests. Explicitly selecting a blocked or already passing test stops the request before it starts.

Both `--remaining` and `--recheck` return the current collection summary even when there was nothing to run. Exit code 0 requires a nonempty collection with every saved test passing. A successful subset exits with 2 if other work remains. Measured failures exit with 1 and cancellation exits with 130. Review-only results exit with 3 when coverage is complete. With `--background`, the initial response only confirms that the batch started.

## CLI and agent use

```sh
node src/cli.ts lab show RUN_ID
node src/cli.ts lab evidence RUN_ID
node src/cli.ts lab review RUN_ID --via reviewer
node src/cli.ts lab review RUN_ID --via executor
node src/cli.ts lab rate RUN_ID incomplete --note "Only counted the records"
node src/cli.ts lab rate RUN_ID helpful --review REVIEW_ID
node src/cli.ts lab list --collection COLLECTION_ID
```

`--via` selects a configured role's model and thinking setting. The task is always independent review. The CLI waits for a decision. A separate terminal can stop an in-progress request with `lab cancel RUN_ID --review REVIEW_ID`. Use an explicit run ID for repeatable comparisons. `latest` resolves to the most recent completed run.

The commands return JSON. `lab show` returns `qa.lab/v1` with the original verdict, feedback, reviews, review usage, available model settings and evidence identity. `lab evidence` prints the packet. `lab list` returns `qa.lab.summary/v1` with separate counts for human ratings, attempts and comparable model opinions. For optimistic concurrency pass the latest revision to `review` or `rate` with `--revision`. Use `clear` as the rating to remove feedback.

Evaluation downloads can include private human notes. Delete a run to remove its evidence and evaluations. The workspace usage ledger retains numerical call receipts.
