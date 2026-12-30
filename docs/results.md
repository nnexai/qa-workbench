# Read, repeat and compare results

**Results** lists every report and single run in one place. Active work comes first, then the latest results.

- A **report** covers everything you selected and holds its website and API runs. Select the run count to open them. Android steps are in the report itself.
- A **single run** covers only its own check. It never stands in for a report.

Search by name, address, note or ID. Filter by status, app, type or collection. The list shows results as recorded. Opening a report checks its evidence again, which can weaken a result if files were lost or changed.

Search for a public release ID, an APK version or the first characters of an APK’s SHA-256 to find a build. **Release** means the release checks matched before and after the tests. **Expected release** means Workbench could not confirm the build. When a suite covers several apps, open one app’s results to see its build.

On an app, choose **Results** to see its reports and individual runs together. A suite appears once. Its row shows the outcome for this app alongside the outcome for the whole suite. **Show all results** clears the app selection. Android results follow the recorded package even if a journey moves to another build. Older interrupted reports without an identifiable package stay in the full list.

**Needs attention** keeps a result open until newer evidence answers every outstanding check. Several partial runs can cover those checks between them. [The exact rules](deployments.md#what-needs-attention) are in the deployment guide.

**Run again** on a report opens **Review selection**. Confirm with **Start run**. A repeat keeps the release ID of the original. To check a newer build, choose [**Test a different release**](deployments.md#test-a-different-release). On a single run it previews that one test.

## Read a single run

Open a run and stay on **Checks**. The summary answers the requirement first. Expand unverified observations to see individual checks by screen width. The original measurements, reproduction steps and agent notes stay available.

Follow the screenshots from left to right at the selected width. A count groups consecutive identical captures. Open a screen and use the left and right arrow keys to step through the journey, or choose a checkpoint to jump to its finding. Selecting a screenshot zooms to original size. When the browser identified a visible element, a colored outline marks its position. Turn off **Highlight element** to see the original. The standalone HTML report can hide the outlines too.

Agent runs and browser recordings list the requested behavior and additional quality findings separately. An editor can save a draft correctly while a control in the same flow has no accessible name. The behavior then passes and the overall run calls for review. Expand **What was checked?** for the scope of the automatic checks.

A failed entry response such as HTTP 404 fails the page readiness check. A journey blocked at that entry stays inconclusive. A check that reveals a defect still counts as reached. The local browser makes the comparisons. A reviewer model can ask for more evidence and a reporter model can summarize it. Neither can change a recorded outcome.

Use **Name, note & pin** for a short display name or a follow-up note. Names, notes and pins stay in the local library. They are left out of model prompts, replay plans and exports. From a terminal use `qa mark`.

```sh
qa mark RUN_ID --title "Mobile walkthrough" --note "Check focus on the next build" --pin
qa mark RUN_ID
```

Use `--unpin` or pass an empty title or note to clear a field. If the test itself had a wrong premise, [flag the expectation](evaluating-tests.md#correct-a-mistaken-expectation) in the same place.

## Repeat a run after a fix

Open the earlier run and choose **Run again**. Expand **Recheck** on the new run to see which failures now pass, which persist and what started failing. **Before** and **Now** link to the original observations. A missing measurement or a different expectation leaves the old failure unverified.

The comparison also follows automatic layout, focus, overlap and naming warnings. **Warning not seen again** means the same steps were sampled at that width without the earlier signal. A changed path, changed data or missed sample leaves the warning unverified. Use **Add to requirement** to make the desired outcome a required measurement.

| Action | What runs again |
| --- | --- |
| **Run again** or `qa replay RUN_ID` | The original plan and model settings. Eligible guest tests try recorded steps first, measure the page again and send the new evidence for review. Use `--fresh` to start with the executor. |
| **Save as test** or `qa run … --save NAME` | A named plan with checks, fixture aliases and viewport widths. An agent plan uses the configured models for execution. |
| **Save as regression** or `qa promote RUN_ID NAME` | The measured checks, without a model. For a browser run, pick a recorded width with `--widths 390`. Independent checks carry over, including on runs without a browser. |
| **Save as regression → Agent plan** or `qa promote RUN_ID NAME --agent` | The plan for all original widths with its prepared files. The executor chooses fresh steps on each run. Useful when the first run could only measure an error. |

Run a saved test alone with `qa run --case NAME --json`. Use [`qa verify --environment ENV`](deployments.md) to check a whole site. Review a new plan if the environment or recipe has changed. Replaying a browser action can affect the application again.

Recordings favor a unique named control for state checks and a heading within its dialog or page region for text checks. If a replay stops because a required control is missing or ambiguous, the report identifies the step. Check that screen before recording a new path.

### Translated or changed wording

When checking a translation, the report quotes the public wording the browser found. A request for an accessible name such as “Save” allows other wording, and a different name goes to **Review**. In an agent run, the reviewer can explain which words support or conflict with the request beside the quoted evidence. A missing name fails. Ask for the exact label “Save” when the spelling itself is required. Private labels stay masked.

For a public phrase marked **Review**, open **Save as regression** and choose the wording you accept at that width. Every option starts unchecked. The recording can pass on an exact match, ask for review when the wording changes and fail on missing text. See [recorded wording](agent-runs.md#accept-wording-for-one-regression) for CLI use.

## Compare screenshots

Open the options menu on a completed run with images and choose **Compare screenshots**. Choose a reference run or use **Previous run** on a repeat test. Switch between the two screenshots, a side-by-side view and an overlay of changed pixels. The comparison uses the original screenshots, so the boxes drawn by the viewer never count as changes.

```sh
qa compare BEFORE_ID AFTER_ID --visual --json
```

`visual.pairs` groups matching checks with identical screenshot pairs and reports pixel counts, percentages, filenames and hashes. The unit of comparison is a checkpoint at the same width. Inspect `visual.skipped` for missing, ambiguous or differently sized captures. Time, dynamic content and font rendering can all change pixels. These observations leave the functional verdict alone.

For Android, [compare repeated runs](android-comparison.md). For a site over several releases, open [deployment history](release-history.md).

## Share a result

On a report, choose **Download summary** or **Include evidence** for an offline ZIP, or **JUnit XML for CI**. The [verification guide](verification.md#read-and-audit-the-result) explains what each contains and how to audit it.

On a single run, choose **Export for agents** to preview a Markdown brief or download grouped findings and their schema. Screenshots are optional. These commands work with the web server stopped.

```sh
qa export latest
qa export RUN_ID --json
qa export RUN_ID --out "$HOME/qa-review.zip"
```

The [export guide](agent-exports.md) covers citations, ticket drafts and review presentations.
