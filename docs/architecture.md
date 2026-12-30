# How a run works

## Combined verification

[Verification](verification.md) uses the same [planner](../src/verify/plan.ts) and [coordinator](../src/verify/run.ts) for the CLI and the local app. Each request binds the project scope and saved tests before running. A separate [record](../src/verify/records.ts) keeps progress and an outcome. The background owner accepts one submission, then delegates to the existing FIFO and browser batch runner. An interrupted coordinator never silently repeats a delivery. [Reopening](../src/verify/reopen.ts) checks the original evidence by ID. [Release history](../src/verify/release-history.ts) compares deployment reports by test definition and only uses evidence that still checks out. It reads one target of each suite and keeps the suite verdict apart. [Packaging](../src/verify/bundle.ts) audits the combined result and its nested proofs. A [release suite](release-suites.md) lists its [deployments](../src/verify/deployments.ts) explicitly. The single-environment and single-phone forms resolve to the same ordered list. Phones come first and each proof folder follows its position. The first phone's local evidence stays in the report's own folder, as in earlier reports, and each later journey has a numbered folder inside it. An optional [release window](../src/verify/release-window.ts) holds a suite until all its release IDs match in one round and reads them again at the end.

## Local Git projects

[Project verification](projects.md) has a durable queue independent of live browser sessions. The CLI installs trusted profiles and fixture scripts. [Planning](../src/work/projects.ts) resolves local objects, check selections, criteria and limits. [Storage](../src/work/store.ts) assigns one item at a time in submission order. A worker launched by either client owns the item until completion. The UI can close without stopping that worker.

[Git materialization](../src/work/git.ts) copies committed bytes and reconstructs optional patch trials using a private index. Each [execution](../src/work/sandbox.ts) receives a clean Linux namespace. [Reports](../src/work/reports.ts) reconcile named tests with the exit status, test count, skipped tests and completeness. The [runner](../src/work/runner.ts) retains separate attempts for confirmations and reference checks. An interrupted worker leaves completed evidence behind and the next delivery can proceed.

[Evidence](../src/work/artifacts.ts) is bound to the check and attempt. The [board](../src/work/insights.ts) considers current profiles and revisions, keeping patch trials separate. [Bundles](../src/work/export.ts) can be inspected without access to the original workspace.

### What a pass can settle

[Open requests](../src/work/requests.ts) follow their current linked measurement. A [trial](../src/work/trial.ts) compares a private edit with a fresh copy of the failing revision. [Follow-ups](../src/work/followup.ts) can point to that tested edit while preserving the original verdict. Only a new measurement of committed code can close the request.

[Challenges](../src/verify/challenge.ts) measure whether an installed check catches a specific fault twice. [Qualification](../src/work/qualification.ts) keeps a missed fault or missing proof visible even after an ordinary pass. [Update selection](../src/work/updates.ts) reconstructs verified Git ranges from retained work, adds changed-file and unresolved checks, and handles linked requests separately. The [field study](field-study.md) walks through the complete flow.

In [recent activity](../src/work/activity.ts), a pass on an older build does not settle a failure on a newer one. A build is as old as the first report that tested it, even if that report was stopped or is past the end of the list. The local [records](../src/verify/records.ts) keep the site release or APK digest of each ended report in a small index, so a refresh does not reread old results. The first refresh after an update reads existing reports once. Removing a report also removes its entry. If no other report tested that build before the failure, a later pass on it counts as a newer build.

## Browser and response runs

The same headless functions serve two clients. The CLI runs directly and exits with a result code. The local web app keeps the worker running if the browser tab closes. Restarting the server interrupts any worker it owns.

```text
request text or JSON
    ↓
environment + optional entry survey + planner or explicit scope
    ↓
validated plan with required observations and permissions
    ↓
one child process per run
    ├─ selected skills prepare fresh inputs once
    ├─ isolated Playwright context per check and width
    ├─ live browser tools, bounded scripts and evidence review
    ├─ optional independent measurements once per run, with no browser required
    └─ optional Bombadil process for the offline editor
    ↓
checkpoint records, coverage, verdict and optional reporting
    ↓
live events, local web app, JSON, HTML, Markdown and usage receipts
```

## Where to change things

- [first-check.ts](../src/first-check.ts) turns one [new URL](test-a-url.md) into a guest site and saved test, then hands it to the combined verification. It holds the configuration lock across both writes.
- [Skills](skills.md) are selected during planning. [skills.ts](../src/skills.ts) loads metadata and checks data access. [skill-runtime.ts](../src/skill-runtime.ts) prepares each selected package in a fresh context. [browser.ts](../src/browser.ts) applies the resulting destination and any explicitly enabled host simulation to the test page.

- [Independent checks](independent-checks.md) use the same plan, runner and verdict as browser observations. The shared scope functions enumerate a check at each browser width or once per run. Source registration, reading and comparison have separate modules. Local adapters emit data and the runner decides the outcome.
- [OpenAPI import](openapi.md) reads a local document in [openapi.ts](../src/openapi.ts), derives checks in [openapi-schema.ts](../src/openapi-schema.ts) and saves ordinary sources and tests in [openapi-import.ts](../src/openapi-import.ts). A schema rule may only produce a check that every valid response passes.
- [Reuse on another site](reuse.md) lives in [reuse.ts](../src/reuse.ts). It copies a short list of request fields, plans them against the destination in memory and refuses any test whose plan differs. Readiness comes from [batch.ts](../src/batch.ts), saving from the import transaction and running from an ordinary release suite.
- [Test evaluation](evaluating-tests.md) stores feedback and opinions separately from run evidence. The review service freezes a bounded packet and calls Pi with only a structured answer tool. The CLI and web app share revision checks, cancellation, model selection and usage receipts.
- [document-checks.ts](../src/document-checks.ts) compares structured values in files, endpoint replies, adapter results and [downloads](../src/download.ts). The inputs share one comparator and parser. A browser file belongs to the width where the click occurred. Independent sources are sampled once for the entire run.
- [page-api.ts](../src/page-api.ts) compares a visible list with a registered endpoint at each width. It reads the endpoint before and after the page and is the only module that sees both lists during a run. [page-api-spec.ts](../src/page-api-spec.ts) defines the request, the proof and the coverage rule. [page-api-finder.ts](../src/page-api-finder.ts) suggests selectors while authoring and keeps no evidence.
- [response-order.ts](../src/response-order.ts) holds a matching GET reply and verifies both deliveries. [focus.ts](../src/focus.ts) observes the result of a keyboard action. These browser operations live outside the model and share the permission checks in [session.ts](../src/session.ts).

- [model.ts](../src/model.ts) defines the validated input formats and shared result types. [plan.ts](../src/plan.ts) resolves aliases, chooses checks and fingerprints configuration and recipe source.
- [run.ts](../src/run.ts) owns the local run lock, wall-clock budget, cancellation, persisted evidence and replay. [worker.ts](../src/worker.ts) owns the browser lifecycle. A failed browser job leaves any recorded observations in place.
- [browser.ts](../src/browser.ts) applies per-context permissions, readiness and authentication. [checks.ts](../src/checks.ts) contains the reusable probes, step interpreter and the kit passed to trusted modules.
- [explore.ts](../src/explore.ts) checks a native Bombadil trace for both required states. Only the local editor is eligible. The explorer and Playwright never drive the same page. A new Playwright run supplies independent evidence. Keep the original trace for timing-sensitive observations.
- [collections.ts](../src/collections.ts) keeps local membership in `collections.json`. Grouping an existing report leaves its evidence untouched. The CLI and web server serialize changes and check revisions when replacing a selection.
- [batch.ts](../src/batch.ts) checks saved plans before executing an on-demand collection run. Each test uses the same worker, lock and cancellation path as an individual run. Only the latest queue snapshot is stored with a collection. All individual runs remain accessible. Restarting the server never restarts a queue.
- [agent.ts](../src/agent.ts) manages execution, review, one follow-up round and reporting. [pi.ts](../src/pi.ts) starts ephemeral roles. [bridge.mjs](../src/bridge.mjs) registers the tools over a private process channel and reports model timings and usage.
- [journey.ts](../src/journey.ts) compiles the steps from the [journey builder](journeys.md) to a recording and reads them back. [journey-run.ts](../src/journey-run.ts) validates a journey and reads the page for the editor.
- [session.ts](../src/session.ts) gives interactive tools, scripts, batch actions and promoted recordings a common dispatcher. [observation.ts](../src/observation.ts) inspects visible controls. [measure.ts](../src/measure.ts) compares actual state and expected values.
- [scratch.ts](../src/scratch.ts) keeps preview files in memory and attaches the shared directory to a run. [sandbox.py](../src/sandbox.py) receives copies of text files. Scripted browser calls pass through the same validated action interface.
- [metrics.ts](../src/metrics.ts) summarizes run traces. [meter.ts](../src/meter.ts) writes per-call usage receipts. [insights.ts](../src/insights.ts) selects comparable history and diagnoses failures.
- [results.ts](../src/results.ts) calculates coverage and outcomes. [report.ts](../src/report.ts) escapes untrusted text and embeds local evidence in a script-free HTML file.
- [handoff.ts](../src/handoff.ts) builds the versioned findings, Markdown brief and portable archive from measured observations. Its JSON Schema is generated from the same validator used when writing the record.
- [server.ts](../src/server.ts) binds to loopback, checks host and origin, and requires a one-use server-side plan token for execution. The Preact app follows server-sent events. It has no direct browser automation credentials. The app also reads `/api/catalog` every 7 seconds, on focus and on navigation. The server builds the catalog for each request and answers 304 without a body when it matches the `If-None-Match` tag. Responses stay `no-store` and each window keeps its copy in memory. An unchanged catalog still refreshes reports and apps on the open page. Requests without a tag get the full catalog. Results reads `/api/work/activity` and `/api/work/run-reports` the same way.

## Result contract

Each required observation is identified by journey, assertion ID and scope. Browser checks use their viewport width. Independent measurements use the whole run. The report groups repeated failures across widths while retaining individual evidence. Only a recorded pass, failure or review satisfies reachability. Missing IDs, partial runs, blocked inspection requests and unsupported goals prevent green results. A measured failure takes precedence over missing coverage. Cancellation keeps earlier evidence but stops further work.

If the workbench loses the process that owns a run, the next reader finalizes the partial record once. Timeout and worker exits also leave an interruption reason. The report retains individual observations, identifies an unfinished review when recorded and warns about incomplete model usage. A stopped attempt cannot clear earlier failures or become a reusable regression. Explicitly choosing it as a comparison stays possible. The runner never repeats a submission on recovery.

A run directory contains `run.json`, `summary.json`, `events.jsonl`, `report.html`, `brief.md`, `findings.json`, `metrics.json` and optional PNGs, scratch files or native traces. The JSON snapshot is the machine-readable result. Browser state, fixture maps and trusted scripts are separate in the configuration directory. Local reports can still contain the original goal, explicit inputs, selected target, page observations and sensitive screenshots.

## Boundaries of this prototype

- One active run per data directory. No distributed scheduling, background service or cloud storage.
- Chromium-based browsers on the current machine. Responsive viewport checks do not emulate all hardware, browsers or assistive technologies.
- Repeating a plan repeats the selected checks with current data. It does not roll back a server or reproduce every timing-dependent event. Keep backend state disposable.
- A browser can measure the assertion the agent chose. The plan, target and comparison can still misinterpret a requirement. Check reported gaps and the underlying evidence. Agent roles do not assign a passing verdict directly.
- A planner can inspect the initial page before a direct run. This disposable context does not provide acceptance evidence. A failed or discarded preview can incur metered calls without creating a run.
- See [agent runs](agent-runs.md) for permissions, script isolation and limits.
