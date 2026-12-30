# Reuse tests on another site

Use the guest checks you saved for one website on a second one, such as staging and production. Workbench saves separate tests for the second website after you review them. Both websites must already be registered under **Workspace → Environment setup**.

1. Open **Apps**, choose the first website and select **Reuse on another site**.
2. Choose the destination. The list shows which saved tests fit it and why the others do not.
3. Select the tests and choose **Review selection**. The review shows both addresses, the name of each new test, its endpoints and every step it will take on the destination.
4. If a selected test does not fit, nothing can be saved. Leave it out explicitly or resolve the reason and review again.
5. Save the tests with the button that names their number and the destination. Then choose **Preview both sites in one suite**. This opens a [release suite](release-suites.md) with exactly these tests for both websites. Nothing runs until you start it.

Reviewing and saving read local files only. Neither website is contacted.

## What saving does

- It adds tests for the destination. Tests on the first website, both setups and existing tests stay unchanged. If a name is taken, the new test gets another one and the review says so.
- All reviewed tests are saved, or none. If either website or a selected test changed after the review, the save is refused and you review again.
- The new tests are independent. Later edits on one website do not carry over to the other.
- A test that already exists on the destination with the same checks is kept and used. Repeating a review does not create duplicates.

## What fits

Page smoke tests, page checks, [journeys](journeys.md), [API checks](independent-checks.md) and [page and API comparisons](independent-checks.md#compare-a-page-with-its-api) can be reused if they run as a guest and are ready on the first website.

| Requirement | Why |
| --- | --- |
| The start addresses have the same path and query. | Every browser test and every check of the start address begins there. |
| Each named endpoint exists on the destination with the same name, path and format. | Registering an endpoint is a separate decision. Workbench never adds one for you. |
| No account, saved data, skill, model, script, custom check or local source. | These belong to one website's setup and are never copied. |
| No submission, no click on a control such as Pay or Delete, and no click on a control without a readable name. | The effect on the destination must be clear from the review. |
| For journeys, neither website has browser interaction paths. | A journey could then change data. Smoke tests and comparisons only read, so they still fit. |

## Settings that stay different

The review lists differences that can affect a result, including the ready selector, locale, time zone, asset hosts, read-only POST paths and screenshot masks. The destination's own settings always apply. A reused test never starts taking screenshots if the original took none.

Expected values are copied word for word. If the text names the first website's host, the review points it out. Change such a test on the destination after saving.

## From the terminal

```sh
# See what fits. This gives no stamp.
qa reuse staging --to production
# Review an exact selection.
qa reuse staging --to production --tests home-page,service-status
# Save it and write one suite for both websites.
qa reuse staging --to production --tests home-page,service-status --expect STAMP --out qa-suite.json
qa verify --file qa-suite.json --plan
```

`--all` selects every saved test for the first website. Add `--json` for every step, endpoint, note and reason. The exit status is 2 if a selected test cannot be reused.

## Limits

- A matching path does not prove that both websites run the same application. Read the steps and run the suite to find out.
- Following a link or searching can still have an effect on a server that changes data on a GET request. Workbench cannot detect this.
- Up to 200 tests at a time. Android journeys are not covered.
- If the computer stops during a save, some of the tests can remain. Review the same selection again to save the rest.
