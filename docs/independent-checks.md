# Independent checks

A test can use a browser, read independent evidence or do both. A requirement like “the choice is still selected after reload and was stored on the server” needs two kinds of evidence. A success message alone cannot prove storage.

**Environment data** provides optional inputs for the test. **Evidence sources** supply observations about the system under test. Neither requires an app-specific template.

## Build an API test without a model

1. In **Apps**, choose a website and select **Add test → New API test**.
2. Choose **Entry URL** for the site's configured starting address. To check a different path, choose **Add endpoint**, enter a name and a safe path such as `/api/catalog`, then select **Add source**. This registers the endpoint on that site. It makes no request.
3. Set the expected HTTP status. Use **Add check** for a response budget, a media type or a field comparison. To check every product ID, choose **JSON type** and **Every item**, enter `/items` for the list and `/id` for the item, then select `integer`. Use public expected values because reports include them.
4. Choose **Preview test** and review the endpoint and conditions. **Save test** adds the definition to the deployment and returns to its list. **Run once** makes a single guest GET without saving the definition.

For a JSON endpoint, [Suggest checks](suggested-checks.md) can propose field types and list structure from one response. You choose which rules to add. To create several tests at once, [import an OpenAPI document](openapi.md). After saving, [check whether the test would notice a changed response](api-strength.md).

Previewing and saving do not contact the site. At execution, all checks use the same response, without sign-in, redirect following, a browser or model calls. Only the status comparison can verify a response outside the 200–299 range.

## Compare a page with its API

A page can load without errors and still show the wrong entry. This test opens the page and compares every visible label with a registered JSON endpoint on the same site. It finds an entry that is wrong, missing, repeated, out of order or out of date. No model is involved.

1. In **Apps**, choose a website and select **Add test → Compare page with API**.
2. Choose the JSON endpoint or register one with **Add endpoint**.
3. Select **Find matching lists**. Workbench opens the page as a guest, reads the endpoint once and suggests lists that share their labels. A list with a defect can still be suggested if at least half its labels match. Pick a suggestion or open **Selector and pointers** to enter your own.
4. Choose whether order matters. For a paginated page, set **Page size** to the number of entries it should show.
5. **Preview test**, then **Save test** or **Run once**.

If the list appears only after a click, choose **The list is behind a link, button or tab** and give the visible name of up to three controls. Previewing and saving do not contact the site.

At each width the runner reads the API, opens the page, waits up to five seconds for the lists to agree, then reads the API again.

| Result | Meaning |
| --- | --- |
| Pass | Every label and its number of occurrences match the latest API read, in the requested order. |
| Fail | The page list was steady, both API reads agreed and the lists differ. |
| Inconclusive | The API was unavailable, returned a status other than 200 or changed during the test. The same applies to a page list that is empty, masked, ambiguous or still changing. |

The result quotes a short label that the page displayed. A value found only in the API is reported by its position and stays hidden, even if the endpoint allows measured values in results. The screenshot marks the first entry on the page that differs. For a missing entry it outlines the list. Evidence keeps the status, time and size of both reads, never the response.

The test allows no sign-in, setup skills, form input or writes, including on paths approved for other journeys. A click that triggers a write is blocked and leaves the run inconclusive. Changing the endpoint registration requires a new review.

Labels are compared as text after normalizing whitespace and Unicode composition. **Ignore letter case** helps when the page style capitalizes labels. A number, date or price that the page formats differently cannot match. Lists are bounded to 500 labels, 500 characters per label and 64,000 characters in total. A longer or virtualized list needs a page size.

In a request file, use a `match_api` action with a selector for one label per entry and an `api` checkpoint with the same ID. A test can compare up to five lists.

```json
{
  "target": "staging",
  "goal": "The catalog shows every item from the API in order.",
  "recording": {
    "actions": [{ "op": "match_api", "id": "catalog", "selector": "ul.catalog > li > strong" }],
    "checkpoints": [
      {
        "id": "catalog",
        "title": "Catalog names",
        "expected": "The page and the API list the same items.",
        "api": { "source": "items", "path": "/items", "itemPath": "/name", "order": "same" }
      }
    ]
  }
}
```

Add `first` for a page size and `ignoreCase: true` to ignore letter case. The runner states the measured expectation in the result, regardless of the wording in `expected`.

## Start with a URL

In **Tests → Test a requirement**, choose **Check the URL response only**. With no description, the check expects HTTP 200. With a description, the planner works from your requirement. It never needs a browser preview of the response. State the expected field names and values. The test fetches the exact address once at execution time. For a terminal, use `--response`. Add `--agent` to plan a free-form requirement.

For explicit comparisons, save this request as a JSON file and run `node src/cli.ts run --file request.json --json` after substituting the target. No model or saved environment is necessary.

```json
{
  "target": "https://example.invalid/feed.json",
  "responseOnly": true,
  "goal": "The JSON feed must load within 1500 ms and 128 KiB. Each item must have a text title.",
  "probes": [
    { "id": "status", "title": "HTTP status", "read": { "source": "entry", "op": "status", "value": 200 } },
    { "id": "media", "title": "JSON response", "read": { "source": "entry", "op": "content-type", "value": "application/json" } },
    { "id": "time", "title": "Time budget", "read": { "source": "entry", "op": "max-ms", "value": 1500 } },
    { "id": "size", "title": "Payload budget", "read": { "source": "entry", "op": "max-bytes", "value": 131072 } },
    { "id": "titles", "title": "Text titles", "read": { "source": "entry", "path": "/items", "items": { "mode": "all", "path": "/title" }, "op": "type", "value": "string" } }
  ]
}
```

`responseOnly` restricts the plan to `entry`, the exact starting URL. Browser settings, other evidence sources, sign-ins, scripts and submissions are unavailable in this mode. This is a guest read with no redirect following. Workbench interprets JSON and CSV by content type and treats other responses as text. It retains measurements and masks observed field values by default. Keep private details out of URLs and requests.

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

For free-form tests, configure Pi in **Model settings**, open **Environment setup → Permissions** and enable agent tests for that environment. In **Tests → Test a requirement**, choose the environment and paste the requirement. Describe field names and units in the source note so the planner can choose meaningful checks. It can select an existing source and a comparison. It cannot provide a new file location, command or URL. Previewing a local-only plan does not open the data file or execute an adapter.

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
| `op` | `equals` compares typed scalars. `type` checks the value's type. `contains` looks for a nonempty string. `exists` and `missing` check field presence. `count` counts array elements. `at-least` and `at-most` require numbers. The table below lists HTTP comparisons. |
| `items` | Optional whole-list comparison. Choose `mode` of `all`, `any` or `none` and optionally a `path` within each item. |
| `value` | Public comparison operand. CSV cells are strings. Presence checks take no value. |
| `from` | Saved or one-run data field in place of `value` for text equality or containment. The measured value stays hidden. |
| `after` | Optional browser checkpoint ID. Only read this source for this comparison if the named checkpoint passed at every selected width. |

Browser work finishes first. Each selected source is sampled once per run. Several checks against the same source share a snapshot ID. A blocked prerequisite leaves its comparison unverified, while unrelated evidence can still be collected. To verify server state separately for every viewport, run each width in its own test. Submission runs must stand alone.

For a single JSON field, `exists` fails if a key or list item along its path is absent. A null value at the final field counts as present. To pass `missing`, the parent must be available and the field itself must be absent. A path through a scalar or an invalid list index stays inconclusive.

For `type`, supply one of the strings `"string"`, `"number"`, `"integer"`, `"boolean"`, `"object"`, `"array"` or `"null"`. Integers also satisfy `"number"`. A quoted number is a string. Arrays and null have distinct types from objects. You can check the whole document, one field, or every value in a list. A type mismatch identifies the observed type without printing the value.

HTTP comparisons apply to the entire response. Omit `path`, `items` and `from`.

| `op` | What it checks |
| --- | --- |
| `status` | Exact numeric HTTP status, including a redirect or error if requested. |
| `content-type` | Exact media type, ignoring case and parameters such as the charset. `application/problem+json` differs from `application/json`. Omit parameters from the expected value. |
| `max-ms` | Elapsed time from starting the GET through the last body byte, rounded up to whole milliseconds. This is one measurement from the runner. |
| `max-bytes` | Body bytes after HTTP decompression, before UTF-8 conversion. This can exceed the compressed transfer size. |

Both limits are inclusive non-negative integers. Each completed HTTP read records `proof.status`, `proof.ms` and `proof.bytes` on its observations. An interrupted or oversized transfer cannot prove a budget. A malformed JSON response or repeated field name leaves document comparisons inconclusive even when the status and transfer size were measured.

The runner limits a test to 12 sources, a document to 1 MiB and a network or adapter read to eight seconds. An unavailable source, invalid document or failed prerequisite is inconclusive. A valid document with a measured contradiction fails. A non-success HTTP response can be checked explicitly with `status`. It cannot stand in for the expected document.

Raw documents and local paths stay out of run evidence. Counts, field presence, HTTP statuses and comparison outcomes are visible. Use `--show-values` only for public fields. It allows short measured values into results and model prompts. Never put private expected values in the request or in a JSON literal. With a saved or temporary comparison field use `from`.

A source observation has a `proof` object and a reference ending in `@run`. Browser observations have a viewport and end in e.g. `@390`. See [agent exports](agent-exports.md) and [evaluating tests](evaluating-tests.md).

## Download a file from the page

On a guest website, describe the control, the format and what should be true of the downloaded content. For example, “Download the CSV using Export. The file should have three data rows, each with a Status of Ready.” Planning maps the request to comparisons at each width. One click runs all the checks for that file. A success message alone cannot fulfill them.

The same comparisons work in a formal browser recording. Here is the `recording` portion of a request.

```json
{
  "actions": [
    { "op": "download", "id": "rows", "role": "button", "name": "Export" }
  ],
  "checkpoints": [
    {
      "id": "rows", "title": "Row count", "expected": "Three data rows.",
      "download": { "format": "csv", "op": "count", "value": 3 }
    },
    {
      "id": "status", "title": "Ready rows", "expected": "Every row is ready.",
      "download": { "format": "csv", "items": { "mode": "all", "path": "/Status" }, "op": "equals", "value": "Ready" }
    }
  ]
}
```

Give `qa_download` one checkpoint ID and the trigger. Workbench measures the whole group. For several files, assign a different `download.group` name to each file and use one action per group. Choose `csv`, `json` or `text`. A root `exists` check asks for a nonempty file readable in that format. Add field checks to verify structure. The comparison uses parsed content and does not check the file extension.

This works with one same-origin HTTP download or browser-generated blob from the main frame. Use a single click on a guest page without a submitting flow. Writes are blocked during capture. An unreadable, missing, ambiguous or blocked file leaves the comparison unverified. Checks are limited to 1 MiB of UTF-8 data. CSV parsing accepts up to 10,000 rows, 256 unique columns and 64 KiB per record.

The runner enables [Chrome downloads](https://raw.githubusercontent.com/ChromeDevTools/devtools-protocol/master/pdl/domains/Browser.pdl) only for the capture. Chrome writes to a private temporary directory with generated names. Chrome may buffer more data before the size check cancels an oversized transfer. The runner restores the download block and removes the temporary directory on completion or cancellation. It never opens the file in another app. Results include comparison outcomes, counts, file size and a shared snapshot ID where available. Filenames, file contents and actual field values stay out of the evidence. The annotated screenshot shows the control that triggered the download.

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

## Compare a file with the current page

A row count misses a substitution. Ask for the column and the required relationship, for example “Download the CSV. The Label column must contain all the names in the visible list, with exactly as many occurrences of each name. Order can differ.”

The planner can produce these checkpoints. In a saved recording the corresponding actions are a `live` measurement of one text label per entry and a `download` on the export control.

```json
[
  {
    "id": "names",
    "title": "Displayed names",
    "expected": "Read every displayed name.",
    "live": { "op": "read-list" }
  },
  {
    "id": "file",
    "title": "Names in the CSV",
    "expected": "Every name occurs as often as it does on the page.",
    "download": {
      "format": "csv",
      "op": "same-list",
      "against": "names",
      "itemPath": "/Label",
      "order": "any"
    }
  }
]
```

For JSON, set `path` to the array and `itemPath` to the text field within each entry. Omit `itemPath` for an array of strings. Use `order: "same"` when positions also matter. Comparison is case sensitive and normalizes whitespace and Unicode composition.

Only the selected, rendered labels are measured. A virtualized or paginated view can show a subset of a larger dataset. Empty, masked or ambiguous page selections cannot establish a match. Both lists are bounded to 500 labels, 500 characters per label and 64,000 characters in total. Over-limit or unreadable lists remain unverified.

When a label is missing, the result can quote a short public label from the page. A value seen only in the file stays hidden. If the original list is still in view, a screenshot can highlight the affected label alongside the export control. The original list and the export receipt link to the same width.
