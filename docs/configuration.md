# Configure a test environment

To check one address, start with [Test a URL](test-a-url.md). It creates the site for you. To set up a site yourself, open **Workspace → Environment setup → Add environment**. Choose a URL you are authorized to test, an alias such as `staging`, viewport widths and an optional selector that only appears when the page is ready. The UI writes an entry to your local `workspace.json`. Run `node src/cli.ts doctor` to find it.

A pasted URL always starts anonymously, even if it matches a configured environment. With a requirement and a configured model, the app selects agent interaction for a new URL. You can uncheck it before planning. From the CLI use `run --agent` for this option. Select the alias to use the environment's permissions and fixtures. Use ordinary URLs without secrets, personal identifiers or signed parameters. Local reports retain the request.

### First visit without setup

In **Tests → Test a requirement**, paste a URL or type `localhost:4300`. Use **Run smoke test** to check the opening page in a guest session without invoking Pi. **Preview plan** lets you review the pages and widths first. Use **Screen size and options** to adjust viewport widths. For an agent test with a description, open **Test data for this run** to use a person, vehicle or bookable item without setting up an environment. Test a feature by adding a description or loading a file. You can paste an entire command such as `test staging for keyboard navigation` into either empty field.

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

Paste this into **Test a requirement → JSON**, or put a file outside the checkout and pass it with `run --file`. Explicit check IDs control scope. Each simple assertion inspects the initial rendered page. For multi-step work, choose an agent goal or a journey.

## Test data, accounts, skills and journeys

Start with a URL or an environment and describe the behavior you want to test. No test data is required. An environment gives a site a short name and holds its permissions, optional information and saved sign-ins. A journey is an optional sequence of browser actions and checks.

### Give tests useful context

Choose **Test setup → Add data** in **Environment setup** or while writing a test. Your draft stays open. Use the same form for any site.

| Field | What it does |
| --- | --- |
| **Name** | Describes the entry, such as “Known search term”. |
| **Value** | Supplies text the browser can enter, choose or check by reference. Leave it empty to save just a note. |
| **Note for agents** | Explains when the information helps, such as “This term has results in both languages.” Agents can read this text. |
| **Only for tests I choose** | Keeps the entry out of other tests. Select it in **Test setup** to include it. Including it turns off screenshots. |

Agent tests can use ordinary entries when relevant. An entry does not add a requirement or grant permission. Turn off **Allow optional data for this test** to leave ordinary entries out. A result lists the saved values the browser referenced by name. Reading a note alone does not count as a browser reference.

Names and notes can appear in model requests. Workbench stores reusable values locally in `workspace.json`. Use fictional data. Keep passwords, real payment details and personal information out of names, notes, descriptions and values. The runner resolves values locally, but the site can repeat inputs in visible page content, model observations or screenshots. Use **Add account** to [sign in on the site](#sign-in-with-an-isolated-account).

For a single agent test, open **Test data for this run → Enter values**. Or use **Choose data for this run** for a flat JSON file. This also works with a pasted URL. Changing sites clears the draft data. The CLI equivalent is `--data FILE`. One-run values override matching saved fields. The runner keeps the inputs in memory and disables screenshots, saving and automatic replay.

### Change or remove saved details

In **Test setup**, choose **Edit** beside a saved entry. Leave a saved value blank to keep it. Use the remove button beside a value to clear it. **Remove saved data** shows how many saved tests and journeys may be affected before you confirm. Previous results and saved tests stay in place. Update any affected tests before running them again.

To update an account, choose it under **Sign in as**, then open **Manage sign-in**. Choose **Refresh sign-in** for a browser session or **Replace credentials** for a stored login. **Forget sign-in** removes Workbench’s local session or credential unless another account uses it. Shared files and installed helpers stay on disk. Your account on the site is unchanged.

### Manage data from the CLI

Pass a JSON string or a flat object of text fields via `--file`. A note can stand alone. Use `--restricted` to require explicit selection.

```sh
printf '%s\n' '"Field notes"' | node src/cli.ts data add staging search --label "Known search term" --file -
node src/cli.ts data add staging languages --note "Some pages are available in two languages."
printf '%s\n' '{"title":"Field notes"}' | node src/cli.ts data add staging draft --file - --restricted
node src/cli.ts data list staging
node src/cli.ts plan "test staging for search by title and clearing the search" --agent
```

The API and CLI call a reusable entry a `fixture`. Pass `--fixture draft` to offer a restricted entry explicitly, or `--fixture first,second` for a group. Selected entries need distinct field names. Use `--no-environment-data` to omit optional entries. The equivalent JSON fields are `"fixture": ["draft"]` and `"environmentData": false`. Field and entry IDs use lowercase letters, digits and hyphens and start with a letter. Use `--replace` to replace an entry. The CLI lists names, notes and field IDs without values.

Preview removal with `node src/cli.ts data remove staging draft` or `node src/cli.ts account forget staging reader`. Check the impact, then repeat the command with `--confirm REVISION` using the revision from the preview. If the setup changes, preview it again.

### Explain a workflow

Use **Test setup → Skills → Add skill** to describe when a workflow applies and how to navigate it. Keep values in environment data. A [local skill package](skills.md) can look up a fresh item, resolve selected data or set up an embedded browser view. The runner records what was prepared separately from the evidence that the feature worked.

### Import a journey

This example uses the `draft` entry with its `title` field from the commands above. Under **Test setup → Advanced tools → Import a journey from JSON**, create `edit-title`. The optional `instructions` array supplies plain-language reproduction steps for reports and external agents. Adapt selectors and expectations to your test application. This example checks the initial disabled control, fills a title, moves focus and checks the resulting value and action. The configured title is compared in memory.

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

Try `test staging for title validation`. Use `--fixture` or **Test setup** to substitute another data set. Alias names and fixture keys use lowercase letters, digits and hyphens, beginning with a letter. Keep secrets out of fixtures and descriptions.

- `wait` waits for a visible selector. `click` activates one control. `fill` reads its value from a named fixture field. `press` supports Tab, Shift+Tab, Enter, Escape, Space, ArrowUp and ArrowDown.
- `expect` checks `visible`, `disabled`, `enabled`, `checked`, `focused`, `contains` or `value`. For text and value checks provide `text` or `from`. Every expectation has a stable, unique ID.
- `audit` runs `accessibility`, `layout` or `hit-test` at the current state. Open dialogs deliberately before scanning. Use `wait` for an application-specific ready marker after asynchronous changes.

### Sign in with an isolated account

Choose **Test setup → Add account** and give the account a display name. If the site has a [sign-in helper](#use-a-short-lived-sign-in), choose **Save a browser session** for manual sign-in. Choose **Open sign-in window**. Chrome opens on the computer running Workbench, even when you start from a phone. Sign in directly on the site with a test identity. Return to Workbench with the window open and choose **Verify and save** within five minutes.

Workbench reopens the starting page in a fresh browser. It looks for a sign-out link or text such as “My bookings” that you supply. The same text must be absent in a new guest session. Use text visible at the test widths. If the site requires a menu to reveal its sign-out link, choose another visible label. When the session expires, select the account and choose **Refresh sign-in**.

For the CLI, replace the selector with one visible only after a successful sign-in.

```sh
node src/cli.ts login staging reader --ready '[data-testid="signed-in"]'
node src/cli.ts run "test staging for title validation" --account reader
```

The login helper saves target-origin web storage and cookies applicable to the target host. It discards the temporary browser and omits unrelated identity-provider origins. Refresh an existing alias with `--replace`. Do not put credentials in the command line. The helper does not persist session storage or support every sign-in mechanism.

Treat each file in `accounts/` next to `workspace.json` as a credential. The browser checks the saved confirmation text or the CLI selector before interacting. Screenshots are off for authenticated runs.

## Permissions

In **Network permissions**, configure only the endpoints the test needs. The default blocks writes. A search form may need a read-only POST. An editor may need a draft save endpoint. Expand **Submissions that need approval** only for a final action such as submitting a sandbox form. **External submission origins** is for a handoff to another service. An ordinary test on one site can leave it blank.

Open **Environment setup → Permissions** or edit the named entry inside `environments` in the local workspace. From a report, use **Run options → Environment permissions** for a named site or **Save as environment** for a pasted URL. A blocked request appears with its method and path, without query parameters. Check that the task needs the request. The app lists those paths for reference and leaves new grants empty until you fill them in.

Saving changes leaves the prior evidence intact. Choose **Test with these settings** to start a new draft. To check a pasted address without saving anything, stay in **Test a requirement**.

| Setting | Meaning |
| --- | --- |
| `ready`, `accountReady` | Selectors for the ready page and the signed-in state. [Repair a stale ready selector](deployments.md#repair-a-stale-ready-selector) from the deployment page. |
| `locale`, `timezone`, `widths` | Browser environment. Defaults are English (UK), UTC and 390 / 1280 CSS pixels. |
| `fixture`, `fixtures`, `dataInfo` | Journey default, reusable field values, names, notes and access settings. |
| `skills` | Optional guidance or reviewed local packages available in this environment. |
| `accounts`, `accountInfo` | Local session or script filenames, display names, and verification text or an opaque reference to the computer’s credential store. |
| `signInHelper` | Owner-installed module in `accounts/` for adding logins to an HTTPS or loopback site. Also set `accountReady`. |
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

### Use a short-lived sign-in

Install a local sign-in helper once for the site, in the `accounts/` directory beside `workspace.json`. Set `"signInHelper": "reader.mjs"` and `"accountReady": "#signed-in"` in the environment. Adapt the example to the site's real login form. For a separate identity provider, verify its exact origin and sign-in page before entering either field.

```js
// accounts/reader.mjs
export const origin = "https://staging.example.org"
export default async function ({ page, url, credentials }) {
  await page.goto(url)
  if (new URL(page.url()).origin !== origin) throw new Error("Unexpected site")
  await page.getByLabel("Username").fill(credentials.username)
  if (new URL(page.url()).origin !== origin) throw new Error("Unexpected site")
  await page.getByLabel("Password").fill(credentials.password)
  await page.getByRole("button", { name: "Sign in" }).click()
  await page.locator("#signed-in").waitFor()
}
```

Choose **Test setup → Add account → Sign in before each test**. Enter a separate display name and test credentials. Workbench checks the signed-in marker in a new browser and confirms it is absent for a guest before saving. Choose the account on the tests that need it. Guest tests never call the helper.

From the CLI, pipe an object containing just `username` and `password` from your secret manager into `node src/cli.ts account credentials staging reader --file -`. Use `--label` for a public display name, `--replace` to update an automatic sign-in and `--account reader` to use it. Keep credentials out of arguments and shell history.

The login is stored with [the optional keyring binding](https://github.com/Brooooooklyn/keyring-node) on the computer running Workbench. Linux requires an unlocked Secret Service. There is no plaintext fallback. The workspace holds an opaque reference. Moving workspaces to another computer, changing the site address or editing the helper may require replacing credentials and reviewing affected saved tests. Keep helper dependencies trusted too. If a local module already manages sign-in itself, set `"accounts": {"reader": "reader.mjs"}` and `accountReady` directly. Such a module receives no credentials from Workbench.

The runner opens an isolated sign-in window before each test browser, including live planning. The module must return on the configured origin within 45 seconds. Workbench checks the signed-in marker, copies only that site's storage and applicable cookies into a fresh browser context, checks the marker again and discards the temporary state. It does not retry an interrupted purchase. Plan a fresh run if a session expires during a long test.

Only install modules you trust. Like local journeys, they run with your Node privileges. Keep credentials in a local secret store, verify the site before entering anything, and avoid logging sensitive data. The module filename, code and session data stay out of agent inputs. The UI can disconnect a scripted sign-in and leaves the file on disk.
