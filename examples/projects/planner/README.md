# Family Week Planner

From the Workbench directory, register the local planner and select the check you want. The default checks remain `storage`, `identity` and `carry`.

```sh
export QA_WORKBENCH_HOME="$(mktemp -d)"
qa project add ../todo --id planner
qa work run planner --checks carry --summary
qa work run planner --checks routine --summary
```

Workbench builds the frontend in a disposable Git archive using Node 20 and the two packages’ installed dependencies. Each browser case starts the real backend on an ephemeral loopback port and seeds a fresh SQLite database with Alex, Sam and one task group. Two isolated Chrome contexts use 390 px and 1280 px viewports. The checks cover the web app, local event delivery and stored data. They exclude physical phones, household data, upgrades of old databases and deployed services.

## Carry a task into the new year

The browser clocks start in ISO week 1 of 2027. Alex creates an unfinished task in week 53 of 2026 at 390 px and Sam carries it forward at 1280 px.

- The first test checks live completion, reload and reopening. A separate read-only SQLite connection verifies the original, copy, assignee, completion and audit history. Screenshots 01–02 and `task-history.json` show the results.
- The second test checks that Alex’s carry-over button disappears within three seconds of the copied task appearing. Screenshots 03–04 and `carry-over.json` compare the live view with a reload and count stored copies.

On planner revision `90cd400`, the live view still offers the copied task until reload. The second test reports this as a failure.

## Plan a recurring chore from two weeks

The optional `routine` check starts on 2 January 2035. Alex uses the mobile routine editor to schedule a fortnightly chore and picks it in week 1. Sam is already planning week 2. A separate shopping task shows that week 2 has loaded before the test checks for missing offers. These are manual picks in future weeks. Automatic creation during the actual due week is outside this check.

- `routine/move` verifies that Sam moves the same task to week 2, completes it, and can pick a distinct task for week 3. Two screenshots and `routine-periods.json` show the task IDs, periods, completion and audit trail.
- `routine/live` gives Sam’s offer three seconds to disappear after Alex completes the chore and to return after Alex reopens it. The test reloads Sam’s view after each observation. The paired screenshots and `routine-live.json` compare both states with the received events and a read-only database query.

On `90cd400` the move passes. Sam receives both completion events, yet the completed chore remains available and the reopened chore stays hidden. Reloading corrects each view.

### Deliberately offer the same chore twice

```sh
qa work run planner --checks routine --patch examples/projects/planner/duplicate-offer.patch --summary
```

The patch lets an existing task appear as a suggestion in its own week. Compare `routine/move` in the modified copy and reference. The modified copy should fail with a visible extra offer in `routine-moved.png` and a populated `duplicateOffers` array. The existing `routine/live` failure prevents using the full check as a clean calibration reference on this revision.
