# Compare deployments

Open **Results → Deployment history** to see whether the latest deployment regressed. The page starts with the environment or Android app checked most recently. Use **Deployment** to choose another. The same view opens from **Compare deployments** on a site, **History** on an Android journey and **Deployment history** on a report. If the newest report is a [release suite](release-suites.md), the page starts with a target that did not pass.

The page reads existing reports. It never contacts the site, starts an emulator, calls a model or runs a check. **Preview all checks** and the button for the affected tests open the usual preview. For Android the button is **Preview journey**. Nothing runs until you start it there.

## Read the answer

| Result | Meaning |
|---|---|
| Regressed | Fails now. The last comparable result passed. |
| Failing | Fails now and failed before, or has no comparable earlier result. The row says which. |
| Unreliable | A website test passes now but changed result at least three times. For Android, the same APK both passed and failed. |
| Gaps | No usable result in the latest report. This includes blocked tests, tests left out, reviews, withdrawn expectations and lost evidence. |
| Recovered | Passes now. The last comparable result failed. |
| Passing | Passes now and passed before, or has no comparable earlier result. |
| Removed | No longer saved and did not fail when last measured. |

One break and one fix is a normal release cycle, so it does not count as unreliable. A website regression with at least three changes stays under **Regressed** and carries a note.

The heading says **No regression** only for the tests it could compare. Gaps, a newer unfinished check, edited or new saved tests and an untested APK all keep the answer incomplete.

If the release changes during testing or before the final suite reading, a passing test stays visible as recorded. History marks the result as a gap and compares later runs with the last confirmed build.

## Release suites

Each environment and Android app in a suite has its own history. It uses only that target's tests, runs and screenshots. The verdict in the timeline and the picker is the verdict of that target. The suite's recorded verdict is listed separately, with a link to every other target. A clean answer for one site does not mean that the suite passed.

A check of one site alone and a suite that includes the site share one history, because the same test definition gives the same measurement. The timeline marks which reports were suites. A suite with fewer tests lists the others as not included.

A running suite has progress but no results. They appear when the suite ends. If a suite is stopped, the targets that finished keep their results. Lost evidence for one target affects that target only. If the saved report itself changed, it supplies no verdict for any target and is marked **Unreadable**.

**Preview all checks** covers the chosen site alone. Use **Run again** on the report to check the whole suite again.

## What is comparable

- **Websites and APIs.** Both runs must have the same request, prepared files, trusted code and environment setup, including the host. Editing a test starts a new comparison for that test only. Saving it again without a change does not.
- **Android.** Both reports must use the same journey. A different APK is the change being tested. A changed journey is not compared with older reports. Neither are results from x86_64 on Linux and ARM on a Mac, even for the same APK.

Each website result is checked against its original run. Each Android result is checked against its receipt and screenshots. A withdrawn expectation, a missing run or altered evidence becomes a gap and cannot serve as a baseline. The recorded outcome stays visible. **Recheck evidence** reads everything again.

## Limits

- A changed result does not identify its cause. Workbench does not know which revision a website was running. Report titles are labels. Add an [independent check](independent-checks.md) of your release identifier when that matters.
- The view covers up to 20 recent reports and stops adding older ones after about 400 results. It says when older reports exist.
- Only deployment reports count. Single runs, projects and collections are separate. Removed reports are not included.

## Use from a terminal

```sh
qa verify --history
qa verify --history --environment staging
qa verify --history --android my-app
```

The first command lists the deployments with reports. The others return `qa.deployment.history/v1`. The local app serves the same data at `/api/verify/history` and `/api/verify/history/environment/staging`.

`answer` is `regressed`, `failing`, `unreliable`, `partial`, `clear` or `unknown`. Read `attempt` as well. It names a newer check that is still running or was interrupted. `attempt.target` is the progress of this deployment and never a result. In `reports`, `recorded` is the verdict of this deployment and `suite` holds the recorded verdict of the whole suite and its other targets. `affected` lists the saved tests worth previewing again. The command exits 0 when the history can be read, whatever the answer.
