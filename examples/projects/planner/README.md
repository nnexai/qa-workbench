# Family Week Planner

Run this example in a disposable archive of the planner with both packages’ dependencies mounted and `frontend/dist` built. The workbench supplies Node 20 with a compatible `better-sqlite3`, Playwright, `CHROME`, a private `TMPDIR`, a fresh `QA_ARTIFACTS` directory and loopback-only networking.

```sh
node --test --test-reporter=tap /bench/examples/projects/planner/journey.mjs
```

Each test starts the real backend on an ephemeral loopback port using `loopback.mjs`. Its fresh SQLite database contains only Alex, Sam and one task group. The browser clocks start in ISO week 1 of 2027. Alex creates an unfinished task in week 53 of 2026 at 390 px and Sam carries it forward at 1280 px.

- The first test checks live completion, reload and reopening. A separate read-only SQLite connection verifies the original, copy, assignee, completion and audit history. Screenshots 01–02 and `task-history.json` show the results.
- The second test checks that Alex’s carry-over button disappears within three seconds of the copied task appearing. Screenshots 03–04 and `carry-over.json` compare the live view with a reload and count stored copies.

On planner revision `90cd400`, the live view still offers the copied task until reload. The second test reports this as a failure. The check covers two isolated Chrome contexts and synthetic data. It does not exercise a physical phone, household database, migrations from an older database or a deployment.
