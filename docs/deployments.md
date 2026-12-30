# Verify a deployment

Starting with a new address? Use [Test a URL](test-a-url.md).

Select **Apps**. Start with a URL, a release suite or an Android app, or choose a registered website. Each website shows its web and API tests, how many failed and when they last ran. With more than eight, search by name or host, or filter to the ones that need attention.

Open a website to see its tests. The list includes every saved test bound to that environment, even if it belongs to several collections or none. Review the host, account, screen widths and any [independent API checks](independent-checks.md). Choose **Add test** for **Test a requirement**, [**Build a journey**](journeys.md), **New API test** or a page and API comparison. An empty site shows these choices directly. For APIs, you can also [import tests from an OpenAPI document](openapi.md).

To check that a list on the page agrees with its data, choose [Compare page with API](independent-checks.md#compare-a-page-with-its-api). The saved test joins this list and runs in the same report.

All tests are selected initially. **Select all** clears or restores the list. **Ready only** excludes tests that need attention. Individual selections are useful for a smoke test. The report shows the selected scope. A pass for a subset covers that subset only. A test needing a model, a submission, a simulated setup, a withdrawn expectation or a stale plan cannot count as a deployment pass. Choose **Preview** beside a test to check its plan, or **Edit** to change the steps of a journey.

### Work with a long list

With more than eight tests, search by name or requirement, or filter by last result, type, blocked tests or a collection. A filter changes what you see, not what is selected. Hidden tests keep their selection and still run. **Select only these** narrows the check to the filtered tests. For example, filter to **Failed last run** and choose **Select only these** to repeat only the failures.

Choose **Run checks** and leave the page if needed. On a phone or narrow window the button stays at the bottom of the screen, and **Options** jumps to the report title, release ID and stability check. The local worker runs fresh checks in order. **Results** shows the report and the underlying browser and API attempts. A report links to its own evidence even when a newer test exists. Open [Deployment history](release-history.md) to see what regressed or recovered since earlier reports.

To check several sites and Android journeys in one report, build a [release suite](release-suites.md). A suite can also [confirm every release ID](release-suites.md#confirm-every-release-around-the-whole-suite) before its first test and after its last.

To cover a second website with the same guest checks, choose [Reuse on another site](reuse.md).

## What needs attention

**Results → Needs attention** lists recent reports that failed, need review, were interrupted or have no conclusive result. Once newer reports answer every outstanding check, the old report leaves the list. Separate reruns can answer different checks. The latest qualifying result for each check counts. A newer failure or review stays on the list with its own evidence.

A newer result counts only if it answers the same question.

- **Same target and definition.** An edited test or Android journey does not settle a failure of the earlier version, even under the same name. Saving a test again without a change is fine for a deployment check. In a collection, any new save starts over. When a report identifies a release or APK, only that build or a more recently seen build can settle the failure. Workbench uses the first time it saw each build in report history, including reports that were stopped or returned no usable result. Version strings and digests have no implied order.
- **Confirmed release.** If a release check has no matching reading after the tests or at the end of the suite, its passes and reviews do not count. The checks in that report stay open too. A measured failure still counts.
- **Later measurement.** The newer report must start after the older one ended. A test skipped for setup review cannot settle an earlier failure. A stopped report settles nothing. Its measured failures still need an answer. An interrupted report can be settled by a matching report that started after it.
- **Unchanged record.** A saved report that no longer matches its digest or its request settles nothing. It is listed itself, even if it was recorded as a pass, until you remove it with `qa verify --remove ID`.

An interrupted report waits for every test it was going to run. If a target was blocked before its tests could be listed, any later result for that target settles it, unless you had named the tests. Reports saved by earlier versions do not include test definitions, so their website and collection tests are matched by name. Android reports always include the journey.

Projects are matched by check ID on the same branch. A private patch trial cannot settle a failure of committed code.

The list shows what was recorded. It checks each saved record but opens no screenshots, runs or project files. Opening a report checks that evidence again and can weaken the result. For a comparison based on evidence, use [Deployment history](release-history.md). If you retire a test or replace it on purpose, remove the old report to clear it.

## Repair a stale ready selector

An environment can name a [ready selector](configuration.md). Browser tests start only after its first match is visible. If a redesign removes that element, every browser test is held even though the site works.

1. Open the site under **Apps** and choose **Check page readiness**. The link is below the test list, or at the top when a browser test could not finish. This page reads local settings only.
2. Choose **Diagnose page**. Workbench opens the site as a guest at each environment width and at the widths of its current saved tests, up to eight. The usual origin and write limits apply. It clicks nothing and saves no page content.
3. Choose a suggestion or enter your own CSS selector, then **Test replacement**. Fresh guest pages use the same wait as a test run. The selector must match one visible element at every width and stay after the page settles.
4. Review the current and new selector and the affected tests, then approve.

Suggestions use developer-chosen names such as `data-testid`, an ID, a form or field name, or a class. They never quote page text, labels or values. Generated names, record numbers, areas matching `masks`, loading and error areas, dialogs, empty app containers and elements that cover the whole page are left out. Headers, footers and elements already present before an app loads are offered only when nothing stronger exists. The outlines show position only.

A broken release loses its elements too. Workbench offers no replacement for an HTTP error, blank page, redirect to a sign-in page, unreachable address or data response. Script errors and failed requests appear next to the result. Confirm that the site looks right before replacing the selector.

### Effect on saved tests

The selector is part of every saved plan for the environment, including API tests. Changing it marks them all as out of date. The review lists each test. A test can stay current only if its rebuilt plan is identical apart from its revision. Its steps, expected results, account and widths are never edited.

Guest and API tests covered by the check are selected. Tests that sign in, use a setup skill or run at a width the check did not open start unselected because the check has not seen that page. You can include them. If the element is missing there, they stop before their first check. Submissions, withdrawn expectations and tests that already needed attention keep their own review.

An approval lasts 15 minutes and works once. Any change to the environment or its saved tests cancels it. Approval also waits until running tests finish. Afterwards, choose **Continue to deployment check** and run the tests. Updating them is not a new result. To repeat an older deployment report, create a new selection.

To set a selector without this check, use `qa env update NAME --ready SELECTOR` and review each saved test.

## Release job

On a machine with the registered environment, preview the exact selection before starting. The preview does not open the target or invoke a model. Review the returned stamp and keep the returned job ID.

```sh
qa verify --environment staging --tests sign-in-page,service-status --plan
qa verify --environment staging --tests sign-in-page,service-status --expect STAMP --background
qa verify --result ID --wait --include evidence --out staging.zip
qa verify --audit staging.zip
```

For an unattended job with a JUnit report, use the script in [Release checks in CI](ci.md).

Omit `--tests` to cover the full environment. With selected tests, an unknown name or a test belonging to a different environment blocks the request. `--title` names the report and is part of the preview. Keep it identical in both calls. To use a file instead, pass `--file deployment.json` with this content.

```json
{
  "format": "qa.verify/v1",
  "environment": "staging",
  "tests": ["sign-in-page", "service-status"],
  "title": "Release candidate 17"
}
```

Use `qa verify --repeat ID --plan` for another build on the same host. Review a new selection if the saved scope changed. Keep the environment stable while running. A title alone does not establish a deployed revision. Include an independent check of your application's release identifier when that matters.

The final command that collects the result exits 0 for pass, 1 for a measured failure, 2 for incomplete work or a blocked export, 3 for review and 130 for cancellation. An archive audit checks integrity independently of the verdict. The default summary archive omits screenshots. Treat the full evidence ZIP as sensitive, especially for signed-in tests. See [verification](verification.md) for all result and export options.

## Diagnose an unstable result

If a check passes and fails on the same deployment, [measure it a fixed number of times](stability.md) with **Measure stability** or `qa stability` instead of repeating it until it passes.

## Check that an API test can fail

A passing API test may still miss a removed field or an error message sent with HTTP 200. Choose **Check reliability** beside the test, or use [`qa api-strength`](api-strength.md).

## Check the deployed release

If the site publishes a stable public build identifier, select **Check the release ID** and choose its registered endpoint, JSON pointer and expected value. In a release job these same settings look like this.

```sh
qa source add staging build --path /version.json --format json
# Review the selection without contacting the site.
qa verify --environment staging --release rc-17 --release-source build \
  --release-path /build/id --wait-seconds 120 --plan
# Supply the stamp from that preview.
qa verify --environment staging --release rc-17 --release-source build \
  --release-path /build/id --wait-seconds 120 --expect STAMP --background
qa verify --result ID --wait --out rc-17.zip
qa verify --repeat ID --release rc-18 --plan
```

For file-based submissions, add `"release": {"source":"build","path":"/build/id","expected":"rc-17"}` and optionally `"waitSeconds":120` alongside `"environment"`. In CLI shorthand, the defaults are the starting URL (`entry`) and the pointer `/version`.

The source must be a same-site guest JSON response with HTTP 200. Only use a public version, commit or tag. The expected identifier and field pointer appear in the report. Workbench never includes the observed value from the release check. A missing or malformed response, a login page and redirects cannot satisfy it. The field may be text or a safe whole number and compares exactly.

With a wait between 1 and 600 seconds, Workbench can retry a different version, HTTP 404 or a 5xx response during rollout. It never retries a side effect or a failed test to obtain a pass. Without a matching initial reading the suite stays blocked. A different or missing final reading prevents a pass and preserves the individual measurements. A measured failure remains a failure. Stop during the wait to leave the test endpoints untouched.

These two samples establish what the configured endpoint served at those times. They cannot rule out mixed replicas, a cached response, or a switch and rollback between samples. Use an uncached version route tied to the same deployment. For different releases update the expected ID explicitly. Repeating without `--release` keeps the original value.

### Test a different release

**Run again** always checks the release named in the report. If the site has moved on, no test starts. Choose **Test a different release** in that review or on the report. The app page opens with the same tests, endpoint and JSON pointer. The release ID is blank, and **Run checks** stays off until you enter it. If a test from the report no longer exists, nothing is selected until you choose. Check **Wait for rollout** as well, since it can return to **Check immediately**.

A suite keeps its release IDs together. To check other releases, build a new [release suite](release-suites.md).
