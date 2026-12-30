# Group work in collections

Use a collection to group saved tests and runs by requirement, feature or release. A collection can span environments. An environment holds the address, permissions and test data for one site.

To decide on a release of one site, use a [deployment check](deployments.md). It includes every saved test for that site, even tests outside all collections. Running a collection starts its tests one after another and files each as a single run.

## Fill a collection

- Open **Tests → Collections** and choose **New collection**, or use **Add to collection** on a result or saved test. **Manage collection** adds past runs in bulk.
- Choose **Test a requirement here** to file a new run in the collection. Use **Save as test** to make its plan reusable.
- A batch files its results only in the collection where you started it. **Preview** in a collection preselects that collection. Starting from **Saved tests** or repeating a run inherits its collections by default. You can change the selection before starting.
- Adding a saved test leaves its earlier runs where they were. Removing a collection keeps the tests and evidence.
- Filter **Results** or **Saved tests** by a collection. For the rest, choose **Not in a collection** in **Results** or **Unassigned** in **Saved tests**. Under **Saved tests** you can also filter by app, last result or kind. **Run together** opens the app with just the visible tests selected.

## Run its tests

- **Run saved tests** checks all selected plans, then runs them one at a time. A failed test leaves the remaining tests in the queue. Stopping a test stops the batch. Select agent tests explicitly. Submissions always need an individual preview and approval.
- **Run remaining** includes new or updated tests alongside unresolved results and leaves current passes alone. The picker shows which plans need attention before they can run.
- **Recheck** repeats only the failed, inconclusive or review results. Each new result links to the earlier evidence.
- **Review plan** appears on a test whose setup changed. Check its target, permissions, data and skills. **Update saved test** keeps the name and collection memberships. Earlier runs remain available, and the new version needs its own result.

The summary uses the latest completed run of each saved test in this collection. The full request, environment revision and prepared files must match. Running a saved test by name counts only for that test, even when another saved test has the same instructions. Cancelled or running attempts leave the prior result in place. A test with no matching result is untested.

## Read the history

- **By requirement** shows the latest completed result per site. **All runs** shows the timeline. Expand earlier runs at a site to see how its result changed.
- Matching uses the full description. When versions start with the same sentence, a distinguishing criterion appears below the heading if available. Widths, data and methods can vary, so check the linked run before using a result as sign-off.
- Each requirement links to the most recent earlier result for each different outcome. It also links to the nearest earlier run that planned screen sizes missing from the latest run. A passing phone replay leaves earlier desktop evidence separate. Agents get the same links in `collection show` under `requirements[].latest[].otherResults` and `earlierWidths`.
- **Run insights** finds recurring failures, regressions after a pass and checks that still lack a comparable result. Open the two observations behind a suggestion, or compare time and model usage across execution modes.
- **Export results by requirement** and **Export saved tests** are covered in the [export guide](agent-exports.md#export-a-collection).

## From a terminal

```sh
qa collection create "Search and filters"
qa smoke control --save opening --collection search-and-filters
qa collection add search-and-filters --run latest
qa collection preview search-and-filters --json
qa collection run search-and-filters --json
qa collection status search-and-filters --json
qa collection preview search-and-filters --remaining --json
qa collection run search-and-filters --remaining --json
qa collection run search-and-filters --recheck --json
qa collection show search-and-filters --json
qa list cases --collection search-and-filters --json
qa metrics --collection search-and-filters
```

Use the ID returned by `collection create`. Renaming a collection preserves it. The CLI runs local tests by default. Add `--agent` to include tests with saved agent plans. The batch result lists each run ID, its verdict and any excluded tests. `collection remove ID --run RUN_ID` and `collection remove ID --case NAME` remove a single membership.

`collection status` returns a `qa.collection.status/v1` summary with recent results per saved test. A changed environment or recipe makes a result `stale`. A correction on the latest expectation marks it `withdrawn`. Review the setup or update the saved test before using that evidence again.

`--recheck` selects current failures, inconclusive results and reviews. `--remaining` also selects eligible tests without a matching result. Its preview lists the queue in `items` and blockers in `skipped`. Add `--agent` to both commands to include saved agent plans. A preview makes no model calls. Only the run authorizes them.

With nothing to run, either mode preserves the last batch and returns empty `items`. The `before` field links a recheck to the earlier run and verdict. Completed batches report model calls, tokens and available costs in `usage`. A passing subset still exits with code 2 when untested, stale, withdrawn or unavailable tests remain. So does a batch without failures that skipped tests.

The local index contains names, notes and references to results. It stays outside exported evidence.

## Damaged or newer files

If a saved file is damaged or needs a newer runner, **Saved tests** shows its name. Other results stay available. Run the readable tests from a collection, or use **Manage collection** to remove a reference without deleting the file.

The CLI reports names in `doctor --json` under `unavailableCases`. `list cases --json` prints the readable tests and exits with code 2 if the selection is incomplete. `collection status` counts `unavailable` separately from `untested`. A full batch that encounters an unreadable test stops before starting. Use `--remaining` to skip that test and run eligible work.
