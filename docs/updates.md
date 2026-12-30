# Check what changed across projects

Open **Local projects → Review updates** to inspect the proposed runs before queuing them. The same one-off sweep is available from the terminal.

```sh
qa work sweep --mode updates --plan --json
qa work sweep --mode updates --expect STAMP --json
```

Replace `STAMP` with the preview's `stamp`. If a revision, selected scope or outstanding review changes, refresh the preview. To limit the sweep, include the same `--project factory,timekeeper` on both commands. For an unattended foreground run, omit both `--plan` and `--expect`.

The sweep uses registered local Git refs and installed profiles. It never fetches commits or includes working-tree edits. No scheduled job is installed.

## Get a short handoff

```sh
qa work sweep --mode updates --plan --brief
qa work sweep --mode updates --brief
```

The first command previews the changes and prints a command with the reviewed selection and project filter. The second runs the current selection directly. Both keep the usual exit codes. A nonzero preview can identify a failure already on file. Fresh work for other projects can still proceed.

`--brief` returns Markdown. It puts holds and blockers first, lists reproduced examples and links to the receipts. A verified private trial includes the command to retrieve its exact patch. The request stays open until a committed fix is tested. For `--background` the handoff lists wait commands, with no claim about the eventual results.

The digest limits each section to eight entries and samples long lists. Omit `--brief` for full JSON. For automation, store that JSON and use the exit code. A second foreground sweep can start new work if the revision changed.

## What will run

Say the last verified revision was A. Commit B changes a multiplayer route. Commit C edits only the README. A first-parent check at C sees just the README. The updates sweep compares A with C, runs the defaults and adds checks selected by the installed route rules. A passing default run at B alone cannot shorten this range.

Each proposed project run lists its checks, time budget, candidate commit and any previous evidence in `anchor`. Inspect `changes.base` for the actual Git comparison, `changes.added` for extra checks selected by file rules, and `rechecks` for unresolved optional checks. Changed, removed or partly covered tests can require review even when every selected check passes.

An automatic project update starts with the normal 30-minute limit. For a large selection it reserves the sum of the check timeouts plus one repeat of the longest check, capped at four hours. The preview includes this limit in seconds. Checks stop as soon as they finish. Multiple failures can still leave too little time for every confirmation. Linked requests always retain their own budgets.

Open requests keep separate receipts. An eligible request moves to a newer descendant with its original assignments, checks, budget and pinned comparison. Its plan links to `previous` and shows the previous commit in `from`. A project pass cannot close a request with an uncovered criterion.

The sweep also remembers repaired requests. If a named failure reproduced in a clean run and the same tests later passed on a new commit, the next change rechecks that ticket even when file rules miss it. Each `repair` links the earlier failed receipt and test selection to the latest pass. If the ticket had no comparison, the first follow-up pins the last passing revision. A recurring failure reopens the original request. The narrower `--mode requests` only looks at currently open work.

For example, a billing bug may have a dedicated tax check that never runs in the default smoke suite. Once that check has caught a confirmed issue and verified the committed fix, a later break can reopen the billing ticket even after a green smoke run. This needs the retained evidence. A one-off failure, failed setup hook, unmeasured assignment, private patch or deliberate fault alone creates no ongoing recheck. An unavailable profile, changed test selection or conflicting evidence can still require review.

Each sweep reports these outcomes.

- `items` lists the work submitted. Foreground results include final measurements.
- `skipped` identifies scopes already measured on this commit.
- `held` links to unresolved measurements, including a coverage review that a green default board could hide. Repeating the sweep on the same commit does not rerun these checks.
- `blocked` gives reasons such as missing evidence, pending work, an assignment gap or unavailable Git history. Other eligible work can proceed.
- Foreground `status` and `remaining` show the current project state and open requests after the queue finishes. Check them even when the sweep submitted nothing. A zero exit means no outstanding failure, review or blocker in scope. `--background` acknowledges submission only.

## Where progress starts

The first sweep for an unmeasured profile uses the registered defaults and the current commit's first-parent diff. A true Git root has no parent, so its initial files are considered. A pre-existing ordinary measurement covering all defaults can establish a starting point for that profile. A first pass says nothing about revisions before that point.

- `origin: baseline` marks the first scope or recovery from an unsuccessful first measurement. Recovery keeps the original checks and parent range when available. After a measured failure at the Git root it can repeat all those checks plus changes since that root. The earlier measurement may have failed.
- `origin: range` uses a verified checkpoint. Progress advances through passing, intact project measurements that cover all defaults and start at the previous checkpoint. A trial patch, a diagnostic probe or a ticket cannot stand in for that project evidence. A challenged measurement needs the corresponding deliberate-fault evidence.

Workbench reconstructs these ranges from retained receipts. If an earlier report is damaged, restore its evidence or use `qa work retry ID --summary` to remeasure the pinned scope. If a surviving range identifies a missing start, measure the defaults there with `qa work run PROJECT --ref COMMIT`. Preview again before continuing. When no relevant history survives, the next baseline is limited to the initial scope described above.

Even a challenge of one optional check can reveal a missed fault. The sweep keeps that issue visible across ordinary passes. The same check must catch the missed control on the current line of development. If a product failure prevented a trial, the sweep can remeasure the repaired product first. The control still needs a fresh challenge. For an [empty challenge](verification.md#when-the-original-challenge-had-no-matching-controls), register a control for an original check and repeat the linked verification with `--add-controls`.

An unresolved whole-tree review at the initial revision requires an explicit decision before another whole-tree run. Inspect `qa work plan PROJECT --since :empty` first. Use `qa work run PROJECT --since :empty` only if that broader measurement is appropriate. A renamed test or a pass on a sibling branch cannot settle an earlier failure.

The file rules compare the two Git trees. They cannot see an edit fully reverted between them or prove an unmeasured requirement. Use [specific work orders](projects.md#use-a-ticket-or-agreement) for acceptance criteria and [other sweep modes](projects.md#work-across-projects) to rerun unchanged work deliberately.
