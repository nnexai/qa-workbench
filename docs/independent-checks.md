# Independent checks

A test can use a browser, read independent evidence or do both. A requirement like “the choice is still selected after reload and was stored on the server” needs two kinds of evidence. A success message alone cannot prove storage.

**Environment data** provides optional inputs for the test. **Evidence sources** supply observations about the system under test. Neither requires an app-specific template.

## Try a file without a browser

This example uses a temporary workspace. Run the commands in the same shell from the checkout after installing dependencies.

```sh
export QA_WORKBENCH_HOME="$(mktemp -d)"
printf '%s\n' 'label,state' 'First,ready' 'Second,ready' > "$QA_WORKBENCH_HOME/export.csv"
node src/cli.ts source add reports output \
  --file "$QA_WORKBENCH_HOME/export.csv" --format csv \
  --label "Latest export" --note "CSV with label and state columns"
node src/cli.ts source list reports
cat > "$QA_WORKBENCH_HOME/check.json" <<'JSON'
{
  "target": "reports",
  "goal": "The export must contain two records. The second should be ready.",
  "probes": [
    {"id":"rows","title":"Two records","read":{"source":"output","op":"count","value":2}},
    {"id":"ready","title":"Second record ready","read":{"source":"output","path":"/1/state","op":"equals","value":"ready"}}
  ]
}
JSON
node src/cli.ts run --file "$QA_WORKBENCH_HOME/check.json" --save export-check
node src/cli.ts run --case export-check --json
node src/cli.ts export latest --json
```

Change the second state to `pending` and run `node src/cli.ts replay latest` in the same shell. The new comparison should fail with exit code 1. The source is read again on every run. When done, `unset QA_WORKBENCH_HOME` to return to the original workspace.

For free-form tests, configure Pi in **Models**, open **Environments → Permissions** and enable agent tests for that environment. In **New test**, choose the environment and paste the requirement. Describe field names and units in the source note so the planner can choose meaningful checks. It can select an existing source and a comparison. It cannot provide a new file location, command or URL. Previewing a local-only plan does not open the data file or execute an adapter.

## Choose a source

| Kind | Registration | Access |
| --- | --- | --- |
| Exact target | Automatic `entry` on a URL or saved website | A separate guest GET of the exact starting URL. |
| HTTP | **Test setup → Evidence sources**, or `node src/cli.ts source add staging stored --path /api/state --format json` | One exact same-origin path. No query string, redirect following, form body, saved account or browser cookies. Use endpoints safe to read. |
| File | `node src/cli.ts source add reports output --file "$FILE" --format json` | Operator-specified regular UTF-8 file. JSON, CSV with unique headers, or text. The final path component cannot be a symlink. |
| Adapter | `node src/cli.ts source add reports counter --adapter counter.mjs` | A trusted, locally installed module in the workspace configuration directory under `adapters/`. Emits one JSON value on stdout. |

The file and adapter commands can also create a local-only environment. Use `--enable-models` when creating one if agent tests should be available. Existing environments keep their permissions. `--label` and `--note` describe a source. The planner can see those descriptions. Keep secrets out of them.

A trusted adapter is operator code with the host user's privileges. Review and install it yourself. Keep it read-only, self-contained and deterministic. The runner starts Node in the adapters directory with a small environment, the reviewed bytes on stdin and no test arguments. It checks the module's content hash when starting a run. This does not sandbox the module, constrain its network or filesystem access or pin external dependencies. Never put unreviewed output from a model in this directory.

Use `source list ENV` to see available names. Use `source remove ENV NAME` to preview affected tests, then repeat with `--confirm REVISION` to unregister the binding. Files and modules stay on disk. `--replace` explicitly updates an existing binding. A changed binding or adapter requires a new plan before replay.

## Compare a reading

Each independent check has an ID, a human-readable title and one `read` object. Planned checkpoints can carry the same `read` object. An explicit request can combine `probes` with browser `checks`, assertions or a recording. A free-form agent request should omit `probes` and let the planner assign the measurements.

| Field | Meaning |
| --- | --- |
| `source` | Registered name, e.g. `stored`. |
| `path` | Optional JSON Pointer. `/items/0/name` picks a JSON field. `/0/Heading` picks the first CSV data row and the named column. Escape a literal slash with `~1` and a tilde with `~0`. Omit for the whole document. |
| `op` | `equals` compares typed scalars. `contains` looks for a nonempty string. `exists` and `missing` check field presence. `count` counts array elements. `at-least` and `at-most` require numbers. `status` compares an HTTP status. |
| `items` | Optional whole-list comparison. Choose `mode` of `all`, `any` or `none` and optionally a `path` within each item. |
| `value` | Public comparison operand. CSV cells are strings. Presence checks take no value. |
| `from` | Saved or one-run data field in place of `value` for text equality or containment. The measured value stays hidden. |
| `after` | Optional browser checkpoint ID. Only read this source for this comparison if the named checkpoint passed at every selected width. |

Browser work finishes first. Each selected source is sampled once per run. Several checks against the same source share a snapshot ID. A blocked prerequisite leaves its comparison unverified, while unrelated evidence can still be collected. To verify server state separately for every viewport, run each width in its own test. Submission runs must stand alone.

The runner limits a test to 12 sources, a document to 1 MiB and a network or adapter read to eight seconds. An unavailable source, invalid document or failed prerequisite is inconclusive. A valid document with a measured contradiction fails. A non-success HTTP response can be checked explicitly with `status`. It cannot stand in for the expected document.

Raw documents and local paths stay out of run evidence. Counts, field presence, HTTP statuses and comparison outcomes are visible. Use `--show-values` only for public fields. It allows short measured values into results and model prompts. Never put private expected values in the request or in a JSON literal. With a saved or temporary comparison field use `from`.

A source observation has a `proof` object and a reference ending in `@run`. Browser observations have a viewport and end in e.g. `@390`. See [agent exports](agent-exports.md) and [evaluating tests](evaluating-tests.md).

## Check the whole list

“Every record in the export must be ready” can be one check regardless of the row count. The planner can create this measurement from the request. In a formal test use the outer `path` for the array, then `items.path` for a field in each row. Omit the outer path for a CSV or root array. Omit the inner path for a list of scalar values.

```json
{
  "id": "ready",
  "title": "All records ready",
  "read": {
    "source": "output",
    "items": { "mode": "all", "path": "/state" },
    "op": "equals",
    "value": "ready"
  }
}
```

Every item is checked. `all` requires a match on each item, `any` requires at least one match, and `none` excludes matches. An empty list fails `any` and leaves `all` and `none` unverified. Use `count` to explicitly check that a list is empty.

Missing fields or incompatible types can leave a result inconclusive. A counterexample still disproves an `all` check, and a match still settles `any` or `none`. Use `exists` or `missing` to test presence itself. `proof.items` includes totals and one-based positions for the first decisive item and the first unusable one. Positions exclude the CSV header. Actual field values follow the same privacy setting as a single reading.
