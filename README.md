# QA Workbench

Test deployed websites, JSON APIs and built Android APKs, and keep the evidence on your own computer. Checks you save can run again for every release, from the browser or a terminal. Workbench can also verify local Git projects.

## Install and open

You need Linux or macOS, Chrome or Chromium, and Node 24 or 26. The minimum is Node 22.18. Run these commands from the checkout.

```sh
npm ci
npm start
```

Open the loopback address that the server prints. Use `npm start -- --port 0` if the default port is taken.

Run `node src/cli.ts doctor` to check the local setup. If it finds no browser, set `CHROME` to the executable path. To see a failing and a passing run without testing a real site, run `npm run demo`. It uses a bundled editor and needs no model or account.

## Test a deployed app

### A website or API

1. In **Apps**, paste the address, choose **Web page** or **JSON API** and select **Review test**.
2. Check the expected result and the name. If the address belongs to a site you already use, choose which app should own this test. Nothing has been sent to the site yet.
3. Choose **Save and run**. The report opens and shows the progress.

Only test addresses you are authorized to use. This first check visits as a guest. For a page it covers loading, layout, accessibility and browser errors at phone and desktop size. It does not try your sign-in, search or checkout. Add those next.

Open the site under **Apps** and choose **Add test**.

| Choice | Use it to |
| --- | --- |
| **Build a journey** | [Click, type and check](docs/journeys.md) step by step, using the words on the page |
| **New API test** | [Check the status, fields and speed](docs/independent-checks.md#build-an-api-test-without-a-model) of an endpoint |
| **Compare page with API** | [Confirm that a list on the page](docs/independent-checks.md#compare-a-page-with-its-api) matches its data |
| **Test a requirement** | Describe the expected behavior in your own words. Multi-step requirements need [a configured model](docs/agent-runs.md) |

The first three need no model. Journeys can use a [saved sign-in](docs/configuration.md#sign-in-with-an-isolated-account). More detail is in [Test a URL](docs/test-a-url.md).

### An Android app

Bring a signed, standalone APK that you trust. You need no source code, Android Studio or phone. Workbench runs the app on a fresh emulator on this computer, which must be Linux x86_64 with KVM or a Mac with Apple Silicon.

The first time, preview the setup and then install the missing tools.

```sh
node src/cli.ts android setup
npm run android -- --install
```

The first command installs nothing. If it lists `problems`, [fix those first](docs/android-native.md#set-up-the-host-once). The second asks you to review the [Android SDK terms](https://developer.android.com/studio/terms) before downloading the SDK, which can take several GB. Workbench prints its address after a bundled sample passes on a fresh phone. From then on, start with `npm run android`, which installs nothing.

**On a Mac, these commands let the Android SDK tools run as your account without a sandbox.** Use trusted builds and synthetic data only.

1. Open the printed address and choose your APK. Keep **Check the opening screen** and enter one full line exactly as the app shows it.
2. Confirm that you trust the build and choose **Review app**. Compare the package and SHA-256 with the build you expect.
3. Choose **Save and run**. The check runs once on a fresh offline phone and its report opens. It passes only if the app shows your line.

To reach a later screen without writing steps, choose **First test → Find a route**. Confirm that you trust the build, select **Choose a goal** and name the text or ID to reach. Choose **Review search**, then **Find and verify**. Workbench saves the route and replays it on another fresh phone. The result of that replay is the verdict. This needs no model. You can [let a model choose the controls](docs/android-exploration.md#let-a-model-choose-the-controls) if the local search finds no route.

To add your own taps and input, open the app under **Apps** and choose **New journey for this app**. After a release, [move its journeys to the new APK](docs/android-updates.md#in-the-web-app).

You can do the same from a terminal. On a Mac, first run `export QA_ANDROID_BACKEND=macos-hvf`. Replace `STAMP` with the `stamp` printed by the preview.

```sh
node src/cli.ts android add my-app --apk /path/to/app.apk --visible "Welcome"
node src/cli.ts verify --android my-app --plan
node src/cli.ts verify --android my-app --expect STAMP
```

For a staging build, [configure the approved endpoints](docs/android-staging.md). Attach the staging policy and pick the environment. Choose **Find a route** and specify the labels it may tap, or **Use a journey file** to supply your own steps. Workbench can follow native and [WebView steps](docs/android-webview.md), check the result on your backend and clean up even after failure. The [Quiet Hours sample](examples/android/hybrid/README.md) includes a signed APK build, sandbox sign-in and a desk reservation. The phone stays isolated. Apps need configurable test endpoints. A simpler [one-endpoint JSON mode](docs/android-driver.md#read-a-deployed-json-endpoint) is also available.

## Check a release

### In the app

1. Open the site under **Apps**. All its saved tests are selected.
2. If the site publishes a build ID, select **Check the release ID** so the report confirms which build was tested.
3. Choose **Run checks**. You can leave the page while it runs.
4. Open the report. It starts with what did not pass and links each test to its screenshots and measurements.
5. After a fix, choose **Run again**, review the same selection and choose **Start run**.

To cover several sites and Android journeys in one report, choose **Build a release suite** in **Apps**.

### From a terminal

This example registers a site, saves a page check and runs everything saved for that site. Replace the address with your own.

```sh
node src/cli.ts env add staging https://staging.example.com
node src/cli.ts smoke staging --save home-page
node src/cli.ts verify --environment staging --plan
node src/cli.ts verify --environment staging --expect STAMP --background
node src/cli.ts verify --result ID --wait --brief --junit junit.xml --out report.zip
node src/cli.ts verify --audit report.zip
```

The preview lists the tests and anything that would block them, without contacting the site. Pass its `stamp` on, and the run is refused if the selection has changed. Use the returned `id` to collect the result. `--junit` and `--out` never overwrite a file.

Use `qa smoke staging --path /delivery --save delivery` to include another page in the next check of `staging`. A test saved against a bare URL stays outside the site's release check. See [another path on a saved site](docs/test-a-url.md#another-path-on-a-saved-site).

### From a requirement to a repeatable check

For a saved website with [models enabled](docs/agent-runs.md), put the expected behavior in a text file. Choose a journey that is safe to run twice.

```sh
node src/cli.ts run staging --agent --widths 390 --requirement - --verify-as track-parcel < requirement.md
```

The agent tries the journey. Workbench saves the measured steps under a new name, then replays them in a fresh session without a model. The [receipt](docs/agent-runs.md#test-save-and-verify-with-one-command) links to the report. Its `outcome` is `pass` only if both attempts pass. Later deployment checks reuse the saved test.

### A report or a single run

| | Report | Single run |
| --- | --- | --- |
| Covers | Every test you selected | One check |
| Starts from | **Run checks**, **Save and run** in Test a URL or for a new APK, **Find and verify**, **Save and verify**, `run --verify-as`, **Run journey** for Android, a release suite, `verify` | A journey's **Save and run**, **Run once**, **Preview** on a saved test, `smoke`, `run`, `replay` |
| In **Results** | **Report**, **Android report** or **Suite report**. Website and API runs are inside | **Single run** |
| Use it to | Decide on a release | Try a test or investigate a failure |

A passing single run says nothing about the other saved tests. A report for a subset covers that subset only.

### Exit codes

Use the exit code of the command that collects the result to decide a CI job.

| Code | Meaning |
| --- | --- |
| 0 | Everything selected passed |
| 1 | A check measured a failure |
| 2 | Incomplete, blocked or invalid, including a failed export |
| 3 | Someone needs to review the evidence |
| 130 | Cancelled |

Code 0 from `--background` only means that the job was accepted. Code 0 from `--audit` means that the ZIP is intact, even if it describes a failed release. [Release checks in CI](docs/ci.md) provides a [tested script](examples/release-check.ts) and examples for GitLab, GitHub Actions and Jenkins.

## Read a result

| Result | Meaning |
| --- | --- |
| Passed | All required observations were reached and every measured check passed |
| Failed | A measured expectation failed. Any remaining gaps are still listed |
| Review | The evidence needs human judgment |
| Inconclusive | Evidence is missing, something was blocked or the run could not finish |
| Cancelled | The run was stopped. Earlier observations remain available |

Do not count an inconclusive result as a pass. A common cause is a page that loads fonts or scripts from another host. You can [allow that host](docs/test-a-url.md#what-runs) after checking that you trust it. An automated accessibility scan can find problems but cannot establish conformance.

If a check passes and fails on the same build, [measure its stability](docs/stability.md) with a fixed number of runs. Repeating it until it passes hides the problem.

## Find your way around

| Place | What you do there |
| --- | --- |
| **Apps** | Choose a site or Android app, add tests and start checks |
| **Results** | Follow running checks and read every report and single run. **Needs attention** lists open problems |
| **Tests** | Find saved tests across sites and group them in collections |
| **Workspace** | Open **Local projects** for Git, **Environment setup** for sites, sign-ins and permissions, and **Model settings** |

[Navigation](docs/navigation.md) covers keyboard use and where older pages moved.

## Reference

**Websites and APIs**

- [Test a URL](docs/test-a-url.md) and [verify a deployment](docs/deployments.md), including release IDs and page readiness
- [Build a web journey](docs/journeys.md)
- [API tests, page comparisons, files and downloads](docs/independent-checks.md)
- [Suggest checks from a response](docs/suggested-checks.md), [import public GETs from OpenAPI](docs/openapi.md) and [check that an API test can fail](docs/api-strength.md)
- [Reuse tests on another site](docs/reuse.md)

**Android**

- [Set up a local Android emulator on Linux or Apple Silicon](docs/android-native.md) or [connect to a separate Linux runner over SSH](docs/android-remote.md)
- [Register an APK and write journeys](docs/android-driver.md) or use the [journey editor](docs/android-journey-editor.md)
- [Explore a built APK and replay the result](docs/android-exploration.md)
- [Test a hybrid staging app](docs/android-staging.md) and [check WebView screens](docs/android-webview.md)
- [Move journeys to a new APK](docs/android-updates.md) and [compare repeated runs](docs/android-comparison.md)

**Releases and results**

- [Release suites](docs/release-suites.md), [CI](docs/ci.md) and [deployment history](docs/release-history.md)
- [Read, repeat and compare results](docs/results.md)
- [Collections](docs/collections.md)
- [Reports, audits and exit codes in detail](docs/verification.md)
- [Stability of a deployed check](docs/stability.md)

**Requirements and agents**

- [Test a requirement with agents](docs/agent-runs.md), [environment skills](docs/skills.md) and [evaluating a test](docs/evaluating-tests.md)
- [CLI guide for people and agents](docs/cli.md), the [portable agent skill](skills/qa-workbench/SKILL.md) and [exports for other tools](docs/agent-exports.md)

**Setup and internals**

- [Environments, test data, accounts and permissions](docs/configuration.md)
- [Architecture](docs/architecture.md) and [what the browser measures and why](docs/tool-evaluation.md)

## Test a requirement

Choose **Tests → Test a requirement**, enter an address or a saved site and paste the ticket or user story. With a model configured, **Plan and run** plans the checks, uses a real browser and reports on each criterion. Model providers can charge for this. They may receive the requirement, visible page text, tool output and measured evidence. Without a model you can [check quoted labels](docs/cli.md#check-visible-labels-without-a-model) or run the page smoke test.

If a coding agent does the testing, have it read `node src/cli.ts --skill`. It covers setup, evidence and retests.

## Verify a Git project

Open **Workspace → Local projects**, or register a trusted checkout from a terminal. Project checks need Linux with bubblewrap. On such a machine you can try them on Workbench itself.

```sh
node src/cli.ts project inspect .
node src/cli.ts project add .
node src/cli.ts project doctor qa-workbench
node src/cli.ts verify --out review.zip
```

Workbench tests a committed revision in private copies and repeats failures. Reports appear in **Results** next to your app reports.

- [Register projects, map tickets to checks and try patches](docs/projects.md)
- [Select checks from changed files](docs/changes.md) and [follow updates after commits land](docs/updates.md)
- [Check that the tests can fail](docs/verification.md#check-that-the-tests-can-fail) and [find where a regression started](docs/verification.md#find-a-regression-in-the-same-run), with more on [isolating it](docs/regression-isolation.md)
- [Work through acceptance criteria](docs/acceptance.md), [replay fixed inputs](docs/replay.md) and [notice changed test scripts](docs/recipe-drift.md)
- [A worked example with eight failures and three repairs](docs/field-study.md) and [Timekeeper coverage](docs/timekeeper-coverage.md)

## Local data

The server listens on IPv4 loopback. Configuration, saved tests and browser state default to `~/.config/qa-workbench/`. Evidence and usage receipts default to `~/.local/share/qa-workbench/`. XDG overrides and `QA_WORKBENCH_HOME` are supported. Android tools that Workbench installs stay in `~/.qa-workbench-tools/`. Keep these directories outside source control.

Use disposable data and authorized environments. A remote test contacts its target. Review test data, screenshots, scratch files and reports before sharing them. Delete a run from its options menu to remove its evidence. Minimal usage receipts are stored separately and include discarded previews.

## Development

```sh
npm run check
npm test
```

Tests use temporary workspaces, synthetic pages and local HTTP servers. When Pi is installed, an integration test exercises its tool interface with a loopback provider. Isolated script tests run where the required sandbox is available.
