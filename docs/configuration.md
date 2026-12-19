# Configure a test environment

Start with **Environments → Add environment**. Choose a URL you are authorized to test, an alias such as `staging`, viewport widths and an optional selector that only appears when the page is ready. The UI writes an entry to your local `workspace.json`. Run `node src/cli.ts doctor` to find it.

A pasted URL always starts anonymously, even if it matches a configured environment. With a requirement and a configured model, the app selects agent interaction for a new URL. You can uncheck it before planning. From the CLI use `run --agent` for this option. Select the alias to use the environment's permissions and fixtures. Use ordinary URLs without secrets, personal identifiers or signed parameters. Local reports retain the request.

### First visit without setup

Paste a URL or type `localhost:4300`. Use **Run smoke test** to check the opening page in a guest session without invoking Pi. **Preview plan** lets you review the pages and widths first. Use **Test data, account and viewport** to adjust the viewport widths. Test a feature by adding a description or loading a file. You can paste an entire command such as `test staging for keyboard navigation` into either empty field.

The web app and the CLI `smoke` command turn on local screenshots by default for a pasted URL. Use the screenshot checkbox or `--no-screenshots` for text-only evidence. The CLI `run` command and JSON requests for new URLs require `--screenshots` or `"screenshots": true`. Named environments must allow screenshots in their configuration. Signed-in sessions and tests with one-run data always suppress screenshots.

## Checking visible content from a description

With local checks selected, use one or more quoted expectations, separated by commas or `and`. For example, `test sample for heading "New entry", textbox "Title" and button "Save"` checks three elements at each configured width. Supported roles are `button`, `heading`, `link`, `textbox`, `checkbox`, `combobox` and `tab`. Labels match accessible names exactly. Use `text "Ready to save"` for case-sensitive text on the rendered page.

Each assertion waits up to 2.5 seconds after the page readiness check. Configure a ready selector for slow applications. A quoted label is treated as data. For a sequence of actions, choose agent execution or a journey. When a request contains unmatched instructions, local matching falls back to diagnostics and records a gap. A passing page check cannot prove the rest of the requirement.

## A formal request

```json
{
  "target": "staging",
  "goal": "Check the empty editor",
  "widths": [390, 1280],
  "checks": ["layout", "accessibility"],
  "assertions": [
    { "title": "The editor is present", "selector": "main h1", "text": "Editor" },
    { "title": "Save is named", "role": "button", "name": "Save" }
  ]
}
```

Paste this into **New test → JSON**, or put a file outside the checkout and pass it with `run --file`. Explicit check IDs control scope. Each simple assertion inspects the initial rendered page. For multi-step work, choose an agent goal or a journey.

## Test data, accounts and journeys

An environment is a local profile for a site. It has a starting URL, browser defaults, permissions and optional data. A **fixture** is a named set of reusable values. A test can use a fixture to fill a draft title or a fictional name. A fixture does not create records on the server, sign you in or grant permission to write. An **account** selects a saved browser session. A **journey** describes a sequence of actions and checks. All three are optional for a free-form test.

Choose **Test data, account and viewport** when composing a test. You can inspect the selected fixture's field names there. Use synthetic data and keep credentials out of the fixture and description. If the values are fictional, say so in the environment description. For example, “The visitor fields are fictional and may be used for registration. Stop before publishing.” The planner, executor and reviewer receive that guidance and the chosen set's name and field names. They use field references for data entry. One-run overrides are identified separately.

For one autonomous run, choose **Test data, account and viewport → Enter values** and enter field names and values. You can also upload a flat JSON file with **Choose data for this run** or pass `--data FILE` in a terminal. The runner merges the temporary values over the saved data. It keeps the temporary inputs in memory and offers the field names to the agent. One-run data disables screenshots, saving and replay. Use synthetic values. An application can repeat or transform an input in visible content.

For reuse, choose **Environments → Add data → Test data**. Pick a name such as `draft`. Add fields in the form or choose **Paste JSON**. Check **Use by default** to offer these values whenever a test on this environment has no more specific selection.

```json
{ "title": "Field notes" }
```

Create a journey named `edit-title`. The optional `instructions` array supplies plain-language reproduction steps for reports and external agents. Adapt selectors and expectations to your test application. This example checks the initial disabled control, fills a title, moves focus and checks the resulting value and action. The configured title is compared in memory.

```json
{
  "title": "Draft title validation",
  "keywords": ["draft title", "title validation"],
  "fixture": "draft",
  "effect": "interact",
  "steps": [
    { "op": "expect", "id": "empty", "title": "Empty draft cannot be saved", "selector": "#save", "state": "disabled" },
    { "op": "fill", "selector": "#title", "from": "title" },
    { "op": "press", "selector": "#title", "key": "Tab" },
    { "op": "expect", "id": "retained", "title": "Title kept on blur", "selector": "#title", "state": "value", "from": "title" },
    { "op": "expect", "id": "ready", "title": "The draft can be saved", "selector": "#save", "state": "enabled" },
    { "op": "audit", "id": "open-state", "title": "Audit the completed form", "probe": "accessibility" }
  ]
}
```

Try `test staging for title validation`. Use `--fixture` or the test data selector to substitute another data set. Alias names and fixture keys use lowercase letters, digits and hyphens, beginning with a letter. Keep secrets out of fixtures and descriptions.

- `wait` waits for a visible selector. `click` activates one control. `fill` reads its value from a named fixture field. `press` supports Tab, Shift+Tab, Enter, Escape, Space, ArrowUp and ArrowDown.
- `expect` checks `visible`, `disabled`, `enabled`, `checked`, `focused`, `contains` or `value`. For text and value checks provide `text` or `from`. Every expectation has a stable, unique ID.
- `audit` runs `accessibility`, `layout` or `hit-test` at the current state. Open dialogs deliberately before scanning. Use `wait` for an application-specific ready marker after asynchronous changes.

### Sign in with an isolated account

Use a test identity in the browser window opened by the following command. Replace the selector with one visible only after a successful sign-in on your environment.

```sh
node src/cli.ts login staging reader --ready '[data-testid="signed-in"]'
node src/cli.ts run "test staging for title validation" --account reader
```

The login helper saves target-origin web storage and cookies applicable to the target host. It discards the temporary browser and omits unrelated identity-provider origins. Refresh an existing alias with `--replace`. Do not put credentials in the command line. The helper does not persist session storage or support every sign-in mechanism.

Alternatively, place a Playwright storage state file in `accounts/` next to `workspace.json` and register its filename in the UI. Protect the file as a credential. Use `accountReady` on the environment to check that the authenticated page really appeared. For an account inspection a missing marker leaves a coverage gap. Interacting and submitting require a signed-in marker before execution. Automatic screenshots are off for authenticated runs.

## Permissions

In **Network permissions**, configure only the endpoints the test needs. The default blocks writes. A search form may need a read-only POST. An editor may need a draft save endpoint. Expand **Submissions that need approval** only for a final action such as submitting a sandbox form. **External submission origins** is for a handoff to another service. An ordinary test on one site can leave it blank.

Open **Environments → Permissions** or edit the named entry inside `environments` in the local workspace. From a report, use **Run options → Environment permissions** for a named site or **Save as environment** for a pasted URL. A blocked request appears with its method and path, without query parameters. Check that the task needs the request. The app lists those paths for reference and leaves new grants empty until you fill them in.

Saving changes leaves the prior evidence intact. Choose **Test with these settings** to start a new draft. To check a pasted address without saving anything, stay in **New test**.

| Setting | Meaning |
| --- | --- |
| `ready`, `accountReady` | Selectors for the ready page and the signed-in state. |
| `locale`, `timezone`, `widths` | Browser environment. Defaults are English (UK), UTC and 390 / 1280 CSS pixels. |
| `fixture`, `fixtures`, `accounts` | Default fixture, fixture map, and account aliases pointing to local state filenames. |
| `recipes` | Named browser journeys. Use a step list or a trusted module. |
| `resources` | Extra permitted origins for non-navigation GET and HEAD resources. Enter each trusted origin without a path. |
| `readPaths` | Verified read-only, same-origin POST endpoints such as SPA bootstrap and search. Applies to non-navigation requests in all modes. |
| `agentWritePaths` | Same-origin writes permitted for autonomous actions and their recorded regressions. Use reversible operations only. |
| `agentCommitPaths` | Additional same-origin POST paths for an authorized agent submission, including the return from a payment provider. These take precedence over broader read or agent write permissions. |
| `writePaths` | Same-origin request paths permitted for configured interactive or submitting journeys. An ending slash permits a path prefix. Otherwise the path must match exactly. |
| `commitOrigins` | Exact HTTPS origins for an explicitly authorized submission, without a trailing slash. Only use confirmed test providers. |
| `pauseRedirects` | Pause an unknown HTTPS main-frame redirect on a submitting run for up to 60 seconds. Review the exact host in the app or use `qa allow-origin RUN_ID ORIGIN`. Approval applies only to this run. |
| `screenshots`, `masks` | Opt into guest screenshots and add sensitive CSS selectors to mask. Password, email, card autocomplete and one-time code fields are masked by default. Agent submissions also mask text-entry fields. |
| `allowModels` | Allow the configured agent models and prefer them for unstructured tests on this named environment. `--no-agent` uses local checking. |
| `allowScripts` | Set to `false` to restrict agents to browser actions and shared files without Python or JavaScript execution. |

For path lists, `/search` matches only the exact path and `/catalog/` matches the whole subtree. In `readPaths`, `agentWritePaths` and `agentCommitPaths` the root path `/` is always literal. Use `--read-paths /bootstrap,/search` for one pasted URL. Check that a POST really is read-only before allowing it. Agents do not inherit `writePaths` from trusted journeys. An authorized agent submission can use the configured `commitOrigins` and separately approved redirects.

Use `inspect` for observation, `interact` for approved reversible actions and `commit` for a submission. A commit must be the only check at one viewport. It needs the web checkbox or the explicit CLI flag `--allow-commit`. Approval is never saved as part of a test. There are no automatic submission retries. A timeout or cancellation cannot undo an action that has already reached the server. See [Sandbox submissions](agent-runs.md#sandbox-submissions) for agent tests.

The browser policy provides limited filtering. Use separate network isolation for sensitive work. It disables service workers and WebSockets and checks intercepted requests, including subsequent HTTP redirect hops on the controlled page. Reads can have side effects. HTTP redirects, resource loading, trusted modules and backend actions can escape browser-level controls. Use a disposable tenant, restrict outbound traffic separately and stub real payments and messages.

## Agent roles

See [Agent runs](agent-runs.md) for model selection, live interaction, script isolation and review. For a formal autonomous specification, provide `target`, `goal` and `"usePi": true`. Omit `checks` and `assertions` to let the planner propose the work. A formal request with explicit checks bypasses autonomous planning.

## Trusted modules

For more complex observations, create a local `recipes/title.mjs` next to `workspace.json`. Register it with `"module": "title.mjs"` and `"required": ["after-blur"]` in place of `steps`. Set `effect`, `keywords` and `fixture` like the example above.

```js
export default async function ({ page, fixture, step, record, capture }) {
  step("Check the value on both sides of blur")
  const input = page.getByLabel("Title")
  await input.fill(fixture.title)
  const before = await input.inputValue()
  await input.press("Tab")
  const after = await input.inputValue()
  const stable = before === fixture.title && after === before
  record({
    id: "after-blur",
    title: "Title retained on blur",
    status: stable ? "pass" : "fail",
    expected: "The entered title remains unchanged.",
    actual: stable ? "The title was preserved." : "The title changed.",
    evidence: await capture({ mask: ["#title"] })
  })
}
```

The module receives a fresh Playwright page and the [Kit interface](../src/checks.ts). Call `record` for every required observation. Stopping early leaves a coverage gap. Only install modules you trust. They execute with your local Node privileges and can bypass browser-level limits. The web app and Pi cannot upload or generate executable modules.
