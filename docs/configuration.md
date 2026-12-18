# Configure a test environment

Start with **Environments → Add environment**. Choose a URL you are authorized to test, an alias such as `staging`, viewport widths and an optional selector that only appears when the page is ready. The UI writes an entry to your local `workspace.json`. Run `node src/cli.ts doctor` to find it.

A bare URL always uses the anonymous inspection policy, even if it matches a configured environment. Select the alias to use the environment's permissions and fixtures. Use ordinary URLs without secrets, personal identifiers or signed parameters. Local reports retain the request.

## Checking visible content from a description

Use one or more quoted expectations, separated by commas or `and`. For example, `test sample for heading "New entry", textbox "Title" and button "Save"` checks three elements at each configured width. Supported roles are `button`, `heading`, `link`, `textbox`, `checkbox`, `combobox` and `tab`. Labels match accessible names exactly. Use `text "Ready to save"` for case-sensitive text on the rendered page.

Each assertion waits up to 2.5 seconds after the page readiness check. Configure a ready selector for slow applications. A quoted label is treated as data. For a sequence of actions use a journey. An unsupported quoted request falls back to diagnostics with a coverage gap when using local matching.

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

Paste this into **New test → JSON**, or put a file outside the checkout and pass it with `run --file`. Explicit check IDs control scope. Each simple assertion inspects the initial rendered page. For multi-step work, use a journey.

## Fixtures and journeys

From **Add data**, register a fixture called `draft` with a few string values.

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

Try `test staging for title validation`. Use `--fixture` or the fixture selector to substitute another data set. Alias names and fixture keys use lowercase letters, digits and hyphens, beginning with a letter. Keep secrets out of fixtures and descriptions.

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

Edit the named entry inside `environments` in the local workspace. Optional fields include the following.

| Setting | Meaning |
| --- | --- |
| `ready`, `accountReady` | Selectors for the ready page and the signed-in state. |
| `locale`, `timezone`, `widths` | Browser environment. Defaults are English (UK), UTC and 390 / 1280 CSS pixels. |
| `fixture`, `fixtures`, `accounts` | Default fixture, fixture map, and account aliases pointing to local state filenames. |
| `recipes` | Named browser journeys. Use a step list or a trusted module. |
| `resources` | Extra permitted origins for non-navigation GET and HEAD resources. |
| `writePaths` | Same-origin request paths permitted for interactive or submitting journeys. An ending slash permits a path prefix. Otherwise the path must match exactly. |
| `commitOrigins` | Exact HTTPS origins for an explicitly authorized submission, without a trailing slash. Only use confirmed test providers. |
| `pauseRedirects` | Pause an unknown HTTPS main-frame redirect on a submitting run for up to 60 seconds. Review the exact host in the app or use `qa allow-origin RUN_ID ORIGIN`. Approval applies only to this run. |
| `screenshots`, `masks` | Opt into guest screenshots and add sensitive CSS selectors to mask. Password and email inputs are masked by default. |
| `allowModels` | Permit explicitly requested Pi roles for this environment. |

Use `inspect` for observation, `interact` for approved reversible actions and `commit` for a submission. A commit must be the only check at one viewport. It needs the web checkbox or the explicit CLI flag `--allow-commit`. Approval is never saved as part of a test. There are no automatic submission retries. A timeout or cancellation cannot undo an action that has already reached the server.

The browser policy provides limited filtering. Use separate network isolation for sensitive work. It disables service workers and WebSockets and filters intercepted requests. Reads can have side effects. HTTP redirects, resource loading, trusted modules and backend actions can escape browser-level controls. Use a disposable tenant, restrict outbound traffic separately and stub real payments and messages.

## Pi roles

Install the Pi CLI separately and configure its provider locally. In **Models** choose a provider/model and thinking level per role. Leave unused roles blank. Enable model use for the environment and select **Use configured Pi roles** or pass `--pi`. The built-in examples support opt-in roles.

| Role | Scope |
| --- | --- |
| Planner | Receives the goal and available non-submitting check descriptions. Returns registered IDs and coverage gaps. |
| Executor | May select one additional read-only diagnostic at the first width. It cannot add actions or submit anything. |
| Reviewer | Receives check IDs, titles, widths, outcomes and gaps. Suggests verification work. |
| Reporter | Summarizes the same limited packet. It cannot change the measured verdict. |

Each role gets a separate ephemeral Pi process without tools, extensions, MCP, repository context or saved sessions. Explicit checks skip model planning. The executor is skipped for submitting runs. A bad planner result stops planning. Other role failures are logged and leave the measured checks intact. The runner does not include raw page contents, screenshots, account state or fixture records in model packets. Use neutral titles and goals because those fields can be sent to a provider.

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
