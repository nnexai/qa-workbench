# Family Week Planner

From the Workbench directory, register the local planner and select the check you want. The default checks remain `storage`, `identity` and `carry`.

```sh
export QA_WORKBENCH_HOME="$(mktemp -d)"
qa project add ../todo --id planner
qa work run planner --checks carry --summary
qa work run planner --checks routine --summary
qa work run planner --checks meals --summary
qa work run planner --checks daily-live --summary
qa work run planner --checks meal-conflicts --summary
```

Workbench builds the frontend in a disposable Git archive using Node 20 and the two packages’ installed dependencies. Each browser case starts the real backend on an ephemeral loopback port and seeds a fresh SQLite database with Alex, Sam and one task group. Alex uses a 390 px Chrome viewport. In two-person cases Sam uses a separate 1280 px browser context. The checks cover the web app, local event delivery and stored data. They exclude physical phones, household data, upgrades of old databases and deployed services.

## Carry a task into the new year

Use `qa verify planner --affected --plan` to see which additional journeys the latest changes select. For example, a shared state change selects routines, meals, the first live edit and concurrent undo. `qa verify planner --patch proposed.patch` tries a proposed fix privately and compares all selected checks against the same unmodified commit. The profile keeps an explicit review hold for database upgrade changes.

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

## Plan meals on both sides of New Year

The optional `meals` check starts on 5 January 2027. A read-only SQLite connection checks meal details and the history of who changed each status.

- `meals/weeks` plans different dishes for Monday 28 December and Monday 4 January. Sam opens the January meal, marks it cooked and edits the calories and note. Alex must see the edit live and after reloading. Sam checks that December’s meal is intact. See `meal-december.png`, `meal-january.png` and `meal-weeks.json`.
- `meals/undo` uses the quick status button and **Rückgängig**. The cook, dish, calories and note must survive both steps and a reload. See `meal-undo.png` and the three database snapshots in `meal-undo.json`.

Run `qa work calibrate planner --controls drop-calories` to check the detector. This deliberately clears calories when a status-only edit omits them. On `90cd400` only the undo case fails in both modified copies. Its recorded calorie count drops from 470 to null and stays null after undo. Both cases pass on the unchanged commit.

## See a first assignment without reloading

The optional `daily-live/meal` and `daily-live/walk` cases start with Sam looking at a blank Monday. Alex first saves an entry for the previous Monday, which must leave Sam’s week alone, then assigns Sam the meal or walk for the current Monday. Sam’s open page has three seconds to show the assignment. Each case then checks the result after reload and a second live edit of the saved row.

On `90cd400` both first saves fail this check. Sam receives the correct event and the database contains the assignment, yet the open page still says **Offen** or **Nicht zugewiesen**. Reloading shows the assignment and later edits appear live. The first week response has no database ID for the blank day. The event has a new ID, so matching by ID misses that row.

Compare `meal-live.png` with `meal-reload.png`, or `walk-live.png` with `walk-reload.png`. The corresponding `meal-live.json` and `walk-live.json` record the original day, events received by Sam’s browser, stored rows and labels before and after reload.

## Undo safely when two people change the plan

The optional `meal-conflicts` check starts with a saved Monday meal. Alex taps **Geplant** to mark it **Gekocht**. Sam acts within the five-second undo window.

- `meal-conflicts/visible` waits until Alex sees Sam’s **Auswärts** status. The obsolete undo should disappear. If it is still offered, Alex taps it so the test can check the actual effect.
- `meal-conflicts/pending` holds Alex’s outgoing undo request in the browser until Sam’s change is stored. The test then releases that same request to the local backend. No response is simulated.
- `meal-conflicts/independent` changes Tuesday instead. Alex must still be able to undo Monday and leave Tuesday cooked.

On `90cd400` the first two cases turn Sam’s **Auswärts** back into **Geplant**. The independent case passes. An interface-only guard can remove the visible offer and still lose the edit when an undo is already on its way.

Each `conflict-*` screenshot has a matching `-reload.png` and a JSON record of timing, stored rows and the action log. For a pending undo the record also contains the HTTP status. These cases measure two orderings on one local server. They do not cover offline clients, simultaneous writes with identical timestamps or other editors that send unconditional updates.
