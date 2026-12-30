# Confirm or diagnose an unstable result

A deployed check that failed once and passed on the next run has not been fixed. `qa stability` measures the same saved tests two to five times in order and compares every result. It never stops early on a pass or a failure, and it never averages or replaces a result.

## Use the app

Open **Apps**, choose the site and tests, then select **Measure stability**. A deployment report has the same link. It keeps the exact tests and release check of that report.

1. Choose 2 to 5 runs and review the tests. Nothing is sent before **Start**. If a test or the site changes after the preview, the start is refused and you review it again.
2. Follow the current run. Finished results appear as they arrive, and unfinished ones stay marked as waiting. **Stop series** keeps what it has.
3. Read the finding. Each result opens its original run, each check opens the matching observation, and every run is also an ordinary report under **Results**.

In **Results**, choose the **Stability** link under any report in the series. Its position and the number of planned attempts stay with the report. If an attempt was removed, damaged or never started, the comparison keeps the gap. Reports made before Workbench stored series membership can still be compared by hand.

You can leave the page. The series runs inside the open app, one at a time, and quitting Workbench stops it. The address of the results page lists its reports and the planned number of runs. Open it again after a restart to see the finished results and the gaps.

Another test that is already running blocks the start. If you start one during a series, a run that cannot get the browser is reported without a result.

Select **Compare saved reports** on the same page to paste 2 to 5 report links or IDs. This reads saved evidence only. Reports of other tests, sites or releases are refused. If other reports of the same scope exist, a link adds them to the comparison, up to 5 in total.

## Use the command line

```sh
qa stability --environment staging --tests checkout,service-status --runs 3 --plan
qa stability --environment staging --tests checkout,service-status --runs 3 \
  --expect STAMP --brief
```

The preview does not contact the site. It lists the tests, screen widths, endpoints and anything that blocks the selection. The stamp covers the saved tests, the site, the release settings and the number of runs. A changed selection needs a new preview. Omit `--tests` to measure the whole environment, up to 100 test runs in total. The default is three runs.

Each measurement is an ordinary verification. Open it under **Results** or with `qa verify --result ID`. To share the full evidence, export it with `qa verify --result ID --include evidence --out FILE.zip`. Its ID is printed to stderr when it starts.

## What can be measured

Every selected test must be ready to run as a guest without a model. Tests that submit data, sign in, need a model or use a simulated setup are refused, as are stale and withdrawn tests. Nothing runs until the whole selection is ready. Measurements still send real requests, so choose only the tests you need.

## Read the finding

| `finding` | Meaning | Exit |
| --- | --- | --- |
| `stable` | Every test passed in every run. | 0 |
| `failing` | The results agree and at least one test failed every time. | 1 |
| `unstable` | A test or one of its checks gave contradictory results. | 1 with a failure, otherwise 2 or 3 |
| `review` | An observation needs a decision, or another report of the same pinned release failed. | 3 |
| `unconfirmed` | A measurement or its proof is missing, or the scope changed. | 1 if a test failed, otherwise 2 |

A stopped series exits 130 whatever it found, and still reports every result it has. JSON is the default output. `tests[].results` has one entry per measurement, including the missing ones. `tests[].checks` lists each check that did not always pass, with its status, HTTP status and time in every run. The advice names where to look. It does not prove a cause.

A stable series cannot rule out a rare failure. A test that fails one time in five still passes three independent runs about half the time.

## When a series ends early

- You stop it with **Stop series**, Ctrl+C, `qa verify --stop ID` or its report under **Results**.
- A saved test, the site or its settings change.
- The expected release is not confirmed before and after a measurement.

The remaining runs stay in the summary as not run. A failed or inconclusive test does not end the series.

## Pin the build

If the site publishes a build ID, add `--release rc-17 --release-source build --release-path /build/id`. This uses the same [release check](deployments.md#check-the-deployed-release) around each measurement, so a rollout cannot pass for an unstable test. It does not wait for a rollout. Use `qa verify --wait-seconds` first.

## Compare saved reports

```sh
qa stability --results ID1,ID2,ID3 --runs 3 --out stability.html
```

This reads local reports without contacting the site. Use it after an interruption or to check later that the evidence still supports the result. All reports must cover the same tests, site and release. Pass the original `--runs` to keep unmeasured runs visible. If a saved test changes, evidence is lost or an expectation is withdrawn, an earlier pass becomes inconclusive.

Other local reports of exactly this scope appear under `outside`. Leaving out a report from the same period makes the comparison unconfirmed. An earlier failure stays visible next to a later stable series. With a pinned release it also blocks a stable finding, because the build did not change.

`--out` writes a new `.html`, `.md` or `.json` file. The HTML file is self-contained and has no scripts. It lists the commands to open the original evidence but does not include that evidence. Review test names and observations before sharing.

## Use it from automation

A job can take `stamp` from the JSON preview and pass it on after a review of `blockers` and `tests`. Use the exit code and `finding` rather than the latest measurement. Run it to investigate a specific result. It is not a retry step for a release gate.

## Fix the cause

- **Different HTTP statuses.** Check service and gateway logs for the listed times.
- **Same status, different value.** Look for mixed replicas, caches or shared data. Assert a value that is fixed for a guest.
- **A browser check that comes and goes.** Compare the two runs. Wait for a visible state instead of a delay, and give the test its own data.
- **The same failure every time.** Fix the product or correct the expectation. More runs add nothing.
- **The same warning every time.** Choose **Review this warning** to see the observation at the affected screen size. Check how it affects a visitor. A repeated warning still needs a decision.

After a change, measure a new series. Do not add retries to the test or keep only the passing reports.
