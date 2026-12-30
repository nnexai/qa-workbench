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

## Check that failures are caught

```sh
node src/cli.ts work calibrate qa-self
```

The three controls accept a failed command, pass interrupted work, or sign off an empty saved collection. Each must fail only its expected test on two modified copies and pass on the unchanged revision. Use `--again` to repeat previously caught controls.

## Limits

`intake` and `verify` select specific tests from files that also launch isolated project workers. Each selected test must report its exact name once. A missing case or skipped test prevents a pass even if the minimum count is met. Review both the name filter and case list when adding or renaming a test in these files.

This profile does not exercise nested worker execution, real accounts, external models or physical devices. Use the host test suite separately for end-to-end worker and isolation coverage, and review its skip count.
