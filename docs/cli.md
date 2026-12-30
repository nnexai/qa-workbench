# Run Workbench from another agent

The CLI and browser share a workspace. The agent that can read a ticket can pass the relevant description directly to Workbench. Workbench handles planning, browser work, quality checks, review and reporting. The calling agent can use the result to draft a ticket, retest a fix or prepare a summary.

## Make the command available

After `npm ci` in the checkout, use `node src/cli.ts` or `npm run --silent qa --` in place of `qa`. To run it from any project on Linux or macOS, link the executable from a directory on your PATH.

```sh
mkdir -p "$HOME/.local/bin"
ln -s "$PWD/src/cli.ts" "$HOME/.local/bin/qa"
qa --skill
```

`qa --skill` prints the [agent guide](../skills/qa-workbench/SKILL.md) with its skill metadata. A caller can read it on demand. `qa --help --json` lists commands. `qa help env --json` and `qa env add --help` give focused syntax. Input and output schemas are available without creating a workspace.

## Choose between a report and a single run

`qa verify` returns one report for everything selected. Use it to decide on a deployed site, an Android build, a release suite or a Git project. `qa run`, `qa smoke` and `qa replay` each return a single run for one check. A passing single run does not cover the other saved tests for that site.

```sh
qa verify --environment staging --plan
qa verify --environment staging --expect STAMP --background
qa verify --result ID --wait --brief
qa android add timer --apk timer.apk --visible "Start timer"
qa verify --android timer --plan
```

An ID from `qa verify` works with `qa verify --result` and `--repeat`. An ID from `qa run` works with `qa status`, `qa export` and `qa replay`. See [deployments](deployments.md), [Android](android-driver.md) and [CI](ci.md).

## Test a Git project

Use `qa verify --affected` to [include checks for changed files](changes.md). Pass `--since BASE` for a wider range. The same selection works in `qa work plan`, `run` and `submit`.

For registered controls, `qa verify --challenge` checks that the passing tests detect [deliberate faults](verification.md#check-that-the-tests-can-fail). Each trial has a separate receipt. The combined verdict covers both the product and the requested challenge.

For one verification across installed projects and saved tests, use [`qa verify`](verification.md). From a registered checkout, run `qa verify --out review.zip`. Pass a selection as JSON with `qa verify --file -`. Check `ready`, then report each failure, review or gap and keep the work and browser run IDs. `qa verify --audit review.zip` checks package integrity independently of the measured verdict.

Add `--background` to leave the request running. `qa verify --list` shows recorded outcomes. Use `qa verify --result ID --wait` to collect the current result with a fresh evidence check. `qa verify --stop ID` requests cancellation. `qa verify --remove ID` removes only a finished combined report.

Use `qa verify --repeat ID --plan` to preview a follow-up at the current Git refs and `qa verify --repeat ID --expect STAMP` to measure it. It keeps earlier checks, the latest linked assignments and pinned comparisons.

To confirm or diagnose an unstable website or API result, run [`qa stability --environment ENV --tests NAME --runs 3 --plan`](stability.md), then pass its `stamp` with `--expect`. Read `finding` and every entry in `measurements`. Report a contradiction even if the latest run passed.

Use `qa project list` to find a registered checkout and `qa work board` for current revision coverage. Submit an explicit work order with `qa work submit --file -`, save its ID and use `qa work wait ID --summary`. A project work ID belongs to the `qa work` commands. A browser run ID belongs to `qa status` and `qa export`.

For plain text or Markdown, `qa work draft PROJECT --requirement -` returns proposed checks and an editable order. `qa work plan PROJECT --requirement -` previews the commit and coverage. Pass its `stamp` to `qa work submit PROJECT --requirement - --expect HASH` with the same input to detect a changed plan. Use `qa work list --open` for unresolved requests and `qa work revise ID --file assignments.json --summary` to verify updated mappings.

After fixes land, `qa work sweep --mode requests --plan` previews linked rechecks on newer commits. `qa work sweep --mode requests --expect HASH` runs the reviewed selection and reports any requests still open. Omit `--expect` to use the current selection.

The [project guide](projects.md) covers trusted profiles, patch trials, acceptance criteria, project sweeps, evidence and exit codes. `qa state` includes queued project work and recent receipts in `projectWork`. `qa state --full` includes the project board.

## Check visible labels without a model

Paste a checklist into **What should we test?** with AI off, or pipe it to the CLI. This example previews the bundled editor without opening a browser. Replace `plan` with `run` to check the page.

```sh
qa plan sample --no-agent --requirement - <<'EOF'
## Acceptance criteria
- heading "New entry"
- [ ] textbox "Title"
- button "Save"
- text "Ready to save"
EOF
```

Use one request per line. Bullets, numbers and `AC-1:` markers are optional. A role (`button`, `heading`, `link`, `textbox`, `checkbox`, `combobox` or `tab`) checks for a visible element with that exact accessible name. `text` checks for a phrase on the page. A line can combine labels with `and`. Use up to ten labels total, each 1–200 characters. Repeated labels are checked separately.

These checks inspect the loaded page without activating controls. An unsupported line such as `click Save` or `button "Save" after signing in` appears in the plan as a coverage gap, even if other lines match. A partial list cannot pass or be saved as a regression. Edit the text and preview again, or use an agent for a sequence of actions.

## Test a ticket

1. Check `qa state` and `qa env show staging`. Choose the authorized application, test data and account. A pasted URL also works. No environment needs to be created for each starting point.
2. Pipe the requirement and acceptance criteria as text or Markdown. Keep private comments and credentials out of the brief. If the caller already has a formal request, use `qa plan --schema` and `qa run --file - --summary`.
3. Read the receipt even on a nonzero exit. Store its exact `id` and call `qa export ID --json`. Use the actual ID when multiple people or agents use the workspace.

This shell example uses `jq` to capture the ID, including when Workbench found a failure. Replace `staging` with the chosen environment.

```sh
qa state
qa env show staging
receipt=$(qa run staging --requirement - --agent --summary < ticket.md) || printf 'QA exit %s\n' "$?" >&2
printf '%s\n' "$receipt"
RUN_ID=$(printf '%s\n' "$receipt" | jq -er '.id') && qa export "$RUN_ID" --json
```

If no ID was returned, inspect the error and setup information. Once a fix is available, repeat the saved plan and compare the two runs.

```sh
retest=$(qa replay "$RUN_ID" --summary) || printf 'QA exit %s\n' "$?" >&2
printf '%s\n' "$retest"
RETEST_ID=$(printf '%s\n' "$retest" | jq -er '.id') && qa compare "$RUN_ID" "$RETEST_ID"
```

A new test can load the same requirement elsewhere with `qa run OTHER_ENV --from-run ID --agent --summary`. The earlier account, prepared files and submission permissions stay behind. Use `qa smoke URL --summary` for a page check without any models. Use `qa run URL --response --summary` for a guest HTTP status check.

`--summary` emits a compact `qa.run-status/v1` receipt with the verdict, coverage, usage, a short summary when available and a relative `view` link for the web app. `--json` on a run returns the entire local result. `--jsonl` streams events, ending with a result or error. For completed work, exit 0 means pass, 1 fail, 2 incomplete or error, 3 review and 130 cancelled. A read such as `qa show ID` succeeds independently of the test verdict. An invalid command with `--json` returns an `error` field and exits 2.

## Read and control live work

`qa state` reports the active run, pending origin approval, open sign-in, planning sessions, unconsumed previews, background batches, reviews, models and recent results. `qa state --full` includes the browser catalog. `qa status ID` gives a short receipt. `qa state ID --full` adds the current result with screenshot hashes, marker, comparison and scratch file list. These are local views and can contain private text.

Foreground `qa plan`, `qa run`, saved tests, setup, history and exports work independently of the UI server. Start `qa ui` in a separate process for live previews, planning sessions, interactive sign-in windows and background work. The CLI discovers the loopback server registered in the same workspace. Select a port with `--port N` when there are multiple instances. If `server.online` is false, check that both processes use the same `QA_WORKBENCH_HOME` or XDG directories. Restart servers from an older checkout once to enable discovery.

| Goal | Command | What to use next |
| --- | --- | --- |
| Let the agent plan and run in the background | `qa launch ENV --requirement -` | `qa planning wait ID` using the returned planning ID |
| Inspect or stop planning | `qa planning show ID` or `qa planning cancel ID` | `stage`, recent activity and usage |
| Review the exact plan before execution | `qa preview ENV --requirement - --agent` | Read `plan` and retain `token` for 15 minutes |
| Preview a saved test or repeat | `qa preview --case NAME` or `qa preview --previous ID` | Inspect changes with `qa preview show TOKEN` |
| Keep a plan for later | `qa save TOKEN NAME --collection ID` | `qa case show NAME` |
| Use or discard a plan | `qa start TOKEN` or `qa preview discard TOKEN` | `qa wait ID` using the new run ID |
| Check progress | `qa events ID --follow` or `qa status ID` | `qa cancel ID` to stop |
| Approve a verified redirect | `qa allow-origin ID ORIGIN` | Use the exact pending origin, then `qa wait ID` again |

A planning job with `stage: "started"` supplies the run ID in `run`. A job that needs review supplies `preview.token`. For `setup`, inspect the requested input names. For a timeout, resume polling the same ID. Check `qa state` after losing a connection before retrying. Starting a preview consumes it. Saving keeps it available. A new `qa run` can make a new plan.

Confirm any submission with the user first. To inspect an authorized sandbox submission, pass `--allow-commit` to `qa preview`, then authorize the exact plan once with `qa start TOKEN --allow-commit`. Saved tests never store that approval. A proposed simulation needs `--allow-simulation` and cannot submit. A simulation proves only the behavior under the supplied setup.

## Configure a workspace

| In the browser | From the CLI |
| --- | --- |
| Environment setup | `qa env list`, `qa env show NAME`, `qa env add NAME URL`, `qa env add NAME --from-run ID` |
| Permissions | `qa env update NAME --enable-models`, `qa env update NAME --file -`, `qa env update --schema` |
| Test data | `qa data list ENV`, `qa data add ENV NAME --file -`, `qa data update ENV NAME --file -`, `qa data remove ENV NAME` |
| Test accounts | `qa account list ENV`, `qa account open ENV --label TITLE`, `qa account save ID`, `qa account cancel ID`, `qa account forget ENV NAME` |
| Short-lived sign-in | `qa account credentials ENV NAME --file -` with a [trusted local helper](configuration.md#use-a-short-lived-sign-in) |
| Environment skills | `qa skill list ENV`, `qa skill show ENV NAME`, `qa skill add ENV NAME --file -`, `qa skill update ENV NAME --file - --revision VERSION`, `qa skill remove ENV NAME` |
| Installed skill packages | `qa skill enable ENV NAME`, `qa skill note ENV NAME --file -`, `qa skill disable ENV NAME` |
| Independent evidence | `qa source list ENV`, `qa source add ENV NAME --path /status`, `qa source remove ENV NAME` |
| API tests from OpenAPI | `qa openapi ENV --file API.json`, then `--paths /a,/b` and `--expect STAMP`. See [the guide](openapi.md) |
| The same tests on a second website | `qa reuse ENV --to OTHER`, then `--tests a,b` and `--expect STAMP`. See [the guide](reuse.md) |
| Reusable workflows | `qa journey list ENV`, `qa journey show ENV NAME`, `qa journey add ENV NAME --file -`, `qa journey --schema` |
| Model settings | `qa models show`, `qa models set --default PROVIDER/MODEL`, `qa models set ROLE PROVIDER/MODEL --thinking medium`, `qa models clear ROLE` |

Setup values travel through stdin or a local file. A data entry can be a string, a JSON object of string fields or a note. `data update` preserves fields you omit. Use `--restricted` to require explicit selection through `--fixture NAME`. Use `--data FILE` for one-run input. A single command can use stdin for one input. An interactive account window still requires the person to complete the site's sign-in. Credentials belong in the machine's keyring.

## Manage results and reusable checks

| Goal | Command |
| --- | --- |
| Read single runs with pins first | `qa history --query TEXT --target ENV`, `qa history --unassigned`, `qa history --status attention` |
| Find requirements that still need attention | `qa history --by-requirement --status attention --collection ID` |
| Find individual failing attempts, newest first | `qa list --query TEXT --target ENV --status fail --json` |
| Inspect evidence | `qa show ID --section checks`, `qa show ID --finding REF`, `qa show ID --section quality`, `qa scratch ID` |
| Inspect the report or plan | `qa show ID --section summary`, `qa show ID --section plan`, `qa show ID --section activity`, `qa show ID --section timeline` |
| Download a standalone report | `qa report ID --out report.html --include-images` |
| Save an annotated screenshot | `qa evidence ID`, then `qa evidence ID --finding REF --annotate --out finding.png` for an observation with regions |
| Compare screenshots | `qa compare BEFORE AFTER --visual`, then add `--check KEY --out changes.png` |
| Turn an incidental observation into a request | `qa draft ID --finding REF` |
| Keep a regression | `qa promote ID NAME --agent`, or `qa promote ID NAME --widths N` for recorded actions |
| Inspect or run saved checks | `qa case list --target ENV`, `qa case show NAME`, `qa run --case NAME --summary` |
| Group work | `qa collection create TITLE`, `qa collection add ID --case NAME`, `qa collection assign --run ID --collection A,B` |
| Manage a collection | `qa collection show ID`, `qa collection edit ID --title TITLE`, `qa collection members ID --file -` |
| Batch runs | `qa collection preview ID`, `qa collection run ID --tests A,B --background`, `qa collection stop BATCH_ID` |
| Finish untested and unresolved cases | `qa collection preview ID --remaining`, then `qa collection run ID --remaining`. Current passes stay untouched. Check `skipped` for blockers. |
| Recheck unresolved cases | `qa collection status ID`, `qa collection run ID --recheck`. Add `--agent` to authorize model calls. |
| Annotate or correct an expectation | `qa mark ID --pin --note TEXT`, `qa mark ID --wrong-expectation --corrected-by LATER_ID` |
| Evaluate the tester | `qa lab list`, `qa lab evidence ID`, `qa lab review ID --background`, `qa lab show ID`, `qa lab rate ID useful` |
| Inspect cost, coverage and timing | `qa usage --days 30`, `qa metrics --collection ID`, `qa diagnose ID` |
| Remove work | `qa case remove NAME`, `qa collection delete ID`, `qa remove ID`. Review first and repeat with `--confirm`. |

Use `--by-requirement` when deciding what to retest. It checks the latest completed result per requirement and target, then applies the status filter. An earlier failure stays linked in `otherResults` after a pass. Open the linked run to check its widths and evidence. A narrower retest only covers the widths it actually checked.

For a unique public phrase, Workbench can highlight the matching row or cell inside a larger element. Repeated or protected text keeps the original target. The CLI, web viewer and HTML report use the same recorded regions. `--annotate` writes a copy and leaves the original screenshot untouched.

## Hand off to another tool

`qa export ID --json` is the versioned interchange format. See `qa export --schema`. Start with `run.verdict`, `coverage`, `cautions`, `findings` and `passed`. When the plan defines acceptance criteria, `criteria[].results` links them to observations. Local checks can omit `criteria`. A group in `findings` can contain a pass at one width and a failure or an inconclusive result at another. Check each observation, width, unresolved gap and correction. Keep supplemental quality findings distinct from failures of the requirement. A blocked observation or a review request alone cannot establish a product defect.

Use `qa export ID --out bundle.zip` or `qa collection export ID --out folder` for Markdown, JSON and schemas. Screenshots are opt-in with `--include-images`. Check the content before sharing. Workspace state, native reports, scratch files, screen captures and raw run JSON can contain sensitive information.
