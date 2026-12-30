# A local reply for a Factory agreement

Give Workbench a saved Factory Test or Change item and an explicit map of its Test criteria. It can run the selected checks at the exact commit and produce two private files. `qa-workbench.txt` is a UTF-8 note for an independent reviewer. `summary.zip` is the Workbench receipt and report. Nothing connects to Factory, submits an attachment, records an assessment or accepts work.

## Try the synthetic item

Run from the Workbench root with dependencies installed, Node 22.18+, Python 3, Git and working Linux bubblewrap isolation. The sibling Factory repository must contain `822b473440e924a55be3ab91f7861a2e956afa2e`. The item and message numbers are fictional.

```sh
(
  set -eu
  umask 077
  out=$(mktemp -d)
  echo "Local files in $out"
  export QA_WORKBENCH_HOME="$out/home"
  example=examples/projects/factory/interop
  node src/cli.ts project add ../factory --id factory > "$out/project.json"
  set -- "$example/item.json" "$example/mapping.json"
  node "$example/reply.ts" plan "$@" > "$out/plan.json"
  stamp=$(node -p 'require(process.argv[1]).stamp' "$out/plan.json")

  # The sample deliberately leaves two requirements open.
  status=0
  node "$example/reply.ts" run "$@" "$out/reply" --expect "$stamp" > "$out/result.json" || status=$?
  test "$status" -eq 2
  digest=$(node -p 'require(process.argv[1]).summary.sha256' "$out/result.json")
  status=0
  node "$example/reply.ts" audit "$@" "$out/reply" --expect "$digest" || status=$?
  test "$status" -eq 2
  cat "$out/reply/qa-workbench.txt"
)
```

All eight Python acceptance tests run. The first criterion uses `acceptance/reply`, which verifies that a later reply invalidates prior proof. The phone screenshot and reader observation remain open. Expect `intact: true`, `verdict: "inconclusive"`, eight passing tests and two unassigned criteria.

## Use a saved item

Use a locally saved `Store.item()` detail from a trusted source, or the reduced shape in [item.json](item.json). Keep the entire `specification.current`. The project ID must match a locally registered, trusted profile. A Test uses its base. A Change needs a distinct candidate. The bridge refuses replays, trials, named targets, cross-project references, direction constraints, follow-ups and unsupported agreement fields.

```sh
example=examples/projects/factory/interop
node "$example/bridge.ts" prepare saved-item.json mapping.json
# Read the objective and decisions. Fill in the applicable checks arrays.
node "$example/reply.ts" run saved-item.json mapping.json reply > result.json
```

`prepare` needs no workspace. It writes a new private mapping file and prints a summary. Read `open` by criterion number. An `assign` row needs a check or case ID. An `independent` row needs separate proof, including the requested observer for a screenshot. If all rows need independent proof, leave the item with the reviewer. The `map ITEM` command still prints just the blank mapping.

Assign only installed IDs that cover the numbered Test, as in [mapping.json](mapping.json). At least one Test needs a mapping to run. The agreement supplies no executable commands. Save the agreement and mapping beside the reply directory. The directory itself must contain only the two generated files.

Only `run` starts Workbench work. Use `plan` and `run --expect` as above to pin a reviewed selection. Choose a new output directory each time. Repeating an identical order in the same workspace reuses its recorded work and checks the original evidence again. A changed installation cannot satisfy an earlier plan.

## Revisit a queued item

When a human updates the agreement or the Git revision moves, compare both snapshots before running again.

```sh
node "$example/bridge.ts" prepare updated.json next-map.json --from saved-item.json mapping.json
# Inspect changed, carried, dropped and open. Review or edit next-map.json.
node "$example/reply.ts" plan updated.json next-map.json > next-plan.json
```

Use snapshots from the same trusted Factory history. `--from` requires the same item, project and kind. It carries an explicit assignment only when the objective and decisions stayed identical and the Test text occurs exactly once in each agreement. A moved Test keeps its links. Reworded, duplicate or changed proof requirements need a new decision. `dropped` lists old criterion numbers. `open` lists current ones. No outcome carries over, even on the same commit.

For a fresh measurement of the **same snapshot**, including after an installed profile changes, start from the latest mapping.

```sh
node "$example/bridge.ts" prepare saved-item.json fresh-map.json --again mapping.json
node "$example/reply.ts" plan saved-item.json fresh-map.json > fresh-plan.json
```

`--again` keeps the exact links and advances the local request number. Repeating it with the same input produces the same delivery key. Review the installed assertions, then use `run --expect` with that new map and plan. The earlier reply still audits against its original map.

Both `run` and `audit` return an `attention` index. Route `assign` and `independent` as above. Inspect the numbered `failed`, `review` and `incomplete` results. Check `attention.checks` too. A suite can fail outside its linked cases. Always read `intact` and the overall `verdict` before using the index.

## Check the reply offline

Keep message history and attempt details private. To verify the reply elsewhere, use just the reduced agreement, mapping and reply directory with an installed Workbench checkout. Save the original ZIP digest separately.

```sh
node "$example/bridge.ts" extract saved-item.json > agreement.json
digest=$(node -p 'require("./result.json").summary.sha256')
node "$example/reply.ts" audit agreement.json mapping.json reply --expect "$digest"
```

The audit needs no workspace, project checkout or ledger. It verifies the summary ZIP, exact order, numbered mappings, selected checks and unpatched commit, then regenerates the note and compares every byte. File digests detect changes without identifying the author. Both `run` and `audit` return the measured status. Exit 0 means pass, 1 failure, 2 incomplete, 3 review and 130 cancelled. A command or integrity error also exits 2 and returns `error` instead of `intact: true`. Check both fields before relying on a result.

For an existing queue workflow, `bridge.ts order ITEM MAP` emits an ordinary order for `qa work run --file`. Use `qa work export ID --out summary.zip` and `bridge.ts note ITEM MAP summary.zip` to prepare just the text.

## Factory boundary and contract test

Review private criterion text and failure names locally. The result includes a suggested filename, caption, size and digest for the note. Factory's checkout importer allows up to eight regular PNG or UTF-8 text files, each up to 4 MiB and together up to 16 MiB, inside the checkout with distinct simple names and descriptive single-line captions. Keep the ZIP with Workbench. A text attachment cannot attest a Factory capture, target connection or independent assessment.

```sh
QA_FACTORY_CONTRACT=../factory node --test test/work-interop*.test.ts
```

This optional test archives only the pinned Factory code into a private sandbox. It runs Factory's disposable `LedgerCase`, reads a synthetic item, measures its actual Git revision, passes the note through `submit._evidence` and reads it back through the Decision Desk and artifact store. A separate fixture reviewer inspects Git. One result passes, one fails and one screenshot stays missing. The human gate stays open. A new agreement at the same commit invalidates the old map and reply. No live state or agents participate.
