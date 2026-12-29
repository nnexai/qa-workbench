# Timekeeper session editing

The [Timekeeper profile](../examples/projects/timekeeper/README.md) includes `editing` by default. It checks which record changes, which edits survive leaving the screen and what the user sees after reopening the database.

## Run a focused check

Use the [project setup guide](projects.md) to register the checkout with its cached Flutter SDK and locked dependencies. If the profile predates this check, review the updated recipe and register it again with `--replace`, keeping any optional setup flags you still need.

```sh
qa work run timekeeper --checks editing --summary
qa work verify ID
```

Use the returned work ID in place of `ID`. A request can link the cases separately.

```sh
qa work plan timekeeper --requirement - <<'EOF'
# Keep the correct shift
## Acceptance criteria
- [editing/discard] Discard the pending break but keep the tag.
- [editing/split] Split the shift at midnight without losing the handover.
EOF
```

## What the two cases measure

The [widget fixture](../examples/projects/timekeeper/editing.dart) starts in Reports with two completed sessions in the same project. **Night shift** runs from 23:00 to 01:00, with a task from 23:15 to 00:45 and a break from 23:50 to 00:10. **Handover** overlaps it from 23:45 to 00:15. Both records count separately, giving 100 minutes plus 30 minutes. The test selects **Since last week** so both dates are included even on Monday.

Both paths open the 00:00–01:00 portion of Night shift and verify that the editor shows the full session. They use the segment menu to turn the first 15 minutes into a break.

| Case | Action | Expected result after reopening |
| --- | --- | --- |
| `editing/discard` | Apply the **Reviewed** tag, go back and choose **Discard** | Only the new tag persists. Both original timelines remain intact. Total time is 2h 10m. |
| `editing/split` | Cancel the split preview, check that nothing was written, then confirm the split at midnight | Both halves retain **Night shift**. The first has 35 minutes of work and the second has 50. Handover retains its 30 minutes. Total time is 1h 55m. |

For each path, the test checks the returned report, closes Hive, reopens it and reads the sessions, task entries, breaks and tag links directly. It compares the complete rows for those fields against fixed intervals, independently of the app’s duration calculation. It also opens a fresh report and verifies the totals and clipped rows again.

## Evidence and limits

The work receipt links `discard.png` and `split.png` to the confirmation screens, and `discard-report.png` and `split-report.png` to the reopened reports. `discard.json` and `split.json` include column names, times in minutes relative to the recorded UTC midnight, the original and reopened rows, and all three observed totals.

To test the checks themselves, run `qa work calibrate timekeeper --controls split-tags,discard-saves --plan`. Supply the returned stamp with `--expect HASH` in place of `--plan` to measure the two changes separately. One omits the second half’s tags. The other saves a pending edit during Discard. Each should fail only its corresponding case twice and pass on the unmodified commit.

This is a Flutter widget test at 430 × 940 logical pixels with a temporary Hive directory, synthetic data and a mocked documents path. It starts at the real Reports screen and remounts it in the same test process. It covers normal close and reopen, leaving process crashes, device restarts, Android notifications and physical touchscreen behavior outside its scope.
