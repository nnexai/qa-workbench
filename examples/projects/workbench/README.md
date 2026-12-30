# Verify QA Workbench

Run from the checkout on Linux with Git, Python 3, bubblewrap, Node 22.18+, dependencies matching the committed npm lockfile and Chrome or Chromium. Each check gets a disposable copy of the selected Git revision. Browser tests use local pages and synthetic data.

```sh
export QA_WORKBENCH_HOME="$(mktemp -d)"
node src/cli.ts project add . --id qa-self
node src/cli.ts project doctor qa-self
node src/cli.ts verify qa-self --out "$QA_WORKBENCH_HOME/result.zip"
node src/cli.ts verify --audit "$QA_WORKBENCH_HOME/result.zip"
```

To update an existing registration, use your current workspace and substitute its project ID for `qa-self`. Review the recipe with `project inspect . --id qa-self` and add it again with `--replace`. Registration freezes the check list. Older revisions without the selected test files need their matching profile.

## What the default verifies

| Check | Minimum | Scope |
| --- | ---: | --- |
| `types` | Exit 0 | Type-check the project without emitting JavaScript |
| `proof` | 33 | Test counts and identities, controls, receipts, handoff integrity and repeated JSON fields |
| `intake` | 7 | Ticket parsing, mapping limits, delivery keys and recovery after a worker exits |
| `evidence` | 7 | Coverage history, matching expectations and comparable rechecks |
| `saved` | 10 | Distinct saved cases, withdrawals, altered results, missing or damaged proof and private feedback |
| `verify` | 5 | Request limits, fresh browser runs, detached proof, interrupted coordination and reopened reports |
| `browser` | 6 | Browser smoke checks, responsive UI and blocked startup |

Check `ready`, `verdict` and the omitted checks before signing off. An intact ZIP can document a failure or incomplete evidence. Use the work ID from `items[].work` with `work show ID --summary` for named cases. To inspect the raw TAP counts, use `work evidence ID --check proof --name stdout.log --out proof.tap`.

For a narrower ticket, link each requirement to a named case. This runs only `intake` and `proof` and reports the outcome of each linked test.

```sh
node src/cli.ts verify qa-self --requirement - <<'EOF'
# Incomplete work stays visible
- [intake/recovery] Recover the last interrupted job without waiting for a status read.
- [proof/skips] A skipped TAP test cannot count as a clean pass.
EOF
```

## Wider checks

```sh
node src/cli.ts verify qa-self --checks batch,history,browser-extra
```

`--checks` replaces the defaults. This second run adds 28 batch and collection tests, 26 history, review and handoff tests, and 18 browser tests for downloads, comparisons, focus and screenshots.

## Offline checks for changed behavior

Run these five optional checks alongside the non-browser defaults. They need no browser, model, accounts, Bun installation or network access.

```sh
node src/cli.ts verify qa-self --checks types,proof,intake,planning,selection,profiles,decisions,criteria \
  --include evidence --out "$QA_WORKBENCH_HOME/offline.zip"
node src/cli.ts verify --audit "$QA_WORKBENCH_HOME/offline.zip"
```

| Check | Minimum | Scope |
| --- | ---: | --- |
| `planning` | 4 | CLI registration, package hooks, first-parent history and evidence links |
| `selection` | 8 | Changed files, renames, candidate patches, test command drift and challenge eligibility |
| `profiles` | 11 | Built-in routing rules, installed package metadata and the Bun report adapter using fixtures |
| `decisions` | 4 | Inline acceptance items, unresolved failures, obsolete controls and renamed comparison tests |
| `criteria` | 18 | Browser planning, fresh approval, unsupported requirements and incomplete outcomes without visiting pages |

With `--affected`, changed source or test files can add these checks. A partial selection still needs review. Inspect the selection with `verify qa-self --affected --plan`. A historical revision may lack a required file or named test. Use a matching profile before drawing conclusions about that revision.

The decision tests run tiny local Node fixtures and feed their TAP results to the history and comparison functions. They measure those decisions directly. They do not start a second work queue or produce real worker receipts.

## Test the workers and browser journeys

These six optional groups run with fresh local state. The first three create disposable Git repositories and execute registered commands in a second layer of isolated workers. They need a Linux host that permits nested bubblewrap and user namespaces. Allow time for the complete series. A timeout, a skip or a missing prerequisite leaves work to review.

| Check | Minimum | Scope |
| --- | ---: | --- |
| `workers` | 97 | Registration, installed dependencies, work queues, isolation and evidence |
| `jobs` | 51 | Combined reports, approvals, challenges, repeated runs and regression searches |
| `tickets` | 75 | Assignment, private trials, linked repairs, replay and update sweeps |
| `journeys` | 125 | Guest browser actions, local responses, screenshots and result handling |
| `interfaces` | 9 | Selected web journeys and reviewed Factory replies with local fixtures |
| `discovery` | 5 | Python unittest discovery across layouts, revisions and patches |

For broad coverage with each test file in only one group, run

```sh
node src/cli.ts verify qa-self --budget 4200 --background \
  --checks types,proof,evidence,saved,browser,batch,history,browser-extra,profiles,criteria,workers,jobs,tickets,journeys,interfaces,discovery
node src/cli.ts verify --result ID --wait --brief
```

The longer groups include tests used by `intake`, `verify`, `planning`, `selection` and `decisions`. Include those five shorter groups as well to measure every default by ID or challenge every installed control. Counts then include repeated executions. To cover the Pi integration and the optional external Factory contract, run the [host suite](../../../docs/field-study.md#check-the-workbench) separately.

## Check that failures are caught

```sh
node src/cli.ts work calibrate qa-self
```

The eight controls accept a failed command, pass interrupted work, sign off an empty saved collection, accept an interrupted fix, compare different test suites, pass an unsupported request, miss a review for partial coverage or leave out a Python test directory. Each must fail only its expected test on two modified copies and pass on the unchanged revision. Use `--again` to repeat previously caught controls.

For a fresh measurement of every fault and its clean reference, run `node src/cli.ts verify qa-self --checks proof,intake,saved,decisions,criteria,profiles,discovery --challenge`.

## Limits

`intake`, `verify`, `planning`, `selection` and `decisions` select specific tests from files that also launch isolated project workers. Each selected test must report its exact name once. A missing case or skipped test prevents a pass even if the minimum count is met. Review both the name filter and case list when adding or renaming a test in these files.

The profile uses synthetic examples without real accounts, external models or physical devices. `interfaces` selects nine exact journeys from two files. Change-aware verification flags edits to either of those files as partial and flags new unassigned tests for review.
