# How a run works

The same headless functions serve two clients. The CLI runs directly and exits with a result code. The local web app keeps the worker running if the browser tab closes. Restarting the server interrupts any worker it owns.

```text
request text or JSON
    ↓
environment + approved journeys + optional Pi selection
    ↓
validated plan with required observations and permissions
    ↓
one child process per run
    ├─ isolated Playwright context per check and width
    └─ optional Bombadil process for the offline example
    ↓
checkpoint records, timeline, coverage and verdict
    ↓
local web app, result JSON, standalone HTML
```

## Where to change things

- [model.ts](../src/model.ts) defines the validated input formats and shared result types. [plan.ts](../src/plan.ts) resolves aliases, chooses checks and fingerprints configuration and recipe source.
- [run.ts](../src/run.ts) owns the local run lock, wall-clock budget, cancellation, persisted evidence and replay. [worker.ts](../src/worker.ts) owns the browser lifecycle. A failed browser job leaves any recorded observations in place.
- [browser.ts](../src/browser.ts) applies per-context permissions, readiness and authentication. [checks.ts](../src/checks.ts) contains the reusable probes, step interpreter and the kit passed to trusted modules.
- [explore.ts](../src/explore.ts) checks a native Bombadil trace for both required states. Only the local editor is eligible. The explorer and Playwright never drive the same page. A new Playwright run supplies independent evidence. Keep the original trace for timing-sensitive observations.
- [results.ts](../src/results.ts) calculates coverage and outcomes. [report.ts](../src/report.ts) escapes untrusted text and embeds local evidence in a script-free HTML file.
- [handoff.ts](../src/handoff.ts) builds the versioned findings, Markdown brief and portable archive from measured observations. Its JSON Schema is generated from the same validator used when writing the record.
- [server.ts](../src/server.ts) binds to loopback, checks host and origin, and requires a one-use server-side plan token for execution. The Preact app follows server-sent events. It has no direct browser automation credentials.

## Result contract

Each required observation is identified by journey, assertion ID and viewport width. The report groups repeated failures across widths while retaining individual evidence. Only a recorded pass, failure or review satisfies reachability. Missing IDs, partial runs, blocked inspection requests and unsupported goals prevent green results. A measured failure takes precedence over missing coverage. Cancellation keeps earlier evidence but stops further work.

A run directory contains `run.json`, `summary.json`, `events.jsonl`, `report.html`, `brief.md`, `findings.json` and optional PNGs or native traces. The JSON snapshot is the machine-readable result. Browser state, fixture maps and trusted scripts are separate in the configuration directory. Local reports can still contain the original goal, explicit inputs, selected target, page observations and sensitive screenshots.

## Boundaries of this prototype

- One active run per data directory. No distributed scheduling, background service or cloud storage.
- Chromium-based browsers on the current machine. Responsive viewport checks do not emulate all hardware, browsers or assistive technologies.
- Repeating a plan repeats the selected checks with current data. It does not roll back a server or reproduce every timing-dependent event. Keep backend state disposable.
- Agent roles choose among registered checks and summarize evidence. New business rules require an assertion or a trusted journey. General-purpose autonomous exploration of remote sites is deliberately outside this prototype.
