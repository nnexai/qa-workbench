# Release checks in CI

Run Workbench on a runner you manage and hand the result to your CI system as JUnit XML. The exit status decides the job. The XML shows which check needs attention.

## Prepare the runner

Workbench uses the projects, environments and saved tests registered on that machine. Use a dedicated runner with one persistent user account and one job at a time. Install Node 22.18 or later and Chrome. Project checks need Linux with Bubblewrap.

Run these once as the runner's user. Replace the paths, IDs and names with your own.

```sh
export QA_ROOT=/opt/qa-workbench
export QA_WORKBENCH_HOME=/var/lib/qa-workbench
node "$QA_ROOT/src/cli.ts" project add /srv/checkouts/billing --id billing
node "$QA_ROOT/src/cli.ts" doctor
node "$QA_ROOT/src/cli.ts" verify billing --plan
node "$QA_ROOT/src/cli.ts" verify --environment staging --plan
```

A plan exits 2 for a gap and 3 for a scope that needs review. Resolve those before you rely on the job. Keep the Workbench home outside the CI checkout, or each clean checkout deletes the evidence.

Registered commands run on this machine and saved sign-ins live in its home. Never let pull requests from forks use the runner.

Workbench tests the commit in the registered checkout and never fetches. Update that checkout before the job, or pass `--ref COMMIT` for one project. The report names the measured commit in `qa.commit`.

## Run the check

Save this as `release-check.sh`. Pass it the same scope you would give `qa verify`. It starts a background run, waits for the result, writes the report and returns the original exit status. If the CI system sends a termination signal, the script stops the run and still collects its report.

<!-- release-check -->
```bash
#!/usr/bin/env bash
set -uo pipefail
: "${QA_ROOT:?Set QA_ROOT to the Workbench folder}"
: "${QA_WORKBENCH_HOME:?Set QA_WORKBENCH_HOME to the persistent Workbench home}"
qa() { node "$QA_ROOT/src/cli.ts" "$@"; }
field() { node -e 'const v = JSON.parse(require("fs").readFileSync(0, "utf8"))[process.argv[1]]; if (!v) process.exit(1); console.log(v)' "$1"; }

# A new folder per job. Workbench never overwrites a report.
reports="${QA_REPORTS:-qa-reports}"
mkdir "$reports" || exit 2

job="$(qa verify "$@" --background --json)" || { echo "$job" >&2; exit 2; }
id="$(printf '%s' "$job" | field id)" || exit 2
echo "Verification $id"

stop() { trap '' INT TERM; qa verify --stop "$id" --json >/dev/null 2>&1; }
trap stop INT TERM

qa verify --result "$id" --wait >/dev/null 2>&1 &
wait "$!"
trap '' INT TERM

qa verify --result "$id" --wait --brief --junit "$reports/junit.xml" --out "$reports/report.zip" >"$reports/brief.md"
status=$?
cat "$reports/brief.md"
exit "$status"
```

```sh
bash release-check.sh billing
bash release-check.sh --environment staging
bash release-check.sh --file release.json
```

The first `wait` can end early when a signal arrives. The final command always waits for the recorded result, so a stopped run is reported as cancelled. Give the CI job a longer time limit than the check budget plus time for repeats.

For a short check you can run everything in one command. Interrupting it cancels the work and still writes the file.

```sh
qa verify billing --junit junit.xml
qa verify --result ID --wait --junit junit.xml
```

`--junit` works with `--out` and `--brief`. Existing files, missing folders and one name for both outputs are refused before any check starts. Without `--brief` the JSON includes `junit.saved` and the counts.

## Publish the report

Keep the script's exit status as the gate. Upload the reports even when it fails, and treat a missing file as an error. These snippets only attach files to the job.

GitLab

```yaml
release-check:
  tags: [qa-workbench]
  resource_group: qa-workbench
  script:
    - bash release-check.sh --environment staging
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
      - run: bash release-check.sh --environment staging
      - uses: actions/upload-artifact@v4
        if: always()
        with:
          name: qa-reports
          path: qa-reports/
          if-no-files-found: error
```

Jenkins

```groovy
post {
  always {
    junit testResults: 'qa-reports/junit.xml', allowEmptyResults: false
    archiveArtifacts artifacts: 'qa-reports/*'
  }
}
```

Set `QA_ROOT` and `QA_WORKBENCH_HOME` in the runner's service environment. A runner that keeps its workspace between jobs needs a fresh `QA_REPORTS` folder each time.

## Read the XML

Each target is a suite. Each check, saved test or Android step is a test case. Names stay the same between runs, so CI history can follow them. The original counts of individual project tests are in `qa.examples.passed`, `qa.examples.failed` and `qa.examples.skipped`.

| Workbench result | JUnit |
| --- | --- |
| Passed with current proof | Passing case |
| Measured failure | `failure` |
| Review, incomplete, blocked, cancelled, withdrawn or lost proof | `error` |
| Acceptance criterion without a check | `error` named after the criterion's position |
| Missed deliberate fault, or none registered | `error` |
| Android step after the step that stopped the journey | `skipped`, always next to a failure or an error |
| Target with no results | One `error` named `Overall result` |

- One problem gives one entry. A criterion that fails because its check failed is not repeated. A separate problem, such as a commit that changed during the run, gets its own `Overall result` entry.
- `type` holds a stable cause such as `qa.fail`, `qa.review` or `qa.coverage-gap`. The body lists failed test names, screen widths, HTTP status, the commands to inspect the evidence and the next step.
- `qa.excluded.checks` and `qa.excluded.tracked-edits` name what the result does not cover.
- `time` is the measured duration, including repeats and comparisons. It is 0 where Workbench has no separate timing, such as single Android steps.
- Exporting an old result checks its evidence again. A recorded pass with missing evidence becomes an error. No test is repeated.
- An interrupted run or a changed record gives a file with errors and exit status 2. A run that is still active gives no file. Add `--wait`.

The exit status is 0 for pass, 1 for failure, 2 for incomplete work or a failed export, 3 for review and 130 for cancellation. CI systems differ in how they treat a report with errors or one they cannot read, so keep the exit status as the gate.

## Before you share it

The XML leaves out observed and expected page values, response bodies, screenshots, requirement text, logs and commands. Links, addresses, common credential formats and host folders are replaced, control characters are removed and long text is cut. Test names, titles, deployment hosts, commit IDs and package names remain. Pattern matching cannot recognize every secret, so keep private data out of test names. The ZIP holds more detail. See [Verification](verification.md#read-and-audit-the-result) before publishing it.

The open report in `qa ui` has the same file under **JUnit XML for CI**.
