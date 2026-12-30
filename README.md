# QA Workbench

Give Workbench a URL, a release selection, an Android APK or a Git project. It runs the checks, keeps the evidence and flags anything it could not verify. Start in **Apps** or use the same runner from the terminal.

| I want to… | Start here |
| --- | --- |
| Test a new web page or JSON endpoint | [Paste a URL](docs/test-a-url.md) to review a guest check, save it and get a report. |
| Exercise a user flow on a deployed site | [Build a journey](docs/journeys.md) from visible controls. Check the outcome at phone and desktop sizes. |
| Cover staging and production with the same checks | [Reuse saved tests on another site](docs/reuse.md) after reviewing each one, then run both in one suite. |
| Verify an API | [Build an API test](docs/independent-checks.md), [suggest checks from a response](docs/suggested-checks.md), [import public GETs from OpenAPI](docs/openapi.md) or [check test reliability](docs/api-strength.md). |
| Test an Android app | [Register a trusted APK](docs/android-driver.md) and [edit a journey](docs/android-journey-editor.md). A fresh emulator records each step. A debug build can [read a guest JSON endpoint](docs/android-driver.md#read-a-deployed-json-endpoint). |
| Check a release unattended | Run [one environment](docs/deployments.md) or [a release suite](docs/release-suites.md). Check deployed build IDs, export [JUnit XML](docs/ci.md) and [audit the evidence](docs/verification.md). |
| Investigate a change | Open [deployment history](docs/release-history.md), [compare phone screens](docs/android-comparison.md) or [measure stability](docs/stability.md) across a fixed number of runs. |
| Check a Git revision or patch | Run `qa verify` inside a [registered checkout](docs/projects.md). Workbench uses private copies, repeats failures and can [combine projects and browser tests](docs/verification.md). |

Run `qa verify --environment staging --background` for a registered site. Keep the ID and collect the checked result with `qa verify --result ID --wait --out review.zip`. **Results** links back to each attempt and its original evidence. The report stays local.

The browser and API builders work without a model. From a free-form requirement Workbench can also inspect the starting page, plan acceptance checks, drive a real browser, check independent records, review its evidence and return for a follow-up.

**Working from a ticket?** Give your agent the [CLI guide](docs/cli.md) or have it read `qa --skill`. The [portable skill](skills/qa-workbench/SKILL.md) covers setup, evidence and retests. The caller only needs access to the requirement and the authorized environment.

## Try it locally

Install Node 24 or 26 on Linux or macOS. Browser tests and the demo also need Chrome or Chromium. Run these commands from the checkout.

```sh
npm ci
npm run demo
npm start
```

Open the loopback address that the server prints. The demo tests a bundled editor with deliberate defects and a corrected control. Expect a failed run and a passing run. It needs no model, account or external application.

If browser discovery fails, set `CHROME` to the executable path. Run `npm run qa -- doctor` to check local paths, the browser, the optional agent runner and isolated script support. Use `npm start -- --port 0` for a free port.

## Verify a project

Follow [a request through eight reproduced failures and three tested repairs](docs/field-study.md), or load [the 15 acceptance criteria](examples/regressions.json) in **Local projects → Combined reports** after registering the projects.

Run `qa verify --affected` to [select extra checks from changed files](docs/changes.md). Use `--since HEAD~5` for a wider range. Workbench keeps the defaults and flags changed tests outside the selected commands.

Add [`--challenge`](docs/verification.md#check-that-the-tests-can-fail) to test whether those checks catch known faults in two disposable copies. The report shows any missed faults alongside the product results.

Use [`qa verify --investigate --brief`](docs/verification.md#find-a-regression-in-the-same-run) to compare with an earlier revision. If a named regression reproduces, Workbench narrows the change to a smaller range and links the intermediate checks.

On Linux with bubblewrap, try the current Workbench commit after installing its dependencies.

```sh
node src/cli.ts project inspect .
node src/cli.ts project add .
node src/cli.ts project doctor qa-workbench
node src/cli.ts verify --out review.zip
node src/cli.ts verify --audit review.zip
```

**Results** lists every report and every single run in one place. Active work comes first, then the latest results. A report covers everything you selected and holds its own runs. Expand it to open them. A single run covers only its own check and never stands in for a report. Search everything by name, address, note or ID. Filter by **Needs attention**, **Pinned**, type or collection. A result that did not pass leaves **Needs attention** once a newer one repeats the checks that did not pass. The list shows recorded results. Open a report to check its evidence again. **Run again** previews the same selection before anything starts. Git projects live under **Workspace → Local projects**. Use **New request** to paste a ticket. Open requests, recent work and the latest report are at the top. `qa work sweep --mode attention` covers missing defaults and unresolved checks, including known issues in optional suites. `qa work submit PROJECT --key TICKET_REVISION` queues a request for a local worker and returns a work ID. The worker exits when the queue drains.

Open **Review updates** or run [`qa work sweep --mode updates`](docs/updates.md) after commits land. It follows changes since the last verified revision, checks open tickets and rechecks confirmed repairs. Recurring problems reopen the original request. Use `--plan` to preview the work.

Open **Test reliability** or use `qa work calibrate` to check whether the tests catch specific faults. The workbench makes deliberate changes on private copies, checks the expected failure twice and verifies the unchanged commit. These measurements stay separate from the project’s results.

Choose **Tests → Test a requirement → Local project** and paste a request, or use `qa work draft PROJECT --requirement ticket.md`. Assign a whole check or a specific test to each criterion. **Open requests** keeps missing proof visible even when the project’s default checks pass. Use **Update coverage** to recheck the original request with fresh evidence.

## Check a new page in seconds

In **Tests → Test a requirement**, paste the page address or choose an environment. Leave the description empty and select **Run smoke test**. For a terminal, try a bundled page or set `TARGET_URL` to an address you’re authorized to test.

```sh
node src/cli.ts smoke control --json
node src/cli.ts smoke "$TARGET_URL" --widths 390,1280 --no-screenshots
```

A fresh guest browser opens the page once per width. The test samples rendering, scrolling, pointer targets, accessibility, keyboard focus, browser errors and loading performance. It never calls a model or activates a control. The web app and `smoke` command save screenshots locally for a new URL unless you turn them off. An environment can restrict screenshots. Use **Test a requirement here** in the result menu to go deeper. **Save as environment** keeps the address, widths and locale under a short name. You can review blocked requests there before choosing which permissions to keep.

## Check a response without a browser

Paste a URL or choose a saved website and select **Check the URL response only**. A blank description checks for HTTP 200 without a model. Describe the data you expect to let Pi plan comparisons across JSON, CSV or text. All checks see the same response from one guest GET. The runner does not follow redirects.

```sh
node src/cli.ts run "$TARGET_URL" --response --json
node src/cli.ts run "$TARGET_URL" "Expect HTTP 200 and five entries in items." --response --agent
```

You can also provide [explicit comparisons or local sources](docs/independent-checks.md). Save a completed agent test as a regression to repeat the comparisons with fresh data and no model calls.

## Test a requirement

Install the Pi CLI separately and configure a provider in Pi. In **Model settings**, choose the runner default for all roles or set a model and thinking level for each one. The workbench uses the existing local sign-in.

Choose **Tests → Test a requirement → Try a requirement → Plan and run**. Or run the same offline workshop in a terminal.

```sh
node src/cli.ts run "test workshop for a booking for two people. The summary must show Fabric, 11:00 and €24 total. Check that leaving the second name blank blocks review. Use the time picker and stop before payment." --agent
```

During planning you can leave the page, refresh or stop the test. Use **Planning** in the header to return. If the plan leaves part of the requirement open, **Review plan** lets you inspect the gap and edit or discard the request before execution.

The bundled workshop has a deliberate pricing defect. At 390 px the summary shows €12 for two people. At 1024 px it shows €24. The browser runs locally. Using a model can contact a remote provider and incur charges.

### Use your own app

- **Paste a URL** into **Tests → Test a requirement** and describe the requirement. With Pi configured, adding a requirement selects **Run autonomously with AI**. Turn it off to preview local checks only.
- **Name a target** in **Environment setup** and enable agent tests under **Permissions**. Then enter a request such as `test staging for keyboard dismissal of the settings dialog`. Choose **Test setup** to use a saved account or fill in test details.
- **Explain a workflow once** under **Test setup → Add skill**. [Environment skills](docs/skills.md) can provide plain-language guidance, fetch a fresh item for a request or simulate the part of a host application a web view depends on. A single environment supports different starting points.
- **Load a requirement** from text or Markdown or submit a [formal JSON request](examples/test.json). Quoted labels such as `test sample for heading "New entry" and button "Save"` also work as local visibility checks.

Describe the outcome in your own words. You can also paste a user story with a list of acceptance criteria. For example, on a configured test site that has a draft editor you could ask for this check.

```text
test staging for
As an editor, I want my draft to survive a reload.

Acceptance criteria
- After saving a title, reopening the draft shows the saved title.
- Leaving the title blank shows an error.
- Cancelling an edit leaves the last saved title unchanged.

Use a sample draft. Stop before publishing.
```

**Preview plan** lets you inspect the proposed scope before visiting the site. **Plan and run** opens the entry page for planning and proceeds automatically when the plan has no declared gaps. A submitting journey always needs fresh approval. For an authorized test checkout, see [Sandbox submissions](docs/agent-runs.md#sandbox-submissions).

[Agent runs](docs/agent-runs.md) covers planning, tools, scripts, models, the review loop and costs. [Configuration](docs/configuration.md) explains data, permissions, accounts and local journeys.

### Make a discovery a required check

An exploratory review can miss an issue on the next run. Open a quality finding or a failed smoke check and choose **Add to requirement**. Edit the highlighted expectation to name the control and the precise outcome. The workbench starts a new plan at that width when you run it. The original result and saved tests stay unchanged. Choose any account and test data again.

For automation, pick an observation `ref` from `export ID --json`. The draft command only writes a JSON request to standard output. Review it before planning. It contains the earlier goal and the expected outcome, with no observation text, scripts, account or one-run permissions.

```sh
node src/cli.ts draft RUN_ID --finding 'quality/overlap@390' > "$HOME/requirement.json"
node src/cli.ts plan --file "$HOME/requirement.json" --agent
```

### Use the same requirement elsewhere

Choose **Reuse requirement** from a result menu, or open a saved test by its name to find it there. The editable description opens with a blank destination. Choose another environment or paste a URL. The new target supplies its own defaults. The old plan, actions, scripts, accounts, test data and submission permissions stay behind. Review the description itself for any site-specific instructions.

```sh
node src/cli.ts plan control --from-run latest --no-agent
node src/cli.ts run staging --from-test draft-validation --agent
```

Both paths retain the source collections. In the app, change the selection before starting. On the command line, specify `--collection ID` to file it elsewhere. Use **Run again** to keep an existing plan on its original target.

## Verify the result outside the page

When the page says a choice was saved, you can check what an independent record actually contains. Add a read-only endpoint in **Test setup → Evidence sources** or register a local file or trusted adapter with the CLI. Tell the planner what you want to confirm. A single run can check both the page and the stored result.

To catch a wrong, missing or stale entry without a model, open **Apps** and choose **Compare page with API**. Workbench can [find the matching list](docs/independent-checks.md#compare-a-page-with-its-api) for you.

You can also [check an export without launching Chrome](docs/independent-checks.md). The same coverage, verdict, recheck, reporting and export features apply.

For a guest page, try asking “Click Export to download the CSV. It should have three data rows, each with a Status of Ready.” Workbench can [check the actual file](docs/independent-checks.md#download-a-file-from-the-page) on that click. Multiple comparisons share the same download. No file setup is needed.

You can also compare a changing list with the export from that visit. For instance, “The Label column should contain exactly the visible names, including repeats. Order can differ.” A file with the right number of rows can still have the wrong contents.

For an interactive test, ask what should happen when [an earlier reply arrives late](docs/agent-runs.md#out-of-order-responses). The runner can hold back a real search or filter response and confirm the delivery order before judging the result.

## Evaluate a test

Use **Evaluate** on a completed run to rate the test or ask for an independent second opinion. Compare models on the same recorded evidence, follow each reference back to an observation and rate the reviews separately. No action on the original site is repeated. Read [evaluating tests](docs/evaluating-tests.md) for the CLI, privacy boundaries and feedback summaries.

## Group a feature across runs

Open **Collections** to group related work by requirement, feature or release. A collection can span environments. An environment holds the address, access permissions and test data for one target.

- Choose **Name, note & pin** on a result for a short display name or a follow-up note. Pin useful examples to the top of the history. The first two pins stay visible and the rest open on request. Search includes names and notes. These stay in the local library and are excluded from model prompts, replay plans and exported reports.
- Use **Add to collection** on a result or saved test. You can group past runs in bulk with **Manage collection**.
- Choose **Export results** in a collection for the latest evidence per requirement and target. The [external agent guide](docs/agent-exports.md#export-a-collection) covers Markdown, JSON and bundles with optional screenshots.
- If an assumption was wrong, [flag the expectation and link a corrected run](docs/evaluating-tests.md#correct-a-mistaken-expectation) in the original run details. Fresh exports carry the warning. The original measurements remain available.
- Start a test from the collection to file its result there. Use **Save as test** to make its plan reusable.
- A batch files its results only in the collection where you started it. Selecting **Preview** there also preselects that collection. Starting from the saved test library or repeating a run inherits its collections by default. You can change the selection before starting. Adding a saved test leaves its earlier runs where they were.
- Filter **Results** or **Saved tests** by a collection or by **Unassigned**. Saved tests can also be filtered by environment, last result or kind. **Run together** opens the app with the tests on screen selected. Removing a collection keeps the tests and evidence.
- Switch between **By requirement** for the latest completed result per site and **All runs** for the timeline. Expand earlier runs at a site to see how its result changed. Matching uses the full description. When versions start with the same sentence, a distinguishing criterion appears below the heading if available. Widths, data and methods can vary. Check the linked run before using a result as sign-off.
- Expand **Run insights** to find recurring failures, regressions after a pass and checks that still lack a comparable result. Open the two observations behind a suggestion or compare time and model usage across execution modes.
- **By requirement** links to the most recent earlier result for each different outcome. It also links to the nearest earlier run that planned screen sizes missing from the latest run. A passing phone replay leaves earlier desktop evidence separate. Agents get the same links in `collection show` under `requirements[].latest[].otherResults` and `earlierWidths`.
- Choose **Run saved tests** to review and start a batch. Select agent tests explicitly. The queue checks all selected plans before starting, then runs one at a time. A failed test leaves the remaining tests in the queue. Stopping a test stops the batch. Submissions always need an individual preview and approval.
- Choose **Run remaining** to include new or updated tests alongside unresolved results and leave current passes alone. The picker shows which plans need attention before they can run.
- If setup changed, choose **Review plan** on the affected test. Check its target, permissions, data and skills. **Update saved test** keeps the original name and collection memberships. Earlier runs remain available. The new version needs its own result. Other eligible tests can still run while you review it.
- After a fix, choose **Recheck** to repeat just the failed, inconclusive or review results. Each new result links to the earlier evidence. The summary uses the latest completed run of each saved test in this collection. The full request, environment revision and prepared files must match. Running a saved test by name counts only for that test, even when another saved test has the same instructions. Cancelled or running attempts leave the prior result in place. A test with no matching result is untested.

```sh
node src/cli.ts collection create "Search and filters"
node src/cli.ts smoke control --save opening --collection search-and-filters
node src/cli.ts collection add search-and-filters --run latest
node src/cli.ts collection preview search-and-filters --json
node src/cli.ts collection run search-and-filters --json
node src/cli.ts collection status search-and-filters --json
node src/cli.ts collection preview search-and-filters --remaining --json
node src/cli.ts collection run search-and-filters --remaining --json
node src/cli.ts collection run search-and-filters --recheck --json
node src/cli.ts collection show search-and-filters --json
node src/cli.ts list cases --collection search-and-filters --json
node src/cli.ts metrics --collection search-and-filters
```

`collection status` returns a `qa.collection.status/v1` summary with recent results per saved test. A changed environment or recipe makes a result `stale`. A correction on the latest expectation marks it `withdrawn`. Review the setup or update the saved test before using that evidence again.

`--recheck` selects current failures, inconclusive results and reviews. `--remaining` also selects eligible tests without a matching result. Its preview lists the queue in `items` and blockers in `skipped`. Add `--agent` to both commands to include saved agent plans. Preview makes no model calls. Only the run authorizes them.

With nothing to run, either mode preserves the last batch and returns empty `items`. A passing subset still exits with code 2 when untested, stale, withdrawn or unavailable cases remain. The `before` field links a recheck to the earlier run and verdict. Completed batches report model calls, tokens and available costs in `usage`.

If a saved file is damaged or needs a newer runner, **Saved tests** shows its name. Other results stay available. You can run the readable tests from a collection or use **Manage collection** to remove a reference without deleting the file. The CLI reports names in `doctor --json` under `unavailableCases`. `list cases --json` prints the readable tests and exits with code 2 if the selection is incomplete. `collection status` counts `unavailable` separately from `untested`. A full batch that encounters an unreadable test stops before starting. Use `--remaining` to skip that test and run eligible work.

Use the ID returned by `collection create`. The CLI runs local tests by default. Add `--agent` to include tests with saved agent plans. The batch result lists each run ID, its verdict and any excluded tests. When some tests are skipped, a batch with no failures exits with code 2. Renaming a collection preserves this ID. `collection remove ID --run RUN_ID` and `collection remove ID --case NAME` remove a single membership. The local index contains names, notes and references to results. It stays outside exported evidence.

Use `qa mark RUN_ID --title "Mobile walkthrough" --note "Check focus on the next build" --pin` from the CLI. Use `--unpin` or pass an empty title or note to clear a field. `qa mark RUN_ID` reads the local details. The CLI history stays chronological so `latest` always selects the newest run.

## Compare screenshots

Open **Run options → Compare screenshots** on a completed result with images. Choose a reference run or use **Previous run** on a repeat test. Switch between the two screenshots, a side-by-side view and an overlay of changed pixels. The comparison uses original screenshots, so the boxes drawn by the viewer never count as changes.

```sh
node src/cli.ts compare "$BEFORE" "$AFTER" --visual --json
```

`visual.pairs` groups matching checks with identical screenshot pairs and reports pixel counts, percentages, filenames and hashes. The unit of comparison is a checkpoint at the same width. Inspect `visual.skipped` for missing, ambiguous or differently sized captures. Time, dynamic content and font rendering can all change pixels. These observations leave the functional verdict alone.

See [Tool evaluation](docs/tool-evaluation.md) for what the browser measures and why.

## Command line

These examples use `node src/cli.ts` directly. Use `npm run --silent qa --` followed by the same arguments if you prefer. See the [CLI reference](docs/cli.md) for the UI-to-command map, live state, approved previews, background work and private setup.

```sh
node src/cli.ts --skill
node src/cli.ts state
node src/cli.ts env add --help
node src/cli.ts run staging --requirement - --agent --summary < ticket.md
node src/cli.ts export RUN_ID --json
node src/cli.ts plan "test sample for mobile layout"
node src/cli.ts test control for validation
node src/cli.ts plan --schema
node src/cli.ts run --file examples/test.json
node src/cli.ts run staging --requirement "$HOME/requirement.md" --agent --jsonl
node src/cli.ts list --json
node src/cli.ts show RUN_ID
node src/cli.ts cancel RUN_ID
node src/cli.ts diagnose RUN_ID
node src/cli.ts metrics RUN_ID
node src/cli.ts usage --days 30
```

`--summary` gives a compact run receipt. `--json` writes one result to stdout. `--jsonl` streams events and a terminal record for a running test. Exit codes distinguish pass (0), failure (1), invalid or incomplete (2), review (3) and cancellation (130). Use `node src/cli.ts --help --json` to discover commands and `node src/cli.ts help run` for request options.

## Set up a test

Paste a URL or choose an environment, describe the behavior and run the test. A requirement, user story or a few sentences are enough. Review the checks and any additional quality findings in the result. Follow a finding to its evidence.

**Test setup → Add data** saves a named value, a note for agents or both. The agent can use relevant information on that site without adding checks to the request. Choose **Only for tests I choose** for entries that need explicit selection. **Test data for this run** works without a saved environment.

**Add account** can save a browser session after you sign in on the test site. For short-lived sessions, install a [local sign-in helper](docs/configuration.md#use-a-short-lived-sign-in) once and choose **Sign in before each test**. Workbench verifies the login and uses the runner’s credential store. Use test accounts and keep secrets out of test data.

## Repeat a useful test

After a fix, open the earlier result and choose **Run again**. Expand **Recheck** to see which failures now pass, which persist and what started failing. **Before** and **Now** link to the original observations. A missing measurement or a different expectation leaves the old failure unverified.

The comparison also follows automatic layout, focus, overlap and naming warnings. **Warning not seen again** means the same steps were sampled at that width without the earlier signal. A changed path, changed data or missed sample leaves the warning unverified. Use **Add to requirement** to make the desired outcome a required measurement.

| Action | What runs again |
| --- | --- |
| **Run again** or `replay RUN_ID` | The original plan and model settings. Eligible guest tests try recorded steps first, measure the page again and send the new evidence for review. Use `--fresh` to start with the executor. |
| **Save as test** or `run … --save NAME` | A named plan with checks, fixture aliases and viewport widths. An agent plan uses the configured models for execution. |
| **Save as regression** or `promote RUN_ID NAME` | Repeat the measured checks without a model. For a browser run, pick a recorded width with `--widths 390`. Independent checks carry over, including on runs without a browser. |
| **Save as regression → Agent plan** or `promote RUN_ID NAME --agent` | Save the plan for all original widths with its prepared files. The executor chooses fresh steps on each run. Useful when the first run could only measure an error. |

Run a saved test with `node src/cli.ts run --case NAME --json`. Review a new plan if its environment or recipe has changed. Replaying a browser action can affect the application again.

Recordings favor a unique named control for state checks and a heading within its dialog or page region for text checks. If the replay stops because a required control is missing or ambiguous, the report identifies the step. Check that screen before recording a new path.

When checking a translation, the report quotes the public wording the browser found. A request for an accessible name such as “Save” allows other wording. A different name goes to **Review**. In an agent run, the reviewer can explain which words support or conflict with the request beside the quoted evidence. A missing name fails. Ask for the exact label “Save” when the spelling itself is required. Private labels stay masked.

For a public phrase marked **Review**, open **Save as regression** and choose the wording you accept at that width. Every option starts unchecked. The recording can pass on an exact match, ask for review when the wording changes and fail on missing text. This keeps the original evidence intact. See [recorded wording](docs/agent-runs.md#accept-wording-for-one-regression) for CLI use.

## Read the evidence

In **Results → Checks**, the reporter answers the requirement first. Expand unverified observations to see individual checks grouped by screen width. The original measurements, reproduction steps and agent notes stay available. Follow the screenshots from left to right at the selected width. A count groups consecutive identical captures. Open a screen, use the left and right arrow keys to step through the journey, and choose a checkpoint to jump to its finding. Selecting a screenshot zooms to original size. When the browser identified a visible element, a colored outline marks its position. Toggle **Highlight element** to see the original, or use the target buttons to switch between checks on the same screen. The standalone HTML report also lets you hide the outlines.

For agent runs and browser recordings, read the requested behavior and additional quality findings separately. An editor can save a draft correctly while a control in the same flow has no accessible name. The behavior then passes and the overall run calls for review. Expand **What was checked?** for the scope of the automatic checks.

| Result | Meaning |
| --- | --- |
| Passed | All required observations were reached and every measured check passed. |
| Failed | A measured expectation failed. Any remaining coverage gaps are still reported. |
| Review | The evidence needs human interpretation. |
| Inconclusive | Evidence is missing, a required resource was blocked or execution could not finish. |
| Cancelled | The run was stopped. Prior observations remain available. |

A failed entry response such as HTTP 404 fails the page readiness check. A journey blocked at that entry stays inconclusive. A check that reveals a defect still counts as reached. The local browser makes the comparisons. The reviewer can ask for more evidence, and the reporter can summarize it. Neither can change a recorded outcome. Check the planned criteria before relying on a result. An automated accessibility scan alone cannot establish conformance.

Open **Export** on a completed run to preview a Markdown brief or download grouped findings and their schema. Screenshots are optional. These commands work with the web server stopped.

```sh
node src/cli.ts export latest
node src/cli.ts export RUN_ID --json
node src/cli.ts export RUN_ID --out "$HOME/qa-review.zip"
```

The [external agent guide](docs/agent-exports.md) covers citations, ticket drafts and review presentations.

## Local data

The server listens on IPv4 loopback. Configuration, saved tests and browser state default to `~/.config/qa-workbench/`. Evidence and usage receipts default to `~/.local/share/qa-workbench/`. XDG overrides and `QA_WORKBENCH_HOME` are supported. Keep these directories outside source control.

Use disposable data and authorized environments. A remote test contacts its target. Model providers may receive the requirement, visible page text, tool outputs and measured evidence. Review test data, screenshots, scratch files and reports before sharing. Delete a run from its options menu to remove its evidence. Minimal usage receipts are stored separately and include discarded previews.

## Development

```sh
npm run check
npm test
```

Tests use temporary workspaces, synthetic pages and local HTTP servers. When Pi is installed, an integration test exercises its actual tool interface with a loopback provider. Isolated script tests run where the required sandbox is available. See [architecture](docs/architecture.md) for the execution and evidence contracts.
