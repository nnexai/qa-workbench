# Verify a deployment

Starting with a new address? Use [Test a URL](test-a-url.md).

Select **Runs → Test a deployment**. Choose a registered website. The list includes every saved test bound to that environment, even if it belongs to several collections or none. Review the host, account, screen widths and any [independent API checks](independent-checks.md). Save a test with **New web test** or [**Build a journey**](journeys.md) if the list is empty.

All tests are selected initially. **Ready only** excludes tests that need attention. Individual selections are useful for a smoke test. The report shows the selected scope. A pass for a subset covers that subset only. A test needing a model, a submission, a simulated setup, a withdrawn expectation or a stale plan cannot count as a deployment pass. Open **Review test** to check an individual plan.

Choose **Run checks** and leave the page if needed. The local worker runs fresh checks in order. **Runs** shows the report and the underlying browser and API attempts. A report links to its own evidence even when a newer test exists. Open [Deployment history](release-history.md) to see what regressed or recovered since earlier reports.

To check several sites and an Android app in one report, build a [release suite](release-suites.md).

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

If a check passes and fails on the same deployment, [measure it a fixed number of times](stability.md) with `qa stability` instead of repeating it until it passes.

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
