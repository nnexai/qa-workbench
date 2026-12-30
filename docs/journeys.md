# Build a web journey

A journey repeats what a visitor does on a deployed site and checks what they see. You build it from the words on the page. No code, selectors or model calls.

## Your first journey

1. Open **Apps**, choose a website and select **Add test → Build a journey**.
2. Say what the journey proves, such as "Visitors can find a product by name". Choose a phone size, a desktop size or both.
3. Select **Read the page**. Workbench opens the site and lists the buttons, fields and headings it finds. **Click**, **Fill** or **Check** adds a step for that name. You can also start from an example or type the names yourself.
4. Select **Try steps and read page** to run the steps so far. Each step shows whether it worked, and the list updates to the screen you reached.
5. Select **Preview journey** to review every step in plain words. Then choose **Save and run**, **Save test** or **Run once without saving**.

A saved journey joins the other tests for that site. It runs from **Run checks**, a [release job](deployments.md#release-job) or the CLI.

**Read the page** and **Try steps** visit the site under the same limits as a run. They keep no report. Building, previewing and saving send no traffic to the site.

## Steps

| Action | Notes |
| --- | --- |
| Click | A button, link, tab, menu item, checkbox, radio button, switch, list option or exact text |
| Fill a field | Use the label or the placeholder. Leave the text blank to clear the field |
| Choose from a dropdown | For a standard dropdown. For a custom one, click it, then click the option |
| Press a key | Goes to the control with focus. Use **Move focus to a control** first |
| Point at something | For menus that open on hover |
| Reload the page, Go back | Keeps the same browser session |

| Check | Notes |
| --- | --- |
| Text is shown, Text is not shown | Looks at all visible text and ignores case |
| State of a control or heading | Shown, enabled, checked, selected, expanded or focused, depending on the type |
| Field contains a value | Exact match. Leave blank to require an empty field |
| Dropdown shows an option | The visible option, not its internal value |
| Page fits the screen | No sideways scrolling |
| No accessibility violations | An axe scan of the current screen |

Names must match the page exactly, including capitals. If a name appears more than once, set **Which match** under **More options**. A check waits up to 5 seconds for its result.

## Make the evidence count

A journey needs a check of something the page must show, and a check after its last action. Without them, a blank page or a dead button could pass.

- **Also true before the actions above it** means a check held before the steps ran. Pick something that only appears afterwards.
- **A misspelled name would also pass** appears on a check that something is gone. Check that it is shown first.
- Checking a value you just typed only confirms the typing. Check how the page responds.

## Results

| Result | Meaning |
| --- | --- |
| Passed | Every check held at every chosen size |
| Failed | The page was measured and a check did not hold |
| Review | The checks held or need judgment, and something else needs a look, such as an unnamed button. A deployment check is not ready while this remains |
| Inconclusive | A step could not run, or the site needed a blocked request. This never counts as a pass |

## Correct a journey after a failure

Open the run and select **Edit journey at step N**, or choose **Edit** beside the test in the deployment list. **What the run found** names each step that failed or stopped, the screen size and the reason. The same result and its screenshot appear beside the step. Step numbers count the steps in the editor. A report counts each key press on its own, so its number can be higher.

1. Decide what is wrong. If the site is broken, keep the check and fix the site.
2. Select **Try steps and read page**. Workbench reads the page at the size that failed. If the steps work now without a change, run the journey again before you edit it.
3. Correct the step.
   - If an action stopped because its control was renamed, **On the page now** lists up to three similar controls. Nothing changes until you choose one.
   - If something new is in the way, such as a cookie banner, add its step from the list. New steps go before the step that stopped. You can also select **+** on any step to add one before it.
   - If a check failed, you see the closest wording on the page. Workbench never offers to replace a check, because the page may be wrong. Type the new expectation yourself.
4. Select **Preview journey**. The review shows what each changed step was, and lists removed steps and screen sizes. **This changes what the test expects** appears if you changed, moved or removed a check, or dropped a screen size.

**Undo change** restores a step that failed or stopped to what the run used. The run's result never changes.

An update replaces the saved steps. Earlier runs stay in **Results**. Change the test name to keep both versions.

Edits are kept in this browser tab as you type. If someone else saves the test, choose **Keep my steps and compare** or **Use the saved version**. Preview your changes against the newer version before you update it. After a reload, **Open your draft** restores your earlier steps. If the browser cannot store a draft, copy your edits before leaving the tab.

Unsaved steps stay in the browser tab until you save or discard them. They survive a failed run. A one-off run started from a saved test leads back to that test in the same tab.

## Limits

- Journeys stay on the chosen site. The page can load data. It can only send changes to addresses already allowed under **Permissions**.
- A journey stops before controls that pay, order, send, delete, subscribe or sign out. This also applies to the live control when the test runs.
- Password, code and payment fields are off limits. Use made-up values, because saved tests and reports keep them. Email addresses must use a reserved domain such as `example.com`.
- Analytics, fonts and images from other hosts are blocked until you allow them. **Review requests** shows what the page asked for. Runs stay inconclusive while requests are blocked.
- Phone and desktop change the window size. They do not emulate a touch screen or another browser. Both sizes run the same steps, so build one journey per size if the menus differ.
- Controls inside embedded frames, controls without a name, file uploads, downloads and drag gestures are not available.
- Saved sign-ins for the site appear under **Visit as**. The builder never asks for a password. Screenshots are off for signed-in tests.
- Up to 40 steps. Tests recorded by an agent open in **Review**, because this editor cannot show their guards.
