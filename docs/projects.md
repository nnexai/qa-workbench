# Verify a local project

Use **Local projects** to answer “What did this commit actually pass?”, investigate a failure or test a patch before applying it. A work item records its request, exact inputs, measurements and evidence. No model or running UI is required. The existing [browser workflows](cli.md) handle a live URL or a saved environment.

## First run

Run from the Workbench checkout with `node src/cli.ts` in place of `qa` if needed. Project execution needs Linux with working bubblewrap namespaces and temporary overlays, Git, Python 3 and the tools required by the project. Run `qa doctor` to probe the host.

```sh
qa project inspect ../factory
qa project add ../factory
qa project doctor factory
qa work run factory --summary
qa ui
```

Inspect reads a local Git revision, proposes a check profile and lists the fixture hashes. Register only trusted projects and commands. Registration saves the profile and copies its fixture scripts into private configuration. It never installs dependencies, changes the checkout or starts a test. Doctor checks source snapshots, mounts and lockfile metadata. The first run tests whether the actual build, tools and checks work.

Open **Workspace → Local projects**. **Apps** stays the home page and points here while no website is set up. **Results** lists project and app reports together, and **Tests → Test a requirement** opens the browser form. For a first project, choose **Local project** and paste the request. You can leave the form open while you register the checkout. Workbench refreshes on return and selects a sole available project.

Use **New request** to paste a ticket. Click a project name to see evidence for each check. **Verify** runs the defaults. The controls beside it select a different revision, check set or acceptance criteria. A passed subset does not turn untested defaults green. The summary distinguishes the default count from outstanding optional checks. Open requests stay separate. Use **Assign missing checks** for a coverage gap, **Recheck evidence** to audit stored files, and **Run again** for a fresh measurement.

## Built-in profiles

These recipes target particular applications. Each needs its source and normal development dependencies already available locally. No checkout is bundled with Workbench.

| Profile | Measured scope | Additional requirements |
| --- | --- | --- |
| [Factory](../examples/projects/factory/README.md) | Specification tests, gateway contracts and Decision Desk reports compared with downloaded CSVs. `lifecycle` adds correction, revision and replay checks | Install the web dependencies in `factory/web`. The desk uses scripted workers and an isolated ledger |
| [Onlink V](../examples/projects/onlink/README.md) | Player memory, number exchange and a private gift across restarts. Optional checks cover a three-person ferry crossing, phone recovery, world rules and five native browser suites | A local revision containing the Eastport tests. Chrome for multiplayer |
| [Family Week Planner](../examples/projects/planner/README.md) | Backend, identity and a two-person carry-over at the ISO year boundary. Optional tests cover routines, shared meals, walks and conflicting undo requests | Matching frontend and backend installs, Node 20 for native SQLite, Chrome. Synthetic family accounts only |
| [Timekeeper](../examples/projects/timekeeper/README.md) | Tracking, [overnight editing](timekeeper-coverage.md), report boundaries, real CSV downloads and Flutter web touch controls. `full` adds the Flutter suite | Cached Flutter SDK, web artifacts and locked pub packages. Chrome touch emulation is separate from physical device checks |
| [Dynamite Deluxe](../examples/projects/dynamite/README.md) | Input replay, relay outcomes, local two-seat controls, types and Vitest rules | Matching npm install, Chrome |
| [Pointtake](../examples/projects/pointtake/README.md) | Generated footage, replay frames, drawings, speech links and export timing | Python, Chrome, FFmpeg, ffprobe and eSpeak NG. The fixture supplies transcript timings. Add `--numpy VENV` with an existing compatible Parakeet environment to exercise the optional audio test. A skip leaves a review |
| [md-search](../examples/projects/md-search/README.md) | Ranking, filters, passage lines and edits in a generated corpus. Optional native tests and type checking | Bun with a matching hoisted install. A local fixture supplies fixed vectors. Model quality is outside this check |
| [QA Workbench](../examples/projects/workbench/README.md) | Types, receipts, intake, recovery, saved tests and browser checks. Optional suites exercise real workers, guest journeys, discovery and control recovery | Matching npm install and Chrome. Worker suites need nested bubblewrap support |

For example, `qa project add ../game/onlink-v5 --ref origin/main` uses the locally stored remote-tracking ref. No fetch is performed. `qa project add ../todo --id family-week-planner` supplies a meaningful short ID when the directory has a different name. `--node EXECUTABLE`, `--flutter SDK` and `--pub CACHE` override tool discovery. The Flutter SDK and cache paths should be dedicated tool directories without private data.

Automatically detected Node projects also [check for changed test scripts](recipe-drift.md) when planning a revision or a patch trial.

For Python projects with `pyproject.toml` or `setup.py`, inspect the proposed `unittest` commands. Workbench looks for committed `test*.py` modules at the root, in packages and under `test/` or `tests/`. Discovery follows `__init__.py` through packages. A directory outside a package gets its own fresh Python process. With one discovery directory the check ID is `test`. With several, use the displayed IDs such as `python-root` and `python-tests` in your ticket. A change to these directories requires a fresh inspection and registration.

Automatic Python discovery supports up to eight starting directories and a Git listing of up to 4,096 files and 2 MiB. It measures native unittest cases only. For pytest, custom loaders or other layouts, [supply your own profile](#bring-another-project). If you registered Python tests before directory checks were available, inspect and register again with `--replace`.

After a profile update, inspect it again and repeat the registration with `--replace`. Jobs queued under a different profile stop before using the changed setup. Old results remain accessible. `qa project remove ID` disconnects the checkout and keeps work history. Never include a credential in a profile, command, argument, request or fixture.

## Submit once and collect later

```sh
qa work plan timekeeper --checks reports,download
qa work submit timekeeper --checks reports,download --key ticket-421-rev3
qa work list --project timekeeper
qa work wait ID --summary
qa work show ID
qa work verify ID
```

Replace `ID` with the UUID from the receipt. A submission acknowledges a delivery. `wait` and `run` return a test exit code. Reads such as `show` succeed independently of the verdict. The optional delivery key is unique per project. Resending the same order recovers its receipt even if its original branch no longer exists. Reusing the key for a different order fails. A new measurement needs a new key. Removing the work also removes its key.

`qa work wait ID --timeout 120` stops waiting after two minutes without stopping the work. `qa work stop ID` requests cancellation. `qa work resume` drains outstanding deliveries if the submitter or machine was interrupted. The local server also supervises the queue while open. A job interrupted while running retains completed attempts and an interruption reason. It never silently starts that item over.

### Use a ticket or agreement

Save a text request or pipe one from another tool. The example verifies the assignee and the other person’s screen separately.

```sh
qa work run family-week-planner --summary --requirement - <<'EOF'
# Share a task over New Year

Acceptance criteria
- [carry/completion] Keep the assignee on completion and reopening.
- [carry/live-offer] Remove the carry offer from the other screen immediately.
EOF
```

Use `qa work draft PROJECT --requirement ticket.md` to inspect the editable `order` and recommendations without running anything. `plan` also shows the revision and missing coverage. `submit` queues the same request. The input limit is 12,000 characters, with up to 40 criteria of 1,000 characters each. Use a list, numbered ACs, or an English, German or French acceptance heading. An item following a heading on the same line counts too, as in `Acceptance criteria: [cart] Reject a second charge`. A single plain request becomes one criterion. Background text remains in the private work record. Exports include titles and criteria.

Use a bracketed link or a comma-separated list such as `[reports/midnight,download]`. Exact, unique check or case titles also assign proof. After a successful review, Workbench can reuse assignments for the identical brief and ordered criteria under the same installed profile. It rechecks the old evidence before reuse. A newer nonpassing submission or a different context prevents reuse. A [challenge](verification.md) that missed a fault or lost its proof blocks automatic assignment of that check. A [calibration](#check-that-the-tests-can-catch-faults) can also put a check and its named cases on hold. Explicit links stay visible with a warning.

Changing **Revision** in a new request refreshes automatic matches and keeps manual additions and removals for the same text. Editing the request starts a new match. Look for `mappings[].challenge` in the draft to see why a link was withheld or flagged. The optional `holds` map also lists affected checks you might choose by hand.

Words shared with test titles, test names or profile `keywords` suggest likely checks. Workbench can select relevant defaults from those suggestions, and uses the project defaults when it cannot narrow the scope. Only assigned checks can satisfy a criterion. Unmapped requirements stay open until tested. An optional check needs an explicit assignment or selection.

Pass an order with `qa work plan --file order.json`. Replace `plan` with `run` or `submit` when ready. Pipe JSON with `--file -`. See `qa work --schema` for the accepted fields.

```json
{
  "project": "timekeeper",
  "key": "report-check-17",
  "title": "Weekly report and CSV",
  "checks": ["reports"],
  "criteria": [
    { "text": "Clip report totals at midnight", "checks": ["reports/midnight"] },
    { "text": "Download both weekly files with the whole session", "checks": ["reports/whole", "download"] },
    { "text": "Verify the share sheet on an Android device" }
  ],
  "budget": 900
}
```

The title is a label. Criteria express what to verify. Mappings add required checks to the explicit selection, or to the defaults if `checks` is absent. Each linked check must pass for that criterion to pass. The last criterion above remains unverified even if all the executed tests pass. A green check only establishes what its assertions actually measure. For a Factory agreement, the [offline bridge](../examples/projects/factory/interop/README.md) binds selected checks to a saved request and produces a reviewer note. It never submits work to Factory or grants approval.

Use `check/case` in a criterion to bind it to a specific test. For instance, `carry/completion` can pass while `carry/live-offer` fails in the same Planner run. The whole check still runs and failures still block the work. The report links each case to its files. Select the whole check when every test matters.

Profiles declare a check's optional `cases` with an `id`, `title`, exact `test` and optionally `artifacts` drawn from that check’s required files. Give a nested TAP or Vitest test as a list of name segments, such as `["Calendar", "Copy"]`. Use the complete method label from Python's verbose output or the Flutter machine test name. Missing, renamed or duplicate names cannot establish a pass. Skips require review. The [Planner profile](../examples/projects/planner/project.json) shows two cases and their evidence.

| Exit | Meaning for a foreground run |
| --- | --- |
| 0 | All selected checks and mapped criteria passed |
| 1 | At least one measured failure |
| 2 | Incomplete work, invalid input, timeout, missing evidence or blocked setup |
| 3 | Review needed, for example skipped cases or a changed comparison suite |
| 130 | Cancelled |

Read stdout even after a nonzero test exit. `--summary` returns a `qa.work.receipt/v1` object with a link, primary test counts, criteria, failures, comparisons, missing and omitted checks. The full `qa.work/v1` object records each attempt. A check can cover many tests. Totals exclude confirmations and comparisons. A command-only check contributes no test count. Optional larger suites can overlap other checks, so counts across checks need not represent unique tests.

### Follow an open request

Use **Tests → Test a requirement → Local project** or **Local projects → New request**. Paste a story or load a Markdown file. Pick the suggestions you can justify. Add multiple links if a requirement needs more than one test. The browser previews the actual revision and rechecks the plan at submission. A changed ref, patch or project setup needs a fresh preview. CLI users can supply a plan's `stamp` with `--expect HASH` on submission.

**Open requests** and `qa work list --open` show unfinished, failed and unsupported criteria across projects, including disconnected checkouts. A healthy default suite does not resolve a separate request. Patch trials have their own results and never close committed requests.

Select **Update coverage** to correct assignments. To add a check from the terminal, use the criterion numbers in `qa verify --brief`, starting at 1. This example links the second criterion to one planner example and adds two checks to the third. Inspect the proposal before using the returned stamp.

```sh
qa project show family-week-planner
qa work revise "$id" --assign 2=carry/completion,3=identity,3=storage --plan
qa work revise "$id" --assign 2=carry/completion,3=identity,3=storage --expect STAMP --summary
```

`--assign` preserves every existing link, criterion and selected check on the original revision. Use the latest work ID for that request. To replace links or supply a new revision, edit the checks in the following JSON, keeping the criterion text and order. Leave unassigned criteria without a checks field.

```sh
qa work show "$id" --summary |
  jq '{criteria: [.criteria[] | {text} + if (.checks | length) > 0 then {checks} else {} end]}' > assignments.json
qa work revise "$id" --file assignments.json --plan
qa work revise "$id" --file assignments.json --summary
```

Each revision keeps the earlier check selection, adds newly assigned checks and reruns the original commit unless `ref` is supplied in the file. A new measurement links back to the original. A later unrelated pass cannot close it. Different test names after a failure, a changed setup or contradictory results on the same commit keep the request in review. Lost evidence reopens it. Cancellation abandons that attempt and leaves prior results available.

A linked request can move only to a descendant of the tested commit. Use a separate `qa work run PROJECT --ref REVISION` to explore an ancestor or another branch. To settle a failure before a test is dropped, the complete matching pass must follow that failure in Git and lead to the revision under review. Workbench keeps the issue visible if history is unavailable, the pass was interrupted, or another run contradicted it on the same commit. A conflicting run can reopen a request even when submitted separately. Skipped tests leave reference comparisons uncertain.

Removing a failed product receipt deletes its details, files and patch. While later measurements of that project remain, the bench keeps the affected check IDs and fingerprints, commit and receipt identifiers so removing evidence cannot certify a replacement test. The marker is excluded from work listings and disappears when the later measurements are removed.

## Work across projects

```sh
qa work board
qa work sweep --mode updates --plan
qa work sweep --mode updates --expect STAMP
qa work sweep --mode missing
qa work sweep --project factory,timekeeper --mode attention
qa work sweep --mode requests --plan
qa work sweep --mode requests
qa work sweep --background
```

The default sweep runs all defaults in each registered project. `missing` selects defaults with no current measurement. `attention` also rechecks unresolved defaults and optional checks with a known problem. It leaves untouched optional checks alone. Preview the scope with `--plan`. A broken or already busy project is reported separately so the others can continue. Foreground results include final project status, even on a no-op sweep. Background results acknowledge the queued items. Each project runs in the same FIFO queue. A project test needs no live browser QA session.

Use [`--mode updates`](updates.md) to check intervening changes, unresolved optional checks, open tickets and previously confirmed repairs in one pass. Each ticket keeps its own assignments and comparison. Recurring failures reopen the original request. Review the initial baseline, skipped projects, held ranges and blockers in the preview.

The board and `qa state` show `defaultVerdict` for the default set and `verdict` for the project, including problems seen in optional checks. A default-only run can pass while the project still needs work. After a new commit, an earlier optional issue remains flagged for a recheck. The `attention` list gives the check IDs. A foreground project sweep reflects outstanding project issues in its exit status. Individual work and verification receipts measure only their requested scope.

Use **Review new commits** in Open requests or `--mode requests` to follow tickets across projects. Workbench queues each eligible ticket once against a newer local descendant of its tested commit. It keeps all assignments, optional checks, the reference commit and the budget. A shared default check passing cannot resolve an unrelated ticket. Each new receipt links to the original request.

The preview shows every selected revision, check list and budget. Supply its `stamp` with `--expect HASH` to reject a changed selection. A ticket at the same commit is skipped. Missing assignments, a changed profile, a disconnected history or conflicting measurements need attention. Use the linked report to investigate those. The foreground result includes `remaining` and returns a nonzero exit code while requests in scope remain unresolved. The default-check status of each project is reported separately.

The board distinguishes current measurements, failures that reproduced in clean copies, mixed results, coverage changes and failures seen on earlier revisions. A different passing test cannot verify the one that failed. A stopped run never clears a failure. The board and each report recheck stored evidence. A damaged proof invalidates the affected pass while preserving the original measurement and test counts. Use `qa work verify ID` to re-read every recorded artifact.

## Check that the tests can catch faults

Open **Local projects → Test reliability** or run the commands below. Each built-in profile supplies small, deliberate faults in project code. A control tests whether the named check can detect one specific regression. For example, the Onlink controls challenge publication consent and billing.

```sh
qa work calibrate --plan
qa work calibrate --expect STAMP
qa work calibrate factory --again
qa work calibrate timekeeper --controls ignored-pause --plan
```

The preview shows the local commits, checks, expected failures, patch hashes and any blockers. It executes no project code. Use its `stamp` with `--expect` to reject changed selections. Omit both flags to submit directly. The default runs only controls without a current, intact detection. `--again` repeats the full selection. The notification control requires the optional Android setup and can take several minutes per attempt. `--background` returns the queued IDs immediately.

Each control changes one unique, single-line fragment on a private copy. The worker runs the chosen check twice on independent modified copies and once on the same clean Git commit. All three reports must contain the same tests and the required evidence. The workbench keeps two separate answers.

* `calibration.state` reports what the test detected. `caught` requires the expected test alone to fail twice and pass on the original. `missed` means both modified copies passed. `different` means a different set of tests failed consistently. Missing tests, broken references, inconsistent results, skipped cases and damaged proof are inconclusive. An obsolete or ambiguous source fragment blocks the control before execution.
* `verdict` reports what happened to the modified program. A detected fault has a failing verdict by design. These runs stay out of project status, requests and ordinary recent work. Follow an ID with `qa work show ID --summary`, `qa work verify ID` or `qa work export ID --out fault.zip`. Use `calibrate --again` to repeat a control.

A recorded `missed` or `different` result stops new drafts from automatically assigning that check by title or past success. Other criteria can still match. An untried or inconclusive control alone creates no requirement. A standalone calibration leaves ordinary product verdicts and open requests unchanged.

To restore automatic matching, strengthen the test or revise the faulty control, then run `qa work calibrate PROJECT --controls CONTROL --again` on the registered revision. Recovery requires intact proof of the currently installed control with the same ID and check, measured after the miss on a Git path from that miss to the requested revision. A sibling branch, an earlier commit or a different control cannot clear it. If that proof disappears, the warning returns. Removing a failed calibration retains private identifiers and fingerprints for this guard, without its patch, logs, titles or test text. This history applies within one installed check profile. Reinstalling with a different default ref, checkout or set of commands starts a separate history. Selecting a revision for a single request keeps the existing profile.

Foreground calibration exits 0 when all selected controls were caught, 1 for missed or different failures, 2 for gaps or blocked work and 130 for cancellation. A preview or background submission can exit 0 before measurement. Check `items`, `retained`, `blocked` and `skipped`. Profiles without controls are listed separately in a multi-project run.

For a custom profile, add a `controls` array. An entry names an existing check with structured results, a tracked source path and the exact expected test name. Use an array of names for nested TAP or Vitest cases. A request can select installed controls by ID only.

```json
{
  "id": "wrong-total", "title": "Overcharge one cent", "check": "invoice",
  "path": "src/total.js", "before": "return amount + tax", "after": "return amount + tax + 1",
  "failure": "keeps the invoice total in cents"
}
```

Review the change and choose a narrow test. A detection shows sensitivity to this particular change on this commit. It cannot establish complete coverage or rule out an unrelated reason for the same assertion to fail.

To extend a detected or custom profile, put one or more entries like the one above in a JSON array. Add `--controls faults.json` to both `qa project inspect` and `qa project add`. Keep the same registration flags and use `--replace` to update an existing project. Each registration starts from the proposed profile, so include all of your additions in the file. The detected commands, fixtures and checks for changes to the test layout still apply. If the original request had no applicable controls, [retry that challenge](verification.md#when-the-original-challenge-had-no-matching-controls) to preserve its ticket and evidence.

## Compare a change

For [additional checks selected from the diff](changes.md), run `qa work plan PROJECT --affected` or `qa verify PROJECT --since REF`. Plain patch trials include this selection when available. Named check or criterion scopes can opt in with `--affected`.

```sh
qa work retry ID --summary
qa work retry ID --ref NEW_COMMIT --against OLD_COMMIT --summary
qa work trial ID --tracked --plan
qa work trial ID --tracked --expect STAMP --summary
qa work trial ID --patch fix.patch --background
qa work run family-week-planner --checks carry --patch fix.patch --summary
qa work run timekeeper --checks navigation --tracked --summary
```

For uncommitted repairs, open a finished project receipt and choose **Test a private fix** or use `qa work trial ID`. Choose tracked edits or a Git patch. Review the pinned commit, patch hash and checks, then start the trial. It keeps all of the receipt’s checks, brief and acceptance criteria. Changed-file rules can add checks. Use `--budget SECONDS` if the comparison needs more time. The original observation must still have its evidence. Use the newest receipt for a request with follow-ups.

A trial compares the patched copy to a fresh copy of the original **candidate**. When the original failure or set of tests cannot be reproduced, a passing edit still needs review. Trials leave open requests and project status alone. Use `qa work retry TRIAL_ID` to replay the same patch. After committing, repeat the original verification or retry the original work on the new ref to measure the actual fix. Any earlier reference comparison still belongs to that committed request.

An open request can link to its latest tested patch. Workbench checks the retained patch, verifies the original failure and confirms the same named examples now pass. An incomplete or different latest trial hides that suggestion. Look for `candidate` in `qa work list --open` or select **Review tested patch** in Projects. **View changes** opens the tested diff, and **Download tested patch** retrieves its exact bytes. This is a private review copy. Inspect it before applying or sharing it. A committed follow-up is still required.

If another run of that ticket still fails, the patch may now appear as `earlierCandidate`. Open the latest request and choose **Recheck earlier patch**. This compares the retained bytes with the latest measured commit in new private copies. A conflicting patch needs a fresh edit. Workbench leaves the checkout untouched and never transfers a passing verdict from the earlier trial. The local `qa work show ID --summary` output links related work in `followup`.

```sh
qa work trial LATEST_ID --from-trial TRIAL_ID --plan
qa work trial LATEST_ID --from-trial TRIAL_ID --expect STAMP --summary
```

A retry keeps the original check profile and pins the old commit unless given another ref. If you replace commands, fixtures or the project checkout, inspect the new checks and submit a fresh request. This guard includes private patch retries. Updating only calibration controls leaves the test profile unchanged. For a code comparison, the same profile runs on both revisions. A changed set of named tests, incomplete output or a missing reference prevents a passing comparison. A repeated failure means the same uniquely identified test cases failed again. Check their diagnostics before attributing a common cause.

Look for **New failures**, **Still failing** and **Now passing** in the comparison. Two versions can have the same total and fail different tests. Individual changes require matching suites, complete failure lists and, when the candidate fails, confirmation of the same failures in a second clean copy. Ambiguous names, skipped tests, partial lists or missing evidence suppress these claims. The overall verdict stays conservative. For Node assertions, the private receipt can show small numeric or boolean expected and observed values. Summary and evidence exports omit diagnostic excerpts.

For Node tests, the private receipt also distinguishes the test declaration from the first source location in the stack inside `/work`. If a setup or cleanup hook fails, the failed test still counts. Inspect the hook before attributing the problem to the product. A hook failure cannot prove a regression, a successful repair or detection of a deliberate fault, even if it happens twice.

By default the worker reads committed bytes only. `--patch FILE` applies a text diff to a private Git index and compares the resulting tree with that commit. `--tracked` includes the staged and unstaged difference against the checked-out HEAD, including staged additions. It excludes untracked files. Inspect changes for secrets first. Both forms accept up to 2 MiB. The exact patch stays in private local history for replay. `qa work patch ID --out copy.patch` retrieves it. Patch bytes are excluded from exports. Trial results never certify the unpatched revision. The source checkout, its index, refs and object store stay unchanged.

`qa work verify ID` also checks the locally stored patch against its original length and hash. If it is unavailable, the historical measurements remain visible, verification reports `patchIntact: false` and Workbench cannot replay or export that trial.

After a confirmed regression between two local commits, select **Find the change** in the failed check. The [regression guide](regression-isolation.md) explains how to narrow the range, inspect adjacent commits and see why a search stopped. The CLI can do this unattended with `qa work isolate ID`.

## Keep or share proof

```sh
qa work evidence ID
qa work compare ID
qa work compare ID --check navigation --name next-period.json --attempt reference
qa work evidence ID --check download --name last-week.csv --out review.csv
qa work export ID --out result.zip
qa work export ID --include evidence --out with-evidence.zip
qa work verify --file with-evidence.zip
```

Choose **Compare evidence** in a finished work report. Workbench matches the full filename inside the same check. A reference comparison shows the original on the left and the candidate on the right. A confirmation shows the first run and its repeat. An unpaired file is listed on the side where it exists. Command logs stay out. Different bytes, timing or changing fixture data alone cannot prove a regression.

Select **Changes** on same-size screenshots to highlight differing pixels at the browser comparison threshold. Images over four megapixels, mismatched dimensions or a large overlay can be viewed without a highlight. JSON previews show up to 50 changed fields in small files (256 KiB each), with arrays matched by index and paths written as JSON Pointers. Inspect the originals for exact formatting, large numbers and long fields. The CLI lists file metadata by default. Choose a specific check and filename for pixel counts or private field values. Limit comparisons to a repeat with `--attempt confirmation`.

Every ZIP contains a script-free HTML report, Markdown brief, JSON receipt and hash manifest. The default omits artifacts, raw logs and assertion excerpts. `evidence` adds captured test files. `all` includes command lines and logs. Review all labels, screenshots and file contents before sharing. Downloads and extraction verify hashes, refuse missing proof and never overwrite an existing destination from the CLI.

Verify the original uncompressed ZIP before unpacking. The verifier checks internal consistency and file hashes. It cannot authenticate the author, prove the quality of an assertion or verify omitted bytes. The archive limit is 96 MiB overall and 8 MiB per file. Use `qa work remove ID` to permanently delete a completed receipt, its stored change and local evidence.

## Bring another project

For simple Node, Vitest, Python unittest or Flutter projects, inspect the detected profile. A custom trusted profile is an ordinary JSON file. The smallest example for a repository with Node tests and no external dependencies follows.

```json
{
  "format": "qa.project/v1",
  "name": "Calendar",
  "checks": [
    {
      "id": "rules",
      "title": "Calendar rollover rules",
      "command": ["node", "--test", "--test-reporter=tap", "test/rules.test.mjs"],
      "report": "tap",
      "minimum": 3,
      "timeout": 60
    }
  ]
}
```

Register with `qa project add PATH --file profile.json --id calendar`. Inspect `qa project --schema` and the [bundled profiles](../examples/projects) for optional fields. Commands and preparation steps are argument arrays. Supply `cwd` relative to the project, `modules` as package directory names (`.` for the root), `browser` for Chrome and Workbench's Playwright, or `flutter` for the offline SDK. `--fixtures DIR` freezes top-level `.mjs`, `.py`, `.sh` and `.dart` helpers, up to 512 KiB, under `/bench/fixtures` in a custom profile.

Use `tap` for Node's complete TAP report, `unittest` for verbose Python results, `vitest` for JSON stdout and `flutter` for machine events. Only `exit` explicitly accepts a successful command without counting tests. Checks may require named PNG, JSON, CSV and text files under `$QA_ARTIFACTS`. Absent or malformed required evidence prevents a pass.

A randomized test can [replay its generated inputs](replay.md) in confirmation, comparison, retry, trial and investigation runs. The installed check declares one JSON artifact. Workbench supplies only that file and verifies that the fixture reports the same bytes. See the [Onlink example](../examples/replay/onlink).

### Isolation and limits

The workspace uses `QA_WORKBENCH_HOME` when set, otherwise the normal XDG configuration and local data directories. Under these directories, project definitions live in `projects/` and the queue, local inputs and evidence in `work/`. Source copies are temporary. GPU, desktop, microphone and physical device testing are outside this harness.

Each attempt starts in a fresh writable view of the Git tree with a temporary home, private loopback networking, a restricted set of tool directories and no inherited credentials. Dependencies and SDK paths are trusted inputs. npm bindings compare installed package and lock metadata with the selected commit. To use Bun, set `bun: true` on the check and optionally register with `--bun EXECUTABLE`. Its module mounts require a matching single-workspace hoisted v1 text lock. Metadata checks cannot authenticate every installed file. A mismatched dependency tree needs a matching installation. Tests can still fabricate output, so register only code and profiles you trust.

The [Timekeeper virtual phone](../examples/projects/timekeeper/README.md#android-notification-actions) is a separate opt-in check. Register the built-in recipe with `--android` to expose `notifications`. It builds offline, then starts its own emulator under KVM in a separate namespace. Only the device stage receives the APK and KVM access. No user device or existing AVD is connected.

The worker samples temporary evidence every 250 ms and stops an attempt if it sees more than 240 entries, over 64 MiB or less than 256 MiB of free space. A fast writer can exceed these thresholds between samples. Plan space for the source copies and retained results as well.

A run has a default 30-minute execution budget, separate from queue time. The runner tries each selected check before spending remaining time on confirmations and reference checks. Failed checks repeat once unless `--no-confirm` is set. Per attempt the combined log limit is 8 MiB and imported evidence is limited to 64 files totaling 32 MiB. Git trees can contain up to 50,000 entries and 512 MiB of file data. Repositories with submodules or symlinks outside the checkout need a different source layout.
