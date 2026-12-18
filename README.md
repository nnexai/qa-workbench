# QA Workbench

Run browser tests from a short request or a saved specification. The command line and local web app share one TypeScript runner. Each run produces a structured result, a timeline and a standalone HTML report.

## Try it locally

Install Node 24 or 26 and Chrome or Chromium on Linux or macOS. Then run these commands from the checkout.

```sh
npm ci
npm run demo
npm start
```

Open the loopback address printed by `npm start`. The demo runs twice against a bundled offline editor. The first run should find an empty-title validation bug, an unnamed selector, an Escape failure and a narrow-screen overlap. The corrected editor should pass. No account or model is required.

If browser discovery fails, set `CHROME` to the executable path and run `npm run qa -- doctor`. Use `npm start -- --port 0` for a free port. Chrome stays sandboxed. The optional Bombadil package provides Linux x64 and ARM64 and Apple Silicon binaries. The main runner works independently of Bombadil.

## Three ways to start

- **Describe a test.** Select **New test** and type `test sample for validation and keyboard`. Inspect the selected checks, then run them. The filter buttons and viewport switcher let you inspect the same observation at different sizes.
- **Paste a URL.** The default inspection opens an anonymous context, checks rendering and samples layout, accessibility and browser errors. Add a goal such as `for mobile layout` to focus the checks. No application-specific actions are inferred on arbitrary URLs.
- **Use a named environment.** In **Environments**, add a starting URL and a short alias. Attach fixtures, a browser state or a journey. A request such as `test staging for menu dismissal` can now select that journey by its configured keywords.

**Save as test** freezes the selected checks, inputs by alias and viewport widths. Replays use the recorded plan without calling a model. When the environment or recipe has changed, the CLI stops and the web app presents the revised plan for review. A submitting journey always requires a separate, one-run opt-in.

For a quick read-only assertion, try `test sample for heading "New entry" and button "Save"`. Quoted labels check for visible controls by accessible name. The runner does not activate them. Use `text "Ready to save"` to check a visible phrase. These checks also work on pasted URLs.

## Headless use

```sh
node src/cli.ts plan "test sample for mobile layout"
node src/cli.ts run "test control for draft validation" --save draft-title
node src/cli.ts run --case draft-title --json
node src/cli.ts run --file examples/test.json
node src/cli.ts test control for accessibility
node src/cli.ts run "test sample for exploration" --widths 320
node src/cli.ts list
node src/cli.ts show RUN_ID
node src/cli.ts replay RUN_ID
node src/cli.ts cancel RUN_ID
```

Only the optional exploration example uses Bombadil. `--json` writes a single result object to stdout. Exit codes distinguish pass (0), failure (1), invalid or incomplete (2), review (3) and cancellation (130). A passing demo command means both calibration runs behaved as expected, including the deliberate failures.

For a formal test, see [the sample request](examples/test.json). Add `assertions` to check page selectors and optional text. Use **Environments → Add data → Journey** for reusable steps on a configured application. [Configuration and examples](docs/configuration.md) covers fixture aliases, sign-in, permissions, Pi roles and trusted local recipes.

## Reading results

| Result | Meaning |
| --- | --- |
| Passed | All required observations were reached and every measured check passed. |
| Failed | A measured expectation failed. Any remaining coverage gaps are still reported. |
| Review | The evidence needs interpretation, for example a partially covered button. |
| Inconclusive | Required evidence is missing, the request has no matching journey, or the worker could not finish. |
| Cancelled | The run was stopped. Prior observations remain available. |

The default planner matches check names and keywords. Review the plan before relying on its scope. An unmatched request falls back to page diagnostics and records a gap. A passing page scan says nothing about hidden application states. An automated accessibility scan cannot establish conformance.

## Hand a result to another agent

Choose **Export** on a completed run to preview or copy the Markdown brief. Download the findings as versioned JSON or use the ZIP with both files and a JSON Schema. Screenshots require an explicit selection. The CLI works with the server stopped.

```sh
node src/cli.ts export latest
node src/cli.ts export RUN_ID --json
node src/cli.ts export RUN_ID --out "$HOME/qa-review.zip"
```

[External agent guide](docs/agent-exports.md) explains how to group findings, cite evidence and prepare ticket drafts or a review presentation.

## Data boundary

The web app listens on IPv4 loopback only. No hosted service or database is required. Configuration, saved tests and browser state default to `~/.config/qa-workbench/`. Results default to `~/.local/share/qa-workbench/runs/`. XDG overrides and `QA_WORKBENCH_HOME` are supported. Keep these directories outside source control.

Use disposable data and test environments. A remote test contacts its target. A configured Pi provider may be remote. Test goals, screenshots, traces, URLs and downloaded reports can be sensitive. Review them before sharing. Delete a run from its options menu to remove its local evidence. No background retention job is installed.

## Development

```sh
npm run check
npm test
```

Tests use isolated temporary workspaces, synthetic pages and local HTTP servers. The Pi integration test uses a loopback provider if the CLI is installed. No real service, paid model or saved account is needed. See [architecture](docs/architecture.md) for the execution and evidence contracts.
