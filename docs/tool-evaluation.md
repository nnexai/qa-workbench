# Tool evaluation

A feature test can fail on behavior while an audit of the opening page looks healthy. To check that distinction, we tried a small local reading list in two versions. Both had the same controls. In one version a banner shifted the page, starring an article took longer, the favorite disappeared on reload and a detail dialog could trap keyboard users. The other version fixed those problems.

The numbers below describe a local experiment on Chromium. They are useful for choosing where to collect evidence. They are neither benchmarks for other sites nor field measurements.

## In the runner

| Tool | What we observed | Where it fits |
| --- | --- | --- |
| Playwright | A new document load exposed the lost favorite. Returning to the entry route alone could leave the original document alive. | Browser actions and recorded replays. Use the reload action for persistence checks. |
| axe-core | Scanning a rendered dialog surfaces accessible name problems that cannot be observed while it is closed. | Run it in the state of interest. Check actual keyboard behavior as well. |
| web-vitals | Cumulative layout shift measured 0.201 on the moving page and zero on the stable one. The final interaction metric could arrive after a short test had already ended. | Collect layout shift and largest contentful paint in an isolated browser context. Report the slowest observed event separately. |
| Pixelmatch | Repeated captures of each version matched. Between versions, 69,593 of 312,000 pixels differed. A single comparison of decoded images took about 16 ms. | Compare existing screenshots on demand, in a worker for the web app. Never fail a test on a pixel count alone. |
| Bombadil | The bundled editor exposes a bounded set of actions and an invariant for exploration. | Use the configured property check where those actions and that invariant make sense. A site with unknown state changes needs its own action scope. |

The smoke test opens a single guest document per width. The keyboard sample runs after the passive checks to avoid moving the page before the layout sample. The check has a short loading window, so late changes may go unobserved. Set a readiness marker on a named environment for slower pages.

Browser timing signals trigger review if layout shift exceeds 0.1, the largest content takes over four seconds to appear or an observed response takes over 500 ms. A brief foreground sample cannot estimate the experience of a population of users. The slowest observed event is not Interaction to Next Paint. Missing readings do not establish that the page was fast.

The screenshot comparison uses a pixel sensitivity of 0.1 and excludes detected anti-aliasing. It never stretches mismatched images to force a comparison. The pixel count excludes duplicate uses of a pair of images in the same comparison. A moved overlay, date or changing label may explain much of an apparent difference. Check the original images before reporting a regression.

## Verifying timing and files

[Chrome DevTools Protocol](https://raw.githubusercontent.com/ChromeDevTools/devtools-protocol/master/pdl/domains/Fetch.pdl) via [Playwright CDP sessions](https://playwright.dev/docs/api/class-cdpsession) let the runner delay one real response until a newer response has finished. The regression fixture first passes sequential requests, then reveals a stale render when the replies are reordered. The same browser integration can observe a file-producing click, including a locally generated blob, without requesting the file twice. [csv-parse](https://csv.js.org/parse/api/sync/) handles quoted fields, embedded newlines and malformed CSV in the same bounded parser used by file and HTTP checks.

## Tools tried separately

- **Lighthouse** produced a useful loading audit in roughly 3.1 to 4.4 seconds per initial navigation on the local fixture. Both opening pages scored 100 for accessibility, including the one with the broken dialog. Auditing the opening page could not settle whether Escape worked after an interaction. A deeper performance investigation can run a separate audit.
- **tabbable** predicted the same tab stops observed with actual keyboard navigation in this fixture. The browser still has to exercise focus visibility, dismissal and focus return, so we kept the direct keystrokes.
- **Guidepup Virtual Screen Reader** produced a readable list of headings, landmarks and control names in about 37 to 50 ms. Its simulated transcript did not demonstrate how an installed screen reader behaves. For a real assistive technology requirement, retain the distinction between automated observations and direct device testing.

## Repeating a calibration with the built-in editor

Run these commands in a disposable workspace. The sample intentionally has a control overlap. The control page fixes it.

```sh
export QA_WORKBENCH_HOME="$(mktemp -d)"
node src/cli.ts smoke sample --widths 390 --json > "$QA_WORKBENCH_HOME/sample.json"
node src/cli.ts smoke control --widths 390 --json > "$QA_WORKBENCH_HOME/control.json"
node src/cli.ts list
```

A review exit from the sample is expected. Use the two listed IDs in `compare BEFORE AFTER --visual`. Repeating the control page gives a useful check on local rendering noise. For a behavioral calibration, `node src/cli.ts demo` exercises known passing and failing cases.
