# One request, one result

For a deployed site use [`qa verify --environment staging`](deployments.md). For an installable app use [`qa verify --android NAME`](android-driver.md). For several of these together use a [release suite](release-suites.md). **Results** links directly to the reports. All accept the same background, evidence, repeat and export controls as project jobs.

Run `qa verify` from anywhere inside a [registered project](projects.md). Workbench resolves its Git revision, runs the installed checks in private copies and repeats failed measurements. A combined request can include several projects and existing browser collections. The response names each measured revision, the included and omitted checks, outstanding criteria, proof links and the next step for any unsuccessful target.

In the local app open **Local projects → Combined reports**. Select projects and saved browser collections or load a JSON request up to 256 KiB. **Review selection** shows the pinned scope without starting work. Expand **Inspect coverage** to see assignments and omissions. **Run verification** starts a background request. **Verify all projects** on the project board starts the registered defaults directly.

## Choose a scope

```sh
qa verify
qa verify --affected
qa verify factory --challenge
qa verify timekeeper --checks navigation --investigate --against HEAD~9 --brief
qa verify --tracked
qa verify --patch fix.patch --out trial.zip
qa verify factory onlink-v5 --out results.zip
qa verify --all
qa verify --all --brief
qa verify --collection checkout,account
qa verify --file examples/verify.json --out review.zip --include evidence
```

Without a project name, the current folder must belong to exactly one registered checkout. `--all` means all registered projects, using the default checks in each. A collection-only request runs only those saved tests. Workbench never searches other workspaces for a matching target.

Use `qa verify --brief` or `qa verify --result ID --wait --brief` for a short Markdown handoff. **Markdown handoff** on the report downloads the same view. The handoff puts work that needs action first. It names measured revisions, failed examples, coverage gaps, checks outside scope and commands to inspect the proof. It shows up to eight targets and three detailed rows per target and calls out omissions. Omit `--brief` for the full JSON. Both forms use the same exit status. Combining `--brief` with `--out FILE.zip` includes the archive digest in the handoff. Review any private test names before sharing.

When reopening an old result, check **Latest linked request** and **Review tested patch**. These local links also appear in the CLI’s `followups` and the Markdown handoff. A failed result keeps its original verdict even after a linked committed fix passes. Look at the follow-up’s work ID and commit for the newer result. The offline ZIP and its result JSON cover the original measurement only.

Repeating a verification measures committed code. The preview lists relevant private patches in `excludedTrials`. If a repeat still fails, use [Recheck earlier patch](projects.md#compare-a-change) to compare a retained fix with that newer measurement.

Use [changed-file selection](changes.md) with `--affected` or `--since REF`. The preview records additional checks and flags test files that would only run in part or remain outside the selected commands. Unscoped patch trials do this automatically when rules are installed.

For a single project, use `--checks ID,...`, `--ref REF`, `--against REF`, `--budget SECONDS` or `--requirement FILE|-`. Untracked files stay out. `--tracked` includes staged and unstaged tracked edits. `--patch FILE` tests a proposed text patch in a disposable copy. Each compares the change with its unmodified base, retains the private patch locally and leaves the original checkout untouched. Inspect edits for secrets first.

```sh
qa verify timekeeper --requirement - <<'EOF'
# Edit a night shift
- [editing/discard] Discard the pending break but keep the tag.
- [editing/split] Keep the handover when splitting at midnight.
EOF
```

An unassigned requirement stays open even when all selected tests pass. Use `qa work show ID --summary` to inspect the project receipt and `qa work revise ID --file assignments.json` to verify updated coverage. Reuse an assignment only when the check proves that specific requirement.

## Check that the tests can fail

Select **Challenge the tests** when building a combined report or pass `--challenge`. In a JSON request set `"challenge": true` on each project where you need it.

```sh
qa verify factory --affected --challenge --plan
qa verify factory --affected --challenge --background
qa verify --result ID --wait --out reviewed.zip --include evidence
qa verify --audit reviewed.zip
```

Workbench runs the product checks first. For each passing check with a [registered control](projects.md#check-that-the-tests-can-catch-faults), it makes the prescribed one-file change in two fresh copies and runs a third clean reference. The clean test must agree with the original check. Only the expected failure may occur in both modified copies. The modified copy's own result remains failed when the control is caught. Fault attempts are separate from product test totals.

Each project lists the checks without controls. At least one control must apply, and every applicable fault must be caught, to pass the requested challenge. A missed fault or a different failure requires review. A broken substitution or missing evidence makes the challenge inconclusive. A product failure remains visible. Report and work IDs open the original observations, and each measured trial has its own supporting report in the ZIP.

The original product run keeps its own result. A pending, missed or incomplete challenge holds the affected checks out of automatic ticket assignment. A challenged ticket stays in `qa work list --open` with a link to the verification. After strengthening the test, use `qa verify --repeat ID` to run the same challenge on the new commit. Workbench verifies the fault evidence again before reusing an assignment. A plain pass, a successful run on an older branch or removal of the report cannot settle a missed challenge.

This option works on committed snapshots. You can combine it with change selection or a comparison. Private patches need their own verification. Preview the extra time limits before running a large group. A request can cover up to 40 faults. A repeat makes fresh measurements and will stop for review if the registered fault definitions change. To reuse earlier measurements of the same controls on an unchanged commit, use `qa work calibrate` separately.

### When the original challenge had no matching controls

Install a [reviewed control](projects.md#check-that-the-tests-can-catch-faults) for one of the **original** checks. Reuse the same path, profile and registration options. Then choose **Review new controls** on the report or preview a fresh challenge on the linked request.

```sh
qa project inspect ../billing --id billing --controls faults.json
qa project add ../billing --id billing --controls faults.json --replace
qa verify --repeat ID --add-controls --plan
qa verify --repeat ID --add-controls --expect STAMP --background
```

The preview names each fault, its check and any uncovered checks. A successful challenge can now settle the open request. The earlier report still records the gap. This exception applies only to a challenge that originally tried zero faults and remains the latest linked measurement. A real miss or blocked fault stays pinned. Adding a different test, dropping a missed control or changing project commands cannot certify the original challenge.

## Find a regression in the same run

Select **Find where a test started failing**, pass `--investigate` or set `"investigate": true` for a project. Use a committed revision. For example, to test the last nine commits and investigate one regression on the same checks, run the following from the registered checkout.

```sh
qa verify --since HEAD~9 --investigate --plan
qa verify --since HEAD~9 --investigate --expect STAMP --background
qa verify --result ID --wait --brief --out report.zip --include evidence
```

The preview identifies the comparison. A selected `--against` takes priority over `--since`. Otherwise Workbench looks back along the local first-parent history for the nearest intact pass covering all defaults under this profile. With no such pass it uses the immediate parent. An initial commit has no parent. The range must fit within 65,536 commits. Use a specific ref when reproducing a particular report. A repeat keeps the exact reference commit.

The earlier result only selects a revision. Workbench tests that revision afresh. With `--affected`, the comparison also determines the file range unless you provided `--since`. One named suite must fail the same way twice and pass on the reference. The first eligible check in profile order gets up to six intermediate commits per project, each tested twice with its own time limit outside the project budget. Other failures remain in the report. To search another check use `qa work isolate WORK_ID --check ID --plan`.

An adjacent pair shows one observed pass-to-fail transition on the first-parent path. A failure might have appeared and disappeared elsewhere. A different suite, a skipped example, conflicting attempts or a missing measurement ends the search without claiming a boundary. A stopped search leaves a confirmed product failure visible. The probe limit can leave a wider range. Probe runs have separate links and do not affect product counts or resolve tickets.

Local rechecks replay the same probe IDs against Git history. Withdrawing any required evidence invalidates that range without substituting a later search. The ZIP auditor verifies the linked attempts, step order, counts and test identities. Establishing Git ancestry requires the local repository.

## Save a repeatable selection

Use `qa verify --schema` for the request format. [The four-project example](../examples/verify.json) uses the bundled profiles, including two optional multiplayer and planning workflows. Set the project IDs to your registered names. A saved browser collection can join the same request.

```json
{
  "format": "qa.verify/v1",
  "title": "Night shift and downloads",
  "projects": [
    {
      "project": "timekeeper",
      "checks": ["reports", "editing", "download"],
      "criteria": [
        { "text": "Both halves retain the handover.", "checks": ["editing/split"] }
      ]
    }
  ],
  "collections": ["saved-report-pages"]
}
```

Each project entry can specify a tracked Git ref, a comparison ref, a budget in seconds, installed check IDs, ordered criteria or a brief. A brief without supplied criteria uses local intake. The file accepts up to 40 distinct targets. It cannot register commands, grant permissions, supply an account, opt into models, disable confirmation or reuse an earlier delivery key.

Run `qa verify --file release.json --plan` for a read-only preview. To freeze that scope, pass the returned `stamp` with the same input and `--expect STAMP`. Workbench checks the selection before submission and pins each project again when it reaches the queue. A changed input is reported. Other targets can still run when one is blocked.

Workbench uses the same saved-plan readiness check as [collection preview](evaluating-tests.md). It executes only ready tests, in collection order, using the saved environment. A test may visit an authorized site and use its configured preparation and session. A submission, model-only plan, withdrawal, changed setup or missing test stays visible for separate attention. A simulated environment is labelled. This request never answers approval prompts on your behalf.

## Leave a run unattended

```sh
qa verify --file examples/verify.json --background
qa verify --list --last 10
qa verify --result ID
qa verify --result ID --wait --out reviewed.zip --include evidence
qa verify --stop ID
qa verify --remove ID
```

Save the returned ID. The CLI and web app share local reports. Closing the tab, server or calling terminal after background admission leaves the coordinator running. Use the ID to return to the same selection even if other requests start. `--result latest` picks the most recently admitted request when you ask. `--wait` follows that ID. A second identical active request is refused.

The list shows recorded outcomes. Opening a report, choosing **Recheck evidence** or running `--result ID` verifies the original work and browser attempts again. None of these rerun a test. Missing files, withdrawn expectations or disputed browser evidence can invalidate a pass. A newer passing run cannot substitute for lost proof. Changes to a branch after completion do not extend the earlier result to the new commit.

Stopping requests cancellation of the current attempt and skips later targets. If the coordinator itself disappears, the report is marked interrupted. Check the linked project queue and browser history before resubmitting. Removing a finished report leaves its project work, separate runs and previously exported files intact.

## Check a fix

Open the earlier report and choose **Run again**. Check the selection, including any resolved commits, then choose **Start run**. From the terminal the same flow is available with the verification ID.

```sh
qa verify --repeat ID --plan
qa verify --repeat ID --expect STAMP --background
qa verify --result NEW_ID --wait --out after.zip
```

Repeating creates fresh work and fresh browser runs. The new report records the earlier verdict and commit for each target. This is a history of decisions. A result recorded as passing can subsequently lose its proof. Open the earlier report to check whether that evidence still holds.

- Branches follow the current local ref. A pinned commit stays pinned. Existing comparison commits stay fixed. A ref that moved backwards or onto another line of development requires a new selection.
- Every earlier project check remains in scope. An explicitly linked request carries its latest assignments and any added checks forward. Matching text alone cannot join two requests. Repeating an old report can thus verify an assignment you corrected later.
- Changed profiles, removed predecessor work and changed saved test membership or definitions block those targets. Other authorized targets can proceed. Review a new selection to accept a different scope.
- To try a fix before committing, open **Test a private fix** on the project's receipt or run `qa work trial WORK_ID --patch FILE --summary`. This keeps the original criteria and checks, tests the unmodified commit again, and leaves the request open. Use `--tracked` for edits on the same checked-out commit. Replay it with `qa work retry TRIAL_ID`. [Private trials and committed comparisons](projects.md#compare-a-change)

## Read and audit the result

- `ready: true` requires a fresh pass for all selected targets. Inspect the chosen scope and omitted checks. An unrelated open request is outside that claim.
- `items[].rows` distinguishes observed failures, comparison results, skipped or unverified work and the browser runs created for this request. A previous pass cannot fill a blocked slot.
- `items[].criteria` records which checks supplied each claim. Look for an uncovered criterion even if other checks on that project failed.
- `items[].issues` and `next` explain missing proof, changed revisions or contradictory measurements. Follow `view` in the local app for the underlying result.
- Evidence is checked again after the last target runs. The workbench compares a claimed pass with its original command output and cross-checks saved browser observations against the report written when the test finished. Cancellation stops the active attempt and leaves later targets unstarted. It preserves completed measurements.

| Exit | Meaning |
| --- | --- |
| 0 | All selected targets passed, preview has no gaps, a background request was accepted or an archive is intact |
| 1 | At least one measured failure |
| 2 | Still running, incomplete, blocked, invalid input or failed export |
| 3 | Review required |
| 130 | Cancelled |

Use `--out NEW.zip` to write a private summary archive. Extract it and open `index.html` without a server. The report links to nested work receipts or saved-test reports. `verification.json` is the same result with local path redaction and no packaging metadata. `brief.md` is the short handoff.

`--include evidence` adds project artifacts and browser screenshots. Logs, patch bytes, private review notes and project commands stay out. Test names, requirements, data files and pictures can still contain private details. Inspect a bundle before sharing. The limit is 96 MiB overall and 8 MiB per file. A packaging failure leaves the measured result available with `bundle.intact: false`. Existing files are never overwritten.

```sh
qa verify --audit review.zip
qa verify --audit review.zip --expect SHA256
```

Add `--junit NEW.xml` to a fresh run or to `--result ID --wait` for a test report your CI system can read. Every result other than a pass is a failure or an error. The [CI guide](ci.md) has a complete script for unattended release checks.

The audit checks the original uncompressed ZIP, listed hashes, nested receipts and overall status without running any tests. `intact` describes the package. A report of a failure can be intact and still have `ready: false`. Supply the original `bundle.sha256` received through a trusted channel to check the exact bytes. Hashes alone cannot identify the author.
