# Give the tester a skill

An environment is the application and its permissions. A skill describes how to work with it. Data supplies optional values. A request describes what to verify.

For example, consider an editor where the newest draft in each section changes during the day. Save one environment for the editor. Ask “Can I preview the latest draft in Culture without publishing it?” Tomorrow, run it again or ask about Science. The person writing the request never needs to collect a fresh link.

## Start with an explanation

Open **Workspace → Environment setup → Test setup → Skills → Add skill**.

| Field | Example |
| --- | --- |
| Name | Preview a draft |
| When to use it | When a request needs an unpublished item or a preview. |
| How it works | Open Library, filter by Drafts and choose the requested section. Sort by last edit. Preview opens in a side panel. Leave publication status unchanged. |

Choose **Save skill**. You can now write an ordinary requirement. Give each skill a narrow description so a test about keyboard navigation can ignore the draft workflow. Explanations can be edited in the browser. The description and instructions may be sent to a model. Keep credentials, private links and values out of them.

For the CLI, put `title`, `description` and `instructions` in a JSON object and run these commands from the project directory.

```sh
node src/cli.ts skill add staging preview-draft --file guidance.json
node src/cli.ts skill list staging --json
node src/cli.ts plan "test staging for a preview of the latest Culture draft" --agent
```

The planner sees eligible skill descriptions. It can read a skill with `qa_skill`, select it and supply arguments. **Preview plan** shows the selection. Guidance is passed to the executor. The browser still has to measure the requested outcome. Turning off **Allow optional data and skills for this test** excludes skills. A pasted URL or entry smoke test uses no skill.

## Add repeatable setup when it saves time

A trusted workspace owner can install a small local package under `skills/` next to `workspace.json`. Find the workspace with `node src/cli.ts doctor`. A package can be enabled in several environments. Keep it outside the checkout.

```text
skills/
  current-draft/
    SKILL.md
    workbench.json
    scripts/
      prepare.mjs
```

A folder containing just `SKILL.md` provides guidance. Its name must match the front matter. The remaining files add setup code.

```md
---
name: current-draft
description: Find the latest unpublished item when a test asks to preview a section's current draft.
---

Use the requested section. Verify the preview in the editor and check that
the draft is still unpublished. Stop if the editor asks to publish.
```

Here is a `workbench.json` for an example editor that offers a read-only lookup.

```json
{
  "kind": "live",
  "inputs": { "section": "The section requested by the user" },
  "required": ["section"],
  "fields": ["draft-title"]
}
```

The local `scripts/prepare.mjs` supplies the current destination and the expected title to the browser. Adapt this example to the documented interface of your test app.

```js
export default async function prepare({ args, context, target }) {
  const lookup = new URL("/drafts/latest", target)
  lookup.searchParams.set("section", args.section)
  const response = await context.request.get(lookup.href, {
    maxRedirects: 0,
    timeout: 8000
  })
  if (!response.ok()) {
    return { blocked: "dependency", summary: "The draft list did not load." }
  }
  const item = await response.json()
  if (typeof item?.title !== "string" || !item.title || typeof item.slug !== "string" || !/^[a-z0-9-]+$/.test(item.slug)) {
    return { blocked: "input", summary: "Choose a section with a previewable draft." }
  }
  return {
    open: new URL("/preview/" + item.slug, target).href,
    values: { "draft-title": item.title },
    summary: "Found a draft for the requested section."
  }
}
```

Review the code before enabling it. An installed module runs as local Node code with your operating system privileges. Browser permissions applied to the application under test do **not** sandbox the module. Use a known, read-only source, bound the time spent there and validate all arguments and responses. The UI accepts instructions only. Neither a website nor a planner can install code.

```sh
node src/cli.ts skill enable staging current-draft
node src/cli.ts skill list staging --json
node src/cli.ts skill disable staging current-draft
```

## Explain a difference between environments

Open **Test setup → Skills** and select the pencil beside an installed skill. Review its instructions and add a short note for this environment. For example, “The staging editor only has drafts for Culture. If the requested section is empty, report the missing data.” The planner sees the note when it reads the skill. The executor receives it when the skill is selected. Other environments using the same package keep their own instructions.

The CLI can read the instructions and replace the note. Use a plain text file, or an empty file to clear it.

```sh
node src/cli.ts skill show staging current-draft
node src/cli.ts skill note staging current-draft --file note.txt
```

Keep the note free of secrets. It cannot change permissions or add code. Saving a change requires a fresh preview for tests using the skill. Disconnecting the package from an environment also removes its note.

## Control inputs and decide what to repeat

- **Public arguments** come from the request. The manifest lists input names and descriptions. `required` names mandatory inputs. Omit optional ones. Arguments are saved with the test.
- **Field references** let one skill use different private values. Add the input name to `references`. Set the corresponding argument to an available data field name. The script sees the name in `args` and the value in `references` under that input. Restricted entries must be included explicitly. You can switch which record a skill uses without changing the environment or the code.
- **Fixed inputs** are for shared configuration. List the names of whole environment entries in `data`. The script receives those entries as `data[entryName][fieldName]`. Include only what the helper needs. The script receives no saved account session.
- **Outputs** are strings keyed by the names listed in `fields`. Return exactly those names in `values`. Each must be distinct from other outputs and test fields. Use a key in `from` for a fresh comparison or form input. For example, a `price` checkpoint with `from` compares the displayed amount and currency against a named reference. A plain `price` checkpoint captures a baseline.
- **Location** is optional. Only one selected helper can return `open`. Use a full HTTP or HTTPS address on the configured origin without credentials, authentication parameters or a fragment. A skill landing page can differ from the usual home screen. The sign-in check still applies.
- **Lifetime** is one setup per run with a fresh guest browser context per helper. Widths share the same prepared inputs. The helper also receives `now`, `locale`, `timezone` and an abort `signal`. The time budget is 60 seconds each. A manifest can set `locale` for the lookup browser separately.
- **Privacy** applies to inputs and outputs. The runner keeps prepared values and addresses out of the saved request and disables screenshots for executable setup. Write a short public `summary` that is safe for the model and the report. Never log private values. Inspect results before sharing them externally.

For an explicit selection, include this property in a [request](agent-runs.md). The same option works for a local check or a recording. Ordinary agent requests can omit it.

```json
{
  "skills": [{ "name": "current-draft", "args": { "section": "Culture" } }]
}
```

A saved test retains its skill names and arguments. Setup runs again on every replay. A live lookup can return a different item, so prefer a saved agent plan or comparisons bound to fields. Replaying a recording repeats its literal expectations. A change to a selected skill requires reviewing the plan again.

Use `node src/cli.ts collection preview ID --json` to check a collection without calling a model, opening the site or running setup. Each test is marked `ready`, `agent` (needs model calls), `separate` (requires individual submission approval), `review` or `unavailable`. For a changed skill, inspect the current instructions and `node src/cli.ts plan --case NAME --json`. After review, `node src/cli.ts plan --case NAME --save NAME --json` updates the saved plan. A recording keeps its existing actions. To explore a different workflow, start a new agent run.

## Test a web view with a simulated host

Choose `live` for a current lookup, `supplied` when adapting existing data and `simulated` for a stand-in. Only a simulated package can load an optional `scripts/init.js` before the application starts. It runs in the top-level page at the configured origin. Use it to supply the narrow part of a host API the web view needs.

Keep internal identifiers and codes in the `host` object returned by `prepare.mjs` (up to 20 named strings). Only this skill’s initialization script receives that object. The runner keeps its keys out of the comparison fields. Put a verified reference such as the expected document title in `values` when a check needs it. The host script does not receive those fields.

For example, a viewer needs the selected document ID. A reader wants to see its title. Declare `"fields": ["expected-title"]` and `"blockers": {"signature": "The host cannot start the signing service."}` in the manifest. After looking up the document, return this result from `prepare.mjs`.

```js
return {
  host: { document: item.id },
  values: { "expected-title": item.title },
  summary: "Selected the requested document."
}
```

In `scripts/init.js`, supply only the host response. Let the web view fetch and display the document. To see whether the page actually asks for the selection, add `"signals": {"selection": "The page requested the selected document."}` to the manifest and call `observe` inside the method.

```js
window.previewHost = {
  currentDocument() {
    observe("selection")
    return host.document
  },
  startSigning: () => block("signature")
}
```

`observe(key)` records the first occurrence of a declared interaction per check and width. The **Skills used** section and agent export show only the labels supplied by the owner. Unknown signals are ignored. Keep labels public. Do not pass arguments or returned data as signal names. Workbench samples at page startup and browser action boundaries, so an immediate redirect can erase an interaction before it is read. An interaction shows use of the simulated host. It cannot satisfy a test requirement.

`block(key)` reports a missing capability with the owner's declared message. Workbench checks for it during page startup and between browser actions. If the page asks for an unavailable feature after a click, earlier evidence is kept and dependent checks stop. A local recipe using the page directly should call `await kit.settle()` after interactions and before recording evidence. A script error or unknown blocker key produces a generic setup blocker.

Never invent authentication, identity verification or a successful server response. A simulated test cannot submit transactions. Results describe only what happened with those inputs. The real host remains unverified.

On a new request, the planner can propose a stand-in. Workbench pauses before starting that test. Review the proposed inputs and select **Allow simulated setup for this test** to continue with the same plan. If a necessary skill needs restricted data, Workbench can direct you to **Test setup** to choose what to include. The planner receives only the name, description and kind of a skill waiting for data.

The CLI reports `pendingSimulation` on a proposed plan. Use `--allow-simulation` with a new request or set `"allowSimulation": true` in the input to approve the setup in advance. Use `"allowSimulation": false` to exclude stand-ins. Turning off optional environment data excludes all skills. A saved regression based on an approved simulated run retains its simulation settings.

### When a web view asks the host to sign in

Use an ordinary [test account](configuration.md#use-a-short-lived-sign-in) for the application. Some web views switch sign-in methods as soon as they detect a host. An account menu in the regular site only proves that the regular site signed in.

Keep any supported handoff inside the reviewed, site-specific package. Limit it to the intended page and the current test account. Keep credentials and session material out of arguments, environment data, prepared values, host payloads, labels and logs. If a valid session is unavailable, call `block` with a declared reason. An independent check should confirm that the embedded site actually recognizes the account.

When a skill opens a page directly, Workbench checks the configured signed-in indicator on that page before testing with the selected account. A successful sign-in during setup and a reply from the host can both appear alongside **Setup incomplete**. Check whether the page accepted the sign-in and whether the indicator is visible in the embedded layout. Workbench leaves the requested behavior unverified until it can confirm the account.

For a flow that starts on a signed-in screen, a local journey can visit the embedded view after verifying that screen. Register observers before opening the view and compare the selected data in memory. Report what changed, such as a removed item still appearing in a request. If another operation later fails, record it separately. Only repeat a read when the scenario calls for it and the earlier attempt did not submit anything.

## Read the result

**Skills used** shows the kind, preparation time and outcome. Preparation never counts toward acceptance coverage. A helper can return `{ "blocked": "input", "summary": "Choose a section with an existing draft." }`. Workbench then stops before opening a fallback page. Use `input` for missing data, `setup` for missing capabilities, `dependency` for unavailable services and `workbench` for a runner limitation. See [agent exports](agent-exports.md) for the machine-readable result.
