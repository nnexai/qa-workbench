# Test a requirement with agents

## First run

1. Install the Pi CLI, sign in with a provider and verify that `pi --version` works from the shell that starts QA Workbench. The tool integration has been exercised with `@earendil-works/pi-coding-agent` 1.10.0.
2. Run `node src/cli.ts doctor`. Look for a browser and an available runner. Python and JavaScript are optional. Browser tools and batches work without either script runtime.
3. In **Model settings**, choose **Use for all roles** and **Save models**, or fill in individual `provider/model` identifiers. A faster model often works well for execution and reporting. Use a stronger model for planning and review when the requirements are ambiguous.
4. Choose **Tests → Test a requirement → Try a requirement** to test the bundled workshop. It has a deliberate pricing defect. For two people the summary shows €12 at 390 px and €24 at 1024 px. **Plan and run** inspects the initial page and starts the test. **Preview plan** lets you review the strategy and planned checkpoints first. A model preview can cost tokens even when discarded.

For a new requirement, **Plan and run** opens a live progress page. The local server owns the initial inspection and planning call. You can refresh or navigate away, then use the status link in the header to return. **Stop planning** cancels the outstanding work. When coverage needs review or a different test started in the meantime, the plan waits for you to start, edit or discard it. Review links expire after 15 minutes. Keep the local server running. A restart loses unfinished plans. Explicit submission and preview flows still require a human decision before execution.

The planner and executor can share one configured model. If you set only one of them, it also handles the other role. Leave review or reporting blank to skip it. With all roles blank, explicitly requesting `--agent` uses the local runner default, when available, at medium thinking for all four roles. Set **Model settings → Runner default** to choose a default for this workspace. Clear it to inherit the Pi model. Saving the default preserves individual role choices and leaves Pi settings for other tools alone.

A model-enabled named environment with configured roles uses agent planning by default for a free-form goal. Use `--no-agent` for local matching. Explicit check IDs and structured assertions keep their own scope. The built-in `sample` and `control` editors default to deterministic checks.

## Input options

The UI can load plain text or Markdown after you select an environment or paste a URL. Enter one requirement of up to 12,000 characters, including line breaks. These examples assume a configured test environment called `staging`.

```sh
node src/cli.ts test staging for keyboard navigation in the date picker
node src/cli.ts run staging --agent --requirement "$HOME/requirement.md" --widths 390,1280
node src/cli.ts run staging --agent --requirement - < "$HOME/requirement.md"
node src/cli.ts run staging --agent --requirement "$HOME/requirement.md" --fixture pair --account reader
node src/cli.ts run "$TARGET_URL" --agent --requirement "$HOME/requirement.md" --data "$HOME/inputs.json"
```

For the last command, set `TARGET_URL` to an authorized HTTP(S) URL. It needs no saved environment. The CLI uses a guest browser for a new URL. Add `--screenshots` to `run` for local images. In the web app, use the screenshot checkbox. Use `--read-paths /bootstrap,/search` only if those specific same-origin POSTs are known to be read-only. Configure other network permissions on a named environment.

On a named environment, planner and executor can see `optionalData` with labels, notes and field keys. The browser resolves `from` references locally. Use only what helps test the requirement. Optional data supplies context and grants no permissions. The result's `dataUsed` lists saved entries referenced by the browser. Pass `--no-environment-data` to omit optional entries, and `--fixture NAME` to select restricted data. See [data setup](configuration.md#give-tests-useful-context).

Use **Enter values** in the web app to add temporary fields. An optional one-run input file can supply the same data as a flat JSON object, for example `{"first":"Test A","second":"Test B"}`. Agents receive the field names. The browser resolves the values locally when an action asks for a field. Screenshots, automatic replay and saving are disabled for this input mode. Keep credentials out of descriptions and data files. See [configuration](configuration.md) for aliases and signed-in testing.

Here is a complete JSON request for `run --file FILE` or `run --file -`. The historical field name `usePi` corresponds to `--agent` and its alias `--pi`.

```json
{
  "target": "workshop",
  "goal": "Check the total for two participants at €12 each. Review must be disabled until both names are present. Stop at the summary.",
  "widths": [390, 1024],
  "usePi": true,
  "scripts": true,
  "maxSteps": 100
}
```

## User stories and acceptance criteria

A sentence is enough. For a longer requirement, describe the starting state, the action and what should change or stay the same. Include boundaries such as “stop before publishing”. Click instructions and selectors are optional.

The planner reads the entire story, including Given, When and Then. The runner also recognizes numbered lists, bullets and Markdown task lists under an **Acceptance criteria** heading, plus labelled lines such as `AC-1: Keep the title`. The planner must link each recognized outcome to a measurement with a distinct quotation or report a gap. Optional prompts and setup remain context for the model. The mapping checks which text was covered. The reviewer checks whether the measurements are meaningful. A long criterion can require several measurements.

For example, on a configured test site that has a draft editor you could ask for this check.

```text
test staging for
As an editor, I want my draft to survive a reload.

Acceptance criteria
- After saving a title, reopening the draft shows the saved title.
- Leaving the title blank shows an error.
- Cancelling an edit leaves the last saved title unchanged.

Use a sample draft. Stop before publishing.
```

**Preview plan** shows the proposed scope before anything visits the site. If the plan leaves part of the requirement open, **Review plan** lets you inspect the gap and edit or discard the request.

## Turn a discovery into a required check

An exploratory review can miss an issue on the next run. Open a quality finding or a failed smoke check and choose **Add to requirement**. Edit the highlighted expectation to name the control and the precise outcome. Workbench starts a new plan at that width when you run it. The original result and saved tests stay unchanged. Choose any account and test data again.

For automation, pick an observation `ref` from `export ID --json`. The draft command only writes a JSON request to standard output. It contains the earlier goal and the expected outcome, with no observation text, scripts, account or one-run permissions. Review it before planning.

```sh
node src/cli.ts draft RUN_ID --finding 'quality/overlap@390' > "$HOME/requirement.json"
node src/cli.ts plan --file "$HOME/requirement.json" --agent
```

## Use the same requirement elsewhere

Choose **Reuse requirement** from a run's options menu or open a saved test by name and choose it there. The editable description opens with a blank destination. Choose another environment or paste a URL. The new target supplies its own defaults. The old plan, actions, scripts, accounts, test data and submission permissions stay behind. Review the description itself for any site-specific instructions. To copy guest tests without a model, [reuse them on another site](reuse.md).

```sh
node src/cli.ts plan control --from-run latest --no-agent
node src/cli.ts run staging --from-test draft-validation --agent
```

Both paths retain the source collections. In the app, change the selection before starting. On the command line, use `--collection ID` to file it elsewhere. Use **Run again** to keep an existing plan on its original target.

## What the roles do

An environment can offer [skills](skills.md). The planner reads instructions with `qa_skill` and chooses the ones a request needs. The worker prepares their inputs before execution. The executor receives the selected guidance, summaries and field names, then measures the feature. Set `environmentData` to `false` to exclude both optional data and skills. Simulating a host also requires `allowSimulation`.

| Stage | What happens |
| --- | --- |
| Planning | For a direct run, inspect a read-only entry page. Derive a strategy, ordered steps, named expectations and gaps. Each generated check must quote the supporting words from the request. The runner verifies the quote occurs in the request. Human review still matters for interpretation. Prepare a test matrix in shared files when useful. |
| Execution | Start a new browser session per width. Inspect live controls, run actions and scripts, use built-in probes and measure each expectation. A complete recorded sequence can be tried at the next width. Changed controls can hand execution back to the model. |
| Review | Check expectations, measurements, scripts and steps for the current width. Request up to five specific follow-up checks while the page is still open. Each new follow-up needs a quote from the request. The executor can challenge a duplicate or an out-of-scope addition by citing a specific browser measurement. The reviewer must agree to withdraw it. The original checks and measured outcomes stay in the record. |
| Reporting | Answer the requirement in a short paragraph. Explain the observed difference or blocker and what remains unknown. The host computes the verdict independently. |

The **Checks** tab of a run and the downloadable HTML report show the summary first. Expand missing observations by width or open a finding to inspect its evidence. For an older run, `node src/cli.ts summarize RUN_ID --json` asks only the currently configured reporter to summarize the recorded checks. This sends the requirement, recorded results and review text to the provider and can incur a charge. It opens no browser, runs no scripts and reads no account sessions or scratch files. The usage ledger includes the call. A separate local `reporter.json` updates the displayed summary on refresh. The verdict, original run, stored report, evidence, trace and agent exports remain unchanged.

Pass `--no-survey` to skip the first page inspection. Previewing a plan always skips this visit. A transient failure or invalid reply normally gets one fresh attempt after a short delay. A submitting executor gets one attempt in total. Execution resumes from the live browser state and existing evidence. The runner retains earlier observations. A failed assertion is recorded as a finding and testing can continue.

Open **Agent work** on a run to inspect activity by role, open scripts and read the private scratch files. The timeline shows browser lifecycle, warnings and measured work. Use **Plan** to compare the original requirement with the intended checks.

Record each checkpoint while its state is visible, including inside a batch or script. Conditional instructions such as “if prompted” belong in the plan as steps. An optional prompt can be absent when the requested outcome is verified. For a required challenge test, explicitly request the challenge itself and specify its expected behavior.

When the expected control and a possible error are known, use `state: "visible"` with the success target and `failureText` containing the short public message. Workbench waits up to four seconds for either result. If it sees the exact error in place of the control, it quotes and highlights the error. A replay can pass only by finding the expected control. Both results together need review.

If only the error is known, use `qa_checkpoint` with the planned id, the specific target, `state: "blocking-message"` and the actual short public error text. Workbench records a failure only when the visible message matches. If it disappears, the test still needs positive evidence of the outcome. A qualitative observation cannot fill a planned checkpoint.

Additional comparisons are useful while exploring. An extra comparison that misses is flagged for review. These probes are left out of recordings and later widths, except for a price baseline needed by a required comparison.

### Quality checks during a journey

On agent runs and recorded replays the browser samples the entry page and intermediate screens at the starting origin. It checks document overflow, small scrollbars on compact controls, repeated interception of pointer targets by another control and accessible names on common interactive elements. The sampling budget is 30 attempts per check at each width. Consecutive observations can share a sample. The runner also counts HTTP error responses and uncaught exceptions throughout the session. A blocked permission is reported separately.

Sampling adds no model calls or navigation. The runner keeps the first signal per category and width with the relevant steps and a screenshot when available. It discards the accessibility tree. These signals need review. A deliberately rejected request or a temporarily unnamed control can be expected. Use an explicit accessibility audit for broader coverage.

A visibility check can include the field’s nearby caption. This helps the reviewer identify the control. Accessible names are measured separately.

Stable overlap findings mark both controls in the screenshot. For a single pair, the report gives up to two sample positions in CSS pixels from the top left of the viewport. It also says whether the center was reachable when the browser could test it. A small control covering just the center qualifies if it still covers that point on the second sample. A shortcut can intentionally occupy a corner of a larger control. Check which action belongs at those positions before treating the overlap as a defect. The browser samples without clicking. A nested link, button or menu item at the center of another action gets its own warning.

A `digits` checkpoint compares a text input with the supplied digits, including leading zeroes, while allowing spaces, dots, hyphens and slashes. Use `value` for exact formatting. For a public test entry of 4 to 12 digits, the runner also watches what happens when Tab moves focus away. If the same field changes the digits and shows no invalid state, Workbench flags this for review. The comparison stays in the browser. The finding omits the original and new values. Masked controls and fixture entries are excluded from this passive check.

After an actual Tab or Shift+Tab, the runner also looks for focus outside a declared modal dialog and for a fixed or sticky layer covering the entire focused control. It samples twice and marks both regions when possible. These observations are prompts to review [keyboard navigation in a dialog](https://www.w3.org/WAI/ARIA/apg/patterns/dialog-modal/) or [obscured focus](https://www.w3.org/WAI/WCAG22/Understanding/focus-not-obscured-minimum.html). They do not establish accessibility conformance. To require a particular result, check `focus-within` on the region after navigating or `focused` on one control.

For language or meaning, use a targeted `accessible-name` or `text` checkpoint without `text` or `from`. The browser reports the public wording for review. A missing name or empty text fails. A literal operand requests equality, with a safeguard for examples in the cited requirement. A recognized example can match, while alternate wording goes to review. Fixture comparisons and masked controls keep their values private. For a live agent test, the reviewer can explain the wording at each width. Workbench accepts an interpretation only when it cites the measured public quote exactly. The explanation appears beside the observation and travels in the export. It cannot change a browser result. A recording never calls a model to interpret a translation.

The executor can record a separate observation while a problem is visible. The reviewer can flag an unexpected issue, such as a language change, by citing a measured checkpoint. For a guest interaction with screenshots, the reviewer can identify another control at that checkpoint by its exact accessible role and name. The runner marks it only if a unique, unmasked control stayed in place across capture. It keeps a short-lived lookup of hashed names and positions in memory. It discards the lookup after the browser session. Signed-in tests and submissions skip this lookup. The runner checks for repeated reviewer observations on the same element. A quality finding raises an otherwise successful run to **Review**. It cannot satisfy a missing requirement or erase a failure. The **Checks** tab shows both results. A check counts as passed there only when it passes at every planned width.

Open **What was checked?** to see how the requested behavior was tested and the local browser timings. The runner loads the installed web-vitals library into an isolated browser context. It records only peak numeric readings across the top-level documents in each journey. Largest Contentful Paint is in milliseconds. Cumulative Layout Shift is a unitless score. Slowest response is the longest observed interaction from Event Timing in milliseconds. Short journeys can miss an event or end before a metric is final.

A layout shift score above 0.1, largest paint above four seconds or interaction above 500 ms prompts review. These are local investigation thresholds. Use repeated runs and field data before drawing conclusions about real users. The runner keeps a missing measurement blank.

### Tools and scripts

For a cross-tab check, ask the agent to open the current page in another tab, change something there, and inspect the original before reloading. For example, “Discard a draft in a second tab. The first tab should show an empty editor within five seconds. Verify it again after reload.”

The first `qa_guest_tab` with `tab: "second"` loads the current site address in one new tab. `tab: "original"` switches back without reloading. Further switches reuse the tabs. They share cookies and local storage. Each keeps its own document and session storage. Control references expire on every switch. Both tabs use the same permissions, action limits and evidence budget. This works in guest browser interactions and recordings without temporary inputs, a saved account, a form POST or a submission.

The executor receives numbered controls, headings, focus state and a bounded visible-text snapshot. It can act by reference, role and accessible name, label or CSS selector. It can click visible text, fill or type, fill several fields with Tab, press keys, use a select, hover, scroll, drag, wait, go back, reload or reset. Use `qa_reload` for a true refresh of the current route. It preserves the browser session and cannot run in submission mode or after a form POST. `qa_reset` returns to the entry address, which can retain the current document. Each viewport has up to 200 actions including browser calls from scripts and batches. Set `--steps N` to reduce this budget.

The host validates each command against [the action schema](../src/actions.ts). A checkpoint compares the live state with the expected value. An audit runs a browser probe such as layout, focus, hit testing, health or axe. The layout probe also flags small scroll ranges of one to three pixels in compact groups of controls. Check those locations with always-visible scrollbars. A qualitative observation always goes to review. Bombadil property exploration is available on the two bundled editors, via the `explore` probe. Its separate browser checks a known local invariant.

Each width opens in a separate browser context. A guest already has empty cookies and storage at entry. Start interacting on that page. Text clicks use the surrounding control when the caption sits inside a button or option. Clicking a control that contains a second action, such as a switch with a link, targets the outer control only where it can be reached directly. A blocked or ambiguous click stops without trying a different action.

If the task also requires first-visit evidence that is no longer available, `qa_fresh_guest` opens the same entry in a new guest context once per width. Use it after same-session checks. Earlier measurements and traffic counters stay in the report. Cookies, storage, price comparisons and element references start over. The new session permits the usual page reads and configured read-only POSTs. It cannot use the original agent write grants. The action is unavailable with a saved account, during a submission or after a form POST.

Test ordinary persistence after reload by checking the settled screen. For an explicit requirement about text flashing during loading, `qa_watch_reload` reloads once and measures the absence of a short public phrase. Give it a checkpoint `id` and `text`. The browser samples animation frames in an isolated world from document startup through 600 ms after settling by default. Change `ms` to a value from 100 to 3000. Verify the destination still works in another checkpoint.

Use distinctive wording from a single visible text node in the main document. The comparison ignores case and repeated whitespace. It skips masked fields, frames and shadow roots. This is bounded DOM sampling, so it cannot prove the absence of every visible pixel. The result gives frame counts and timing in place of a screenshot taken after a transient event. Submissions and form POSTs use the same reload restrictions.

To verify filters, tabs or current links, use `active` or `inactive`. The control must expose an unambiguous `aria-pressed`, `aria-selected` or `aria-current` state. A missing marker does not establish that the control is inactive. For a native select use `selected` with the expected option text or a fixture key. To pick an option by a saved label, use `qa.select(ref=4, from_="vehicle-id")`. Use `by="value"` and check `state="value"` when the saved field is the option value. For a visible item, `qa.click_text(from_="item-name")` chooses an exact text match. These calls use the same local field lookup as form filling.

For a dynamic list, target one visible row. Use `state="clock-time"` for a displayed H:MM or HH:MM and `state="has-text"` for nonblank text. Use an exact comparison when the requirement names a particular value. The `same-document` audit counts top-level document replacements since entry and ignores changes to the hash or in-page history. An ambiguous time target or truncated comparison can be retried on a narrower element before the runner records an outcome.

If a total must equal the sum of the visible line amounts, use `condition: "price-sum"` in the plan. Then measure the total and all extended line amounts on the same screen. A single observed price cannot satisfy this check.

```python
qa.checkpoint(id="total", state="price-sum", selector="#total", linePrices=".row .line-amount")
```

`linePrices` can also be a list of distinct current price references from `qa.look()`. Select each contributing amount exactly once, including separate fees if applicable. Skip duplicate summaries and unit prices when the line already includes quantity. The runner compares one currency with exact decimal arithmetic and marks the operands on the screenshot where visible. The exported `sumProof` includes the amounts, computed sum, currency and displayed total. Mixed currencies, protected fields, missing lines and unreadable values cannot establish a match. If totals include discounts or other adjustments that are unavailable as separate nonnegative lines, use a different check.

To check a sale price, record a baseline and compare it with a later observation at the same width. Target one amount with its visible currency. Use a price reference from the current snapshot or a selector that identifies the product independently of its price.

```python
qa.checkpoint(id="regular", selector="#item-price", state="price", currency="EUR")
qa.click(role="button", name="Apply discount")
qa.checkpoint(id="sale", selector="#item-price", state="lower-price", against="regular")
qa.click(role="button", name="Remove discount")
qa.checkpoint(id="restored", selector="#item-price", state="same-price", against="regular")
```

The report describes the amounts in words and links to the observed starting price. In `findings.json`, `priceProof` gives decimal strings and currencies. `comparison.against` identifies the baseline at the same width, with both operands and the measured relation.

`lower-price` and `higher-price` require a strict difference. `same-price` requires equality. A currency mismatch fails the check. The runner compares nonnegative amounts with up to two decimals exactly, including decimal commas and periods. A bare dollar sign does not establish a particular dollar currency. Ranges, ambiguous separators and multiple prices in one field prompt a narrower selection. Set `strictTarget=true` to require a readable amount in that field. A recording takes a new baseline on every execution and checks the local product heading when one is available.

All roles can list, read and write a shared directory of small text files. The planner might save `matrix.json`. The executor can read that matrix and write a script. The reviewer can inspect `actions.json` and `checks.json` and run an independent analysis. These files reflect the current width. The full history across widths is kept in the run log. Managed evidence files are read-only to the roles.

The executor also has a browser script tool. For example, an isolated Python script might perform this sequence when the plan has a `blank-save` criterion.

```python
import qa

qa.fill(label="Title", text="")
qa.press(key="Tab")
qa.checkpoint(id="blank-save", role="button", name="Save", state="disabled")
```

The Node equivalent can use `import qa from "./qa.cjs"` in a `.mjs` file and `qa.press({key: "Tab"})`. Use `from_="first"` in Python or `{from: "first"}` in JavaScript for a fixture lookup. Scripts call the same browser dispatcher as individual tools. They receive no Playwright handle or direct network connection.

The host probes the sandbox before advertising script support. Linux uses system Python 3 and Bubblewrap with user namespaces. macOS attempts system Python 3 and `sandbox-exec`. Each script receives a temporary copy of the scratch files and a small set of runtime libraries. A successful script can return bounded text files. Scripts have resource and time limits. An unavailable sandbox disables scripts. Use `--no-scripts` or disable them in **Environment setup → Permissions** at any time.

### Compare changing values

Ask for a relationship that should hold on each visit. For instance, “Adding a row increases the visible item count by one and the list title stays the same.” The planner can specify a starting value and a later comparison. The browser measures both in the same session and viewport. Replays take new readings, so a different starting count on the next visit is fine.

| Starting checkpoint | Later check | What it compares |
| --- | --- | --- |
| `read-text` | `same-text` or `changed-text` | Nonblank visible text, case sensitive, with whitespace normalized |
| `read-integer` | `integer-change` | A single whole number in a visible field. Use the signed `delta` you expect. |
| `read-count` | `count-change` | Visible elements matching the supplied selector or role. Use the signed `delta` you expect. |
| `read-list` | `same-list` | One rendered text label per item. Use `order: "same"` for exact order or `order: "any"` for membership including duplicate counts. |

The `live` field holds the rule. For example, a formal recording can include these checkpoints and actions.

```json
{
  "checkpoints": [
    { "id": "initial", "title": "Starting size", "expected": "Measure the current list.", "live": { "op": "read-count" } },
    { "id": "added", "title": "One more row", "expected": "The list grows by one.", "live": { "op": "count-change", "against": "initial", "delta": 1 } }
  ],
  "actions": [
    { "op": "live", "id": "initial", "selector": "main li" },
    { "op": "click", "role": "button", "name": "Add row" },
    { "op": "live", "id": "added", "selector": "main li" }
  ]
}
```

An agent calls `qa_live` for those same IDs. The runner resolves `against` locally. A new guest session clears prior readings. The runner rejects ambiguous numbers, masked fields and text selectors tied to the observed value. It also rejects a comparison that would prove stability by immediately measuring the same element twice. When both counts are zero, the runner cannot tell whether the selector is valid. Use an explicit count assertion for a known empty state.

To compare two lists, choose a stable locator for one public text label per entry. Use a first checkpoint with `live: { "op": "read-list" }` and a later one with `live: { "op": "same-list", "against": "first-id", "order": "same" }`. You can also [compare a downloaded column with the page](independent-checks.md#compare-a-file-with-the-current-page). The measurements refer to the current session and width. A different set of labels on the next visit is fine.

### Check the number and the change

An initial `read-integer` or `read-count` measures what is there. Add `"equals": 2` to that initial rule when the requirement also specifies a starting number of two. A later `delta` of zero checks preservation separately. If the page starts at twelve and stays at twelve, the initial check fails and the preservation check passes.

When one element presents several fields, a text or integer action can select a part. For a line such as “2 items | Pending | 11:00”, use `"part": { "separator": "|", "index": 0 }` to read the first field. The index starts at zero. The same action can use index 2 to read the time as text. Use a visible divider from the action schema. An absent divider, blank component, protected line or ambiguous integer cannot establish a measurement.

Text comparisons with `contains` or `excludes` respect numeric boundaries. “12 items” cannot satisfy “2 items”. Use a price check for arithmetic and currency. On form fields, `value` requires equality. Use `different-value` with `from` for a nonempty field required to differ from a supplied reference. These comparisons do not reveal the field contents.

### Out-of-order responses

For a guest page, describe the two values and the result that should remain visible. For example, “Type maple, then birch in the search box. Even if the maple response arrives last, the results heading must still say Results for birch.”

The planner can attach `condition: "reversed-responses"` to the result checkpoint. A normal text check cannot satisfy it. The executor uses `qa_overlap` to enter both values, delay the first response in Chrome, then measure one separate result. A recorded action looks like this.

```json
{
  "op": "overlap",
  "id": "latest-result",
  "label": "Search",
  "first": "maple",
  "second": "birch",
  "result": { "selector": "main h2", "state": "text", "text": "Results for birch" }
}
```

Use public strings. The default action fills a text field. For a native select, specify `"method": "select"` and use option values. The control must trigger two same-origin GET requests from the main frame via fetch or XHR, with the input in the same query parameter on the same path. This test is unavailable for saved accounts and submitting runs. Writes are blocked during the challenge.

Chrome holds the first successful response until the newer response finishes. The runner samples the expected result, releases the first reply and checks again after it finishes. It neither sends a duplicate request nor changes the content. The exported `order` includes the observed outcome, response status codes when available, time held and, when measurable, whether the newer result was visible before release. It omits network addresses and bodies.

Cancelled, ambiguous, failed or unmatched traffic leaves this condition inconclusive. An app that cancels superseded requests may work perfectly but has not received a late reply. This bounded test measures the final screen after settling. For a requirement about a brief flash or a different delivery mechanism, describe that separately.

## Sandbox submissions

Only use a disposable system where you are authorized to submit test data. Configure a named environment, turn on models and set the smallest necessary **Network permissions** in **Environment setup → Permissions**. Keep reversible edits such as saving a draft in `agentWritePaths`. Put final same-origin POSTs and return callbacks in `agentCommitPaths`. List the sandbox provider under `commitOrigins` as an exact HTTPS origin. Unfamiliar HTTPS navigations require separate approval when `pauseRedirects` is enabled. See [configuration](configuration.md#permissions).

Use synthetic fixtures and refer to keys in the goal. The executor should fill card and challenge fields with `from`. Keep private values out of the request. Common role words such as “guest” in a requirement remain readable even when a display-name fixture uses the same word. Comparisons run before the browser masks observed values. A bracketed fixture marker cannot be used as literal comparison text. Text masking also recognizes standalone uppercase initials and runs of 4–19 supplied digits with common separators. This is best effort. Use disposable data and check the evidence before sharing it.

In **Test a requirement**, choose **Plan one sandbox submission**. This option appears for enabled environments with external submission origins or submission paths. **Inspect and plan** reads the entry page and pauses for review. Check the destination, steps, width and any warnings, then authorize one submission for this run.

For a CLI preview, use a requirement file and a named local fixture. Review the saved plan first. Replace the example names with local aliases.

```sh
node src/cli.ts plan sandbox --requirement "$HOME/checkout.md" --fixture trial --agent --allow-commit --save sandbox-checkout
node src/cli.ts run --case sandbox-checkout --allow-commit --jsonl
```

The flag on `plan` prepares a submitting plan without running it. The separate flag on `run` grants permission for that execution. A fresh request can also use `run --agent --allow-commit` directly. A submitting agent defaults to the environment’s first width. Explicitly choosing several widths is rejected. Saved cases remember that they require confirmation. Approval never goes into request JSON or transfers to the next start.

The runner prevents automatic submission retries and excludes payment flows from recorded replay. It restricts browser history after form submissions and closes payment permissions before review follow-ups. A repeated payment control can be blocked even if the previous attempt timed out. Controls, forms and provider behavior vary. Check the provider’s outcome before authorizing another execution.

## Make the next run cheaper

Live lookups run again. When a selected skill fetches a current item, Workbench gives a replayed agent plan a fresh execution instead of automatically reusing the last action sequence. In a recording, `from` binds a comparison to a field. For example, `{"op":"checkpoint","id":"estimate","state":"price","selector":"#estimate","from":"quoted-price"}` compares the displayed price and currency to a newly prepared value every time.

**Run again** offers to use previous browser steps first for a complete guest run with a reviewer, guarded recordings for every width and no agent write permissions. This reopens the browser, measures each checkpoint and submits the new evidence to the reviewer. A changed control returns the unfinished steps to the executor in the same live session. A measured failure is retained. If the recording compared a literal clock reading absent from the requirement, the executor starts fresh. Newly typed requests never start actions from history.

An untargeted Escape on a read-only guest page can follow the same named modal when a fix changes where Tab lands. The guard still checks the page address and dialog identity. A focused editor, another open dialog or a separate popup keeps the stricter control check. Explicitly targeted keys and activation keys keep their original guards.

```sh
node src/cli.ts replay RUN_ID --jsonl
node src/cli.ts replay RUN_ID --fresh --jsonl
```

Uncheck **Use the previous browser steps first** or pass `--fresh` to let the executor choose its actions from the beginning. Both modes reuse the approved plan. Start a new request to plan the requirement again.

The result compares the rerun with the run you chose. `compare BEFORE_ID AFTER_ID --json` returns `recheck` for comparable runs. Its `items` identify changed or unresolved checks by width, with `beforeRef` and `afterRef` pointing into the corresponding results. The JSON and Markdown handoffs include the comparison when available. `nowPassing` requires a fresh pass of the same expectation with matching inputs. A failure that disappears from coverage stays `unverified`. `stillFailing` and `newFailure` distinguish persistent failures from regressions.

For a fixed regression with zero model calls, save the measured actions.

```sh
node src/cli.ts scratch RUN_ID
node src/cli.ts scratch RUN_ID actions.json
node src/cli.ts promote RUN_ID pair-total --widths 390
node src/cli.ts run --case pair-total --json
node src/cli.ts compare RUN_ID SECOND_RUN_ID
```

Promotion saves a browser recording for one width. The runner saves a unique accessible role and name for a clicked reference when possible. It keeps fixture keys and records control fingerprints. It avoids embedding per-session UUIDs in generated selectors. An unexpected target can stop playback before an action. A test failure can make a useful regression. Incomplete runs, one-run input, subjective observations, property exploration and unsafe-to-save actions may prevent recording. Only promote a flow you can repeat safely.

### Save and verify in one step

For a recording or HTTP comparison on a configured website, choose **Save and verify** in **Save as regression**. Workbench saves the test, replays only that test once in the background and opens the live report. The replay takes fresh measurements without a model. A failing replay is a useful regression and stays a failure in the report.

```sh
node src/cli.ts promote RUN_ID pair-total --widths 390 --verify
node src/cli.ts verify --result REPORT_ID --wait --brief
```

The receipt has a `verification.status`.

| Status | Meaning |
| --- | --- |
| `queued` | The test is saved and a report exists. This is not a pass. Follow `verification.next` for the verdict. |
| `not-started` | The test is saved but has no replay. Read `verification.reason`, then run the command in `verification.next`. |
| `unknown` | The test is saved and its replay may have started. Check `verify --list` first. |

Exit code 0 means queued. Exit code 2 covers the other two and requests that saved nothing. Agent plans, direct URLs, bundled examples, submissions, simulated setups and tests that only read local files or adapters are refused before saving. So is a request while another run is in progress.

The replay starts only if the saved steps and the environment revision still match what was promoted. If the page loses its connection, it asks you to check **Results** and never repeats the request. A replay that was already accepted keeps its own report.

### Test, save and verify with one command

Use `--verify-as` when you already know the requirement and the name of the regression. Workbench plans and runs the test with agents, saves the recording, replays only that test without a model and waits for the report.

```sh
node src/cli.ts run dispatch --agent --widths 390 --requirement - --verify-as track-parcel < "$HOME/requirement.md"
```

The command needs `--agent`, a saved website, one width and a new test name. It checks these before it contacts a model or the site. Submissions, simulated setups, one-run data, direct URLs and saved cases are refused. An account is used only if you pass `--account`, and the replay signs in with it again. If the site has agent write paths, the replay repeats those writes. Choose a flow that is safe to run twice.

Standard output holds one JSON receipt. Progress goes to standard error unless you add `--json`.

| Field | Meaning |
| --- | --- |
| `outcome` | The combined result. It is `pass` only when the agent run and the replay both pass. |
| `run` | The agent run with its `id`, `verdict`, `coverage` and model usage. |
| `saved` | The test name, or `null` if nothing was saved. |
| `replay` | The report `id`, the replayed `run`, its `verdict` and `coverage`, or the `reason` there is none. |
| `widths` | The width that was measured. It is empty if the plan only compared API responses. |
| `view` | The route of the replay report in the web app, or of the agent run if there is no report. |
| `next` | A command for looking into any outcome other than a pass. |

A failure in either result makes the outcome `fail`. An agent run that was cancelled, incomplete or needs review keeps that status in `outcome` even if the replay passes. The coverage totals can differ because an agent run also counts its own completion check.

The exit code follows `outcome`, with 0 for pass, 1 for fail, 2 for incomplete, 3 for review and 130 for cancelled. A run that cannot be saved never exits 0. The replay is never repeated automatically. Ctrl-C during the replay stops it and keeps the saved test.

### Test, save and verify in the web app

In **Test a requirement**, choose a saved website and turn on **Save and verify after this run**. Enter a new test name, pick one width and choose **Plan and run**. The option is off by default and applies to this request only.

The test runs twice. Agents run it first. Workbench then saves the recording and replays it once without a model. If the site has agent write paths, both runs can write. Choose a flow that is safe to run twice.

Workbench checks the site, the width and the name before it contacts a model or the site. Submissions, simulated setups, one-run data, direct URLs, bundled examples, response checks and JSON mode are not supported. **Preview plan** keeps the choice and shows it again in the review. A plan with an open requirement cannot be saved. Edit it, or clear the option to run it once.

The local server does the work, so you can reload or close the page. Open the original run to see the state of the save, the result of both runs and links to the replay report and saved tests. The report links back to the original run. A passing replay never replaces a failed or doubtful original. If nothing was saved, or Workbench cannot tell, the run says so.

**Cancel** on the agent run skips the save and the replay. Use **Stop verification** in the report to stop the replay. Closing Workbench cancels the agent run and saves nothing. A replay that already started finishes on its own. Nothing resumes or repeats after a restart.

For automation, add `"verifyAs": "track-parcel"` beside `input` in the local `launch` or `plan` request. `start` keeps the choice held with a preview unless it receives `"verifyAs": false`.

### Keep the agent plan

Use **Save as regression → Agent plan** or `node src/cli.ts promote RUN_ID NAME --agent` to keep the original plan, all widths and the planner’s prepared files. Saving makes no model calls. Each future run uses the configured models for fresh execution. Collection runs skip these tests unless you enable models with `--agent`. This option requires a fully measured browser run without temporary inputs or a submission.

For example, an error may keep the browser from reaching a results list. If the recording only knows the error, it cannot verify a fix when the message disappears. The agent can look for results again. A check with a known success control and an optional `failureText` can still use a fixed recording.

A repeat of the same requirement can use a previous result to identify earlier tool errors, blocked requests or missing evidence. Matching requires the same environment revision, goal, identity, fixture and widths. The worker must measure the current page again. The UI can show the previous outcome and changed checkpoints.

## Observe runs and model use

```sh
node src/cli.ts run "test workshop for the total price for two participants" --agent --jsonl
node src/cli.ts events RUN_ID --follow
node src/cli.ts diagnose RUN_ID
node src/cli.ts metrics RUN_ID
node src/cli.ts metrics --target workshop --last 20
node src/cli.ts usage --days 30
```

- **Events** emits JSON Lines. Follow a run in progress or read the saved ledger after completion. `run --jsonl` includes a terminal `result` or `error` record. Live planning emits `planning` messages before a run ID is allocated. Treat those as progress only. The run ledger includes the same observations as `activity` records once the test starts.
- **Diagnose** separates browser failures from tool and provider problems. It shows what later succeeded, failed steps, unanswered questions, network restrictions, review requests, the slowest calls and the previous comparable result.
- **Metrics** reports planning and execution time, steps, scripts, retries, model and tool time, token use, price coverage and provider latency. A run with HTTP errors also includes counts by response code under `httpErrors`. The timeline shows the same counts without request URLs. Without an ID it aggregates completed runs, including median and p95 durations, repeated problems and breakdowns by execution mode and runner version. Nested timings overlap. Avoid adding tool, role and action times together.
- **Usage** reads the local ledger, including calls for abandoned previews and failed attempts. It groups by role and model. The **Model settings** screen shows the last 30 days. Open the usage summary under **Agent work** for a single run.

Input, output, cache reads and cache writes are tracked separately. Reasoning tokens, when provided, are included in output. The total uses the provider message's total when available. `calls`, `metered` and `priced` show how complete the data is. Missing prices remain unavailable. A catalog estimate in USD can differ from an invoice or a subscription charge. A provider-supplied zero is recorded as zero. Check the pricing source before relying on a number.

The monthly JSON Lines receipts in `data/usage` hold opaque IDs, timing, role, model, thinking, error categories, token counts and available costs. They exclude prompts and page data and survive run deletion. Remove the corresponding monthly file separately to clear that usage history.

## Trust boundaries

The executor can inspect the current page. For signed-in runs, submissions and tests with one-run inputs, Workbench skips the automatic full-page scratch files (`entry.json` and `page.json`). Selected evidence, model inputs, scripts and notes can still include visible text. Use synthetic data and configure masks.

Only the workbench extension supplies tools to each ephemeral Pi process. Built-in shell and host file tools, other extensions, repository context, MCP and saved sessions are disabled. The model may still receive sensitive text from the page. Secret filtering, field masks and risky-control detection are best effort. Use disposable environments, limit network access independently and review the allowed paths. Keep real payment systems and destructive actions outside agent permissions. Use explicit approval for each disposable sandbox transaction.

## Accept wording for one regression

A wording review can keep a corrected feature in **Review**. To recognize a known good phrase in a repeat test, open **Save as regression**. At the selected width, check the exact phrase you accept for each relevant observation. The options start empty. A reviewer’s opinion never makes this choice.

For an external agent, inspect `qa export RUN_ID --json` first. If the measured public quote at `agent/confirmation@390` is an acceptable example, use the checkpoint ID and width.

```sh
node src/cli.ts promote RUN_ID verified-message --widths 390 --accept-wording confirmation
node src/cli.ts run --case verified-message --json
```

Repeat `--accept-wording` for multiple checkpoint IDs. The runner reads the phrase from the measured evidence and saves it with the recording. Only public, unmasked text or accessible names awaiting interpretation are eligible. Signed-in sessions and one-run data are excluded. The earlier run stays unchanged.

An exact match to the selected phrase passes that wording check. An example already permitted by the original requirement stays valid too. Unfamiliar wording needs review, an empty label fails and unavailable evidence cannot pass. All other checks still run independently. A passing message alone cannot prove that the underlying action succeeded.
