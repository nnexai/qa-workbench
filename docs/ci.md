# Release checks in CI

Give a runner one selection file and get back a result you can gate a release on. [`examples/release-check.ts`](../examples/release-check.ts) starts the run, waits for it, saves the reports, audits the saved ZIP and exits with the result. Copy nothing. It runs from the Workbench folder and uses only `qa verify`.

## Use a selection from the desktop app

If you normally open Workbench without setting `QA_WORKBENCH_HOME`, your sites and tests already live in the default workspace. Choose **Apps → Build a release suite → Review suite → Download selection**. From the Workbench checkout on that same computer, preview the file and run the selection.

```sh
node src/cli.ts verify --file ~/Downloads/qa-suite.json --plan
node examples/release-check.ts --default-workspace --file ~/Downloads/qa-suite.json --expect STAMP
```

Replace `STAMP` with the stamp printed by the preview. The report appears in **Results** and the script writes an audited ZIP, JUnit XML and `result.txt` under `qa-reports`. Use a new `QA_REPORTS` folder for the next run. The script refuses conflicting workspaces. A runner with a missing home will never fall back to this workspace automatically.

## Try it on a dedicated runner

You need Node 22.18 or later, Chrome, a site you may test and at least one saved test for it. [Test a URL](test-a-url.md) creates both.

1. Point the app and the script at the same Workbench home. This example uses a dedicated workspace for the runner.

   ```sh
   export QA_ROOT=/opt/qa-workbench
   export QA_WORKBENCH_HOME=/var/lib/qa-workbench
   node "$QA_ROOT/src/cli.ts" ui
   ```

2. Choose **Apps → Build a release suite**, review it and choose **Download selection**. Or write `release.json` yourself.

   ```json
   {
     "format": "qa.verify/v1",
     "title": "Release candidate 17",
     "deployments": [
       {
         "environment": "storefront",
         "tests": ["home-page", "service-status"],
         "release": { "source": "build", "path": "/build/id", "expected": "rc-17" },
         "waitSeconds": 120
       }
     ]
   }
   ```

   Use your own site and test names. Leave out `release` and `waitSeconds` if the site has no public build ID. Otherwise [register its source](deployments.md#check-the-deployed-release) first.

3. Preview it. This contacts no site. Exit 2 means a gap and 3 means the scope needs review. Resolve either one first.

   ```sh
   node "$QA_ROOT/src/cli.ts" verify --file release.json --plan
   ```

4. Run it.

   ```sh
   node "$QA_ROOT/examples/release-check.ts" --file release.json
   ```

The reports are in `qa-reports`. The folder must be new, so an old report can never pass for this one. Set `QA_REPORTS` to another name for the next run.

```text
Verification 0b6f8c1e-…

Result · fail · exit 1
Verification 0b6f8c1e-… · recorded as fail

  fail · environment/storefront
    service-status · Failed · Service is healthy · entry equals /healthy · HTTP 200 · 27 ms

report.zip · summary · audited after saving · SHA-256 4d93fb85…
junit.xml · 2 cases · 1 failed · 0 unverified · 0 not run
Details · qa verify --result 0b6f8c1e-… --brief
Reports · qa-reports
```

| File | Content |
| --- | --- |
| `result.txt` | The text above. It names every target, its release check and each problem |
| `junit.xml` | One case per check, for your CI system |
| `report.zip` | The offline report. Extract it and open `index.html` |

A target with a release check also names the release it was meant to have.

```text
  pass · environment/storefront
    Verified release rc-17 · matched before and after the tests
  inconclusive · environment/orders-api
    Expected release rc-18 · not verified · a different release before the tests
```

**Verified** covers the release ID only. The line above it has the test result. **Expected** means the ID was not proven, because a reading differed, was unusable or never happened, or because the script did not accept the result. The report never quotes the ID that a wrong site returned. The line is missing if a run stopped before it reached the target or left no readable result. [`releaseWindow`](release-suites.md#confirm-every-release-around-the-whole-suite) also names the targets that a stopped run never reached. A number of 13 to 19 digits appears as `[number]`, so use a shorter or lettered release ID.

The original verification stays in the Workbench home. Open it with the ID, in the app or with `qa verify --result ID`.

The ZIP is a summary without screenshots. To add them, set `QA_INCLUDE=evidence` for that job. They can show private data, so check who can download the job's files. If an evidence ZIP would be too large, the job exits 2 and the local report keeps everything. See [Verification](verification.md#read-and-audit-the-result).

## What to put in the selection

A suite takes up to 10 sites or APIs and 4 Android journeys. They run one at a time, Android first. [Release suites](release-suites.md) describes every option.

| Target | Entry | What a pass shows |
| --- | --- | --- |
| Website | `{ "environment": "storefront" }` | Every saved browser test passed on the deployed site, at its saved screen widths |
| JSON API | `{ "environment": "orders-api" }` | Every saved API test passed on real responses from the deployed service |
| Named build | Add `release` to either one | The site reported that release ID just before and just after its tests |
| Android app | `{ "android": "timer" }` | Every step of the journey passed on a new emulator with the registered APK |

- List `tests` to keep the scope fixed. Without the list, tests saved later join the run.
- Android uses the APK you [registered](android-driver.md) and never builds or downloads one. [Move the journey to the new APK](android-updates.md) before the job. Use a [configured Android host](android-native.md) with KVM on Linux or Hypervisor.framework on Apple Silicon. Pass the same SDK, JDK and backend settings to every job.
- The phone is offline unless the journey has an approved guest endpoint. A pass then says nothing about the app and the site working together.

The script takes any scope that `qa verify` takes.

```sh
node "$QA_ROOT/examples/release-check.ts" --environment staging
node "$QA_ROOT/examples/release-check.ts" --android timer,backup
node "$QA_ROOT/examples/release-check.ts" billing
```

For a [registered project](projects.md), Workbench tests the commit in that checkout and never fetches. Update the checkout before the job or pass `--ref COMMIT`. Project checks need Linux with Bubblewrap.

## Exit status

Use the exit status as the gate. CI systems differ in how they treat a report with errors.

| Exit | Meaning |
| --- | --- |
| 0 | Every selected target passed with current proof, both files were saved and the saved ZIP passed its audit |
| 1 | At least one measured failure |
| 2 | Not started, incomplete, blocked, missing proof, or a report that could not be saved or audited |
| 3 | Needs review |
| 130 | Cancelled |

A damaged or missing report turns a pass, a failure or a review into 2. The line **Not accepted** gives the reason.

A pass covers the selected tests only. The audit shows that the ZIP is complete and agrees with the result. It cannot show who made it. Two release ID readings cannot rule out a change and rollback between them.

## When a job is interrupted

The run belongs to a background worker and not to the CI job.

- **Cancelled job.** On SIGINT, SIGTERM or SIGHUP the script stops the run, keeps finished measurements, saves all three files and exits 130. This also works while the run is still starting. Repeated signals do no harm. If the run passes at that very moment, the job still exits 130.
- **Start unconfirmed.** If the command submitting the job is killed before returning an ID, the worker may already be running. The script exits 2 and never submits the selection again. Use `qa verify --list` to find the run, then `qa verify --result ID --wait` to collect it or `qa verify --stop ID` to stop it. If the ID arrived before the command died, the script can stop and collect that exact run. The job still exits nonzero.
- **Killed job.** Nothing can be saved after SIGKILL or a power loss. Once the script has an ID, `result.txt` says `not finished` and gives the commands to collect or stop the run. While that run is active, the same selection is refused.

Stopping usually takes seconds, but an emulator can take longer. Give the job a grace period, and a time limit above the longest expected run. One Android journey can take ten minutes.

## Set up the runner

Use a dedicated machine with one persistent user and one job at a time. Keep the Workbench home outside the CI checkout, or a clean checkout deletes the evidence. Set `QA_ROOT` and `QA_WORKBENCH_HOME` in the runner's service environment.

Registered commands run on this machine and saved sign-ins live in its home. Never let pull requests from forks use the runner.

Upload the reports even when the job fails. In these examples `release.json` is in the repository. They only attach files to the job.

GitLab

```yaml
release-check:
  tags: [qa-workbench]
  resource_group: qa-workbench
  script:
    - node "$QA_ROOT/examples/release-check.ts" --file release.json
  artifacts:
    when: always
    paths: [qa-reports/]
    reports:
      junit: qa-reports/junit.xml
```

GitHub Actions

```yaml
jobs:
  release-check:
    runs-on: [self-hosted, qa-workbench]
    concurrency: qa-workbench
    steps:
      - uses: actions/checkout@v4
      - run: exec node "$QA_ROOT/examples/release-check.ts" --file release.json
      - uses: actions/upload-artifact@v4
        if: always()
        with:
          name: qa-reports
          path: qa-reports/
          if-no-files-found: error
```

Jenkins

```groovy
environment { QA_REPORTS = "qa-reports-${BUILD_NUMBER}" }
stages {
  stage('Release check') {
    steps { sh 'exec node "$QA_ROOT/examples/release-check.ts" --file release.json' }
  }
}
post {
  always {
    junit testResults: "qa-reports-${BUILD_NUMBER}/junit.xml", allowEmptyResults: false
    archiveArtifacts artifacts: "qa-reports-${BUILD_NUMBER}/*"
  }
}
```

`exec` replaces the shell, so a signal for the job reaches the script. Without it, some runners signal only the shell. A runner that keeps its workspace needs a new `QA_REPORTS` name for each job, as in the Jenkins example.

If you saved the earlier `release-check.sh` from this page, replace it with the command above. The arguments, `QA_REPORTS`, `junit.xml` and `report.zip` are the same. `result.txt` replaces `brief.md`, which could quote page text in the job log.

## Read the XML

Each target is a suite. Each check, saved test or Android step is a test case. Names stay the same between runs, so CI history can follow them. The original counts of individual project tests are in `qa.examples.passed`, `qa.examples.failed` and `qa.examples.skipped`.

| Workbench result | JUnit |
| --- | --- |
| Passed with current proof | Passing case |
| Measured failure | `failure` |
| Review, incomplete, blocked, cancelled, withdrawn or lost proof | `error` |
| Different release before or after the tests | `error` named `Overall result`. Tests that did not run are errors too |
| Android journey not registered, or phone setup missing | `error` named `Overall result` |
| Android step after the step that stopped the journey | `skipped`, always next to a failure or an error |
| Acceptance criterion without a check | `error` named after the criterion's position |
| Missed deliberate fault, or none registered | `error` |
| Target with no results | One `error` named `Overall result` |

- One problem gives one entry. A criterion that fails because its check failed is not repeated. A separate problem, such as a commit that changed during the run, gets its own `Overall result` entry.
- `type` holds a stable cause such as `qa.fail`, `qa.review` or `qa.coverage-gap`. The body lists failed test names, screen widths, HTTP status, the commands to inspect the evidence and the next step.
- `qa.release.expected`, `qa.release.before` and `qa.release.after` hold the release check. `qa.android.version` and `qa.android.apk.sha256` name the tested app.
- `qa.excluded.checks` and `qa.excluded.tracked-edits` name what the result does not cover.
- `time` is the measured duration, including repeats and comparisons. It is 0 where Workbench has no separate timing, such as single Android steps.

You can also export the XML without the script. Add `--junit NEW.xml` to a short check, or to an earlier result.

```sh
qa verify billing --junit junit.xml
qa verify --result ID --wait --junit junit.xml
```

Exporting an old result checks its evidence again and repeats no test. A recorded pass with missing evidence becomes an error. An interrupted run or a changed record gives a file with errors and exit status 2. A run that is still active gives no file unless you add `--wait`. Existing files are never overwritten.

## Before you share it

`junit.xml`, `result.txt` and the job log leave out observed and expected page values, response bodies, screenshots, requirement text, logs and commands. Links, addresses, common credential formats and host folders are replaced and long text is cut. Test names, titles, deployment hosts, commit IDs and package names remain. Pattern matching cannot recognize every secret, so keep private data out of test names.

`report.zip` holds more detail, even as a summary. It can quote page text and API values. See [Verification](verification.md#read-and-audit-the-result) before publishing it.

The open report in `qa ui` has the same XML under **JUnit XML for CI**.
