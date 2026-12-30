# Verify a deployment

Select **Runs → Test a deployment**. Choose a registered website. The list includes every saved test bound to that environment, even if it belongs to several collections or none. Review the host, account, screen widths and any [independent API checks](independent-checks.md). Save a test with **New web test** if the list is empty.

All tests are selected initially. **Ready only** excludes tests that need attention. Individual selections are useful for a smoke test. The report shows the selected scope. A pass for a subset covers that subset only. A test needing a model, a submission, a simulated setup, a withdrawn expectation or a stale plan cannot count as a deployment pass. Open **Review test** to check an individual plan.

Choose **Run checks** and leave the page if needed. The local worker runs fresh checks in order. **Runs** shows the report and the underlying browser and API attempts. A report links to its own evidence even when a newer test exists.

## Release job

On a machine with the registered environment, preview the exact selection before starting. The preview does not open the target or invoke a model. Review the returned stamp and keep the returned job ID.

```sh
qa verify --environment staging --tests sign-in-page,service-status --plan
qa verify --environment staging --tests sign-in-page,service-status --expect STAMP --background
qa verify --result ID --wait --include evidence --out staging.zip
qa verify --audit staging.zip
```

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
