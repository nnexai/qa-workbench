# A local Factory agreement and reviewer note

This example translates a **saved agreement** into an ordinary QA Workbench order. It reads only the selected files. The helper has no Factory connection and sends nothing. A separate Workbench run checks the pinned commit. The resulting note is supporting material for an independent reviewer.

## Try the synthetic item

Run from the Workbench root with dependencies installed, Node 22.18+, Python 3, Git and working Linux bubblewrap isolation. The sibling Factory checkout must already contain commit 822b473440e924a55be3ab91f7861a2e956afa2e. The item and message numbers are fictional.

```sh
(
  set -eu
  umask 077
  out=$(mktemp -d)
  echo "Local files in $out"
  export QA_WORKBENCH_HOME="$out/home"
  example=examples/projects/factory/interop
  node src/cli.ts project add ../factory --id factory > "$out/project.json"
  node "$example/bridge.ts" order "$example/item.json" "$example/mapping.json" > "$out/order.json"
  node src/cli.ts work plan --file "$out/order.json"

  # This example intentionally leaves two criteria for separate review.
  status=0
  node src/cli.ts work run --file "$out/order.json" --summary > "$out/result.json" || status=$?
  test "$status" -eq 2
  id=$(node -p 'require(process.argv[1]).id' "$out/result.json")
  node src/cli.ts work export "$id" --out "$out/summary.zip"
  node "$example/bridge.ts" note "$example/item.json" "$example/mapping.json" "$out/summary.zip" > "$out/qa-workbench.txt"
  cat "$out/qa-workbench.txt"
)
```

The sample links the first criterion to `acceptance/reply`, the test that fences a review to a reply. All eight Python acceptance tests run. The overall result remains **inconclusive** (exit 2) because the phone screenshot and reader observation have no assigned checks. Check the note for actual counts and any setup errors. The test suite creates disposable fixtures. It uses no live ledger, agents or deployments.

## Adapt it

Use the exact field selection in [item.json](item.json) from a saved item. Keep the **entire** `specification.current` object, including its `message` and `followups`. Never strip qualifiers to make an item fit. The project ID must match a locally registered, trusted profile. A Test uses its base, and a Change requires a distinct candidate. This small example refuses named targets, cross-project references, direction constraints, follow-ups and other unsupported fields.

```sh
node examples/projects/factory/interop/bridge.ts map item.json > mapping.json
```

Review the objective and decisions, then fill in the `checks` arrays with installed IDs for the numbered **Test** criteria they actually cover. Mapping is explicit. No commands come from the agreement. Leave uncovered tests empty. Screenshot, Observation, Source and Diagram always stay visible as gaps. At least one Test needs a mapping. Regenerate the map after any agreement or revision change. Preview the resulting order and check selection with the plan command above. Submitting the same order in the same Workbench home returns the existing result.

The note requires an intact **summary** ZIP and checks the order digest, mapped tests, complete check selection, project and unpatched commit. A digest detects mismatches without authenticating a source. The note can contain private criterion text and failure names. Review it locally.

## Factory boundary

The contracts at the pinned revision are in Factory’s `factory/specifications.py` (`current`, `validate` and `evaluate`), `factory/test_specifications.py`, `factory/submit.py` (`_evidence`) and `factory/artifacts.py`. Only Factory can bind a review to an attempt, attest its own screenshots or establish a target connection. The note provides no assessment or approval. Keep the ZIP with Workbench.

The single UTF-8 note fits Factory's 4 MiB per-file limit. Its local checkout importer also limits a selection to eight distinct regular PNG or text files and 16 MiB total, with simple basenames, descriptive one-line captions and no symlinks or paths outside the checkout. This helper neither places files in a checkout nor initiates an import.
