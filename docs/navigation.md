# Find your way around

The header follows the order of the work. Choose what to check in **Apps**, read what happened in **Results** and reuse a check from **Tests**.

| Place | Use it to | Pages |
| --- | --- | --- |
| **Apps** | Choose, build or start a check | Sites, APIs, Android apps, **Test a URL**, test builders, release suites, page readiness, stability plans |
| **Results** | Read a check that is running or finished | Reports, single runs, plans in progress, deployment history, phone comparisons, stability results |
| **Tests** | Find a reusable check across apps | **Saved tests** and **Collections** |
| **Workspace** | Set things up less often | **Local projects**, **Environment setup** and **Model settings** |

**Apps** is always the home page. With Git projects and no website, it links to **Local projects**.

## Start from words

To check a requirement for a known site, open it in **Apps** and choose **Add test → New web test**. For a first check, **New web test** is already visible. To start from a blank form, open **Tests → Test a requirement**. Preview the plan and use **Save as test** to keep it. In a collection, **Test a requirement here** adds the run to that collection.

## Find a saved test

**Saved tests** groups tests by app. Each row shows what a rerun uses (a browser, an API request or a model) and its latest result. **Earlier setup** means the environment changed after that result, so review the plan before running it. **Expectation withdrawn** means the test checked the wrong thing, so edit a copy.

Choose **Preview** to run one test again. Choose its name to read the whole requirement, copy it, add it to a collection or delete it. **Run together** opens the app with the listed tests selected. Nothing runs until you choose **Run checks**.

## A typical week

1. Open Workbench, pick the app and run its checks.
2. Open the result and follow a failure to its evidence.
3. Find a useful check under **Tests** and copy it for another app.
4. Open **Workspace** when a sign-in, permission or model needs a change.

Setup sits behind one menu because it is rare. The three tabs stay visible at every screen width, so a phone needs no hidden navigation.

## Keyboard

**Workspace** opens with Enter, Space or an arrow key. Tab and the arrow keys move through its links. Escape closes it and returns the focus to the button.

## What moved

| Before | Now |
| --- | --- |
| Runs | **Results** |
| Runs → Test a deployment | **Apps** |
| Saved tests, Collections | **Tests** |
| Projects | **Workspace → Local projects** |
| Environments | **Workspace → Environment setup** |
| Models | **Workspace → Model settings** |
| New test | **Tests → Test a requirement** |
| New test here, in a collection | **Test a requirement here** |

Every earlier address still opens the same page. `#apps` is new and `#runs/deployment` opens the same page. The bare address opens Apps, even if it used to open Runs or Projects. Bookmark `#projects` to start there. An unknown address opens Apps. Commands, saved data and report links from the CLI are unchanged.

`web/routes.ts` maps each address to its place in the header. Add new pages there and to the list in `test/navigation.test.ts`.
