# Narrow a regression to adjacent commits

Start from a [project comparison](projects.md) where the named suite passed on the reference and the same set of failures appeared twice on the candidate. Keep the comparison’s receipt and evidence available. In the failed check’s report, choose **Find the change** to preview the range, then **Narrow the range** to test intermediate revisions.

The CLI accepts the original comparison’s work ID. Use the same check and limit on both commands and replace `HASH` with the preview’s `stamp`.

```sh
qa work run PROJECT --checks CHECK --ref FAILING_COMMIT --against PASSING_COMMIT --summary
qa work isolate ID --check CHECK --limit 6 --plan
qa work isolate ID --check CHECK --limit 6 --expect HASH
```

Omit `--check` when only one check qualifies. The preview reads local Git history and verifies the evidence without running tests. The stamp binds the work, registered profile, test identities, first-parent path and limit. Running without `--plan` or `--expect` starts the search immediately.

## What the result means

Each probe runs the selected check on a temporary copy of a committed midpoint. A pass needs two matching clean runs. A failure must reproduce the original failing test identities twice. Workbench moves only the corresponding end of the range. A changed suite, skipped test, different failure, conflicting retry or missing proof stops the search. Check names shown in a report can be shortened. Comparisons use the complete reported identities.

| Status | Interpretation |
| --- | --- |
| `planned` | `distance` counts first-parent steps. `needed` is the maximum number of midpoints required if every measurement is conclusive. |
| `isolated` | The measured passing parent and failing child are adjacent. Review their diff and the linked evidence. |
| `limited` | The budget ran out with more than one step remaining. A new search with a larger limit measures the range again. |
| `inconclusive` | The evidence could not support a further step. Read `reason` and inspect the probe before drawing conclusions. |
| `cancelled` | The search stopped. Finished attempts remain in the local work history. |

The default limit is six midpoints, enough for up to 64 steps. Choose 1–16 for a local path of up to 65,536 steps. An adjacent comparison needs no probes. The CLI exits 0 for previews and isolated ranges, 130 for cancellation and 2 for other stops or invalid input.

The result identifies **one observed transition**. The failure might have appeared and been fixed earlier. A merge can be the failing child. The search follows its first parent and cannot identify the responsible change within a merged branch. Matching names also cannot establish that test logic stayed identical. Review both product and test changes.

## Evidence and limits

Use the `passing`, `failing` and `probes` links or run `qa work show ID` and `qa work verify ID` for their individual work IDs. Diagnostic work stays separate from ordinary project coverage, lessons and open requests. Reopening a report can reconstruct the latest retained search for that check from its verified probes. Repeated searches have distinct run IDs. Missing steps, changed evidence or a changed profile can prevent reconstruction.

The passing revision must be on the local first-parent history of the failing revision. There is no fetch or branch switch. A patch trial, calibration, exit-code-only check, unconfirmed failure or changed project registration needs a fresh named comparison. Let outstanding work on that project finish first. Older revisions still need compatible offline dependencies for the registered check.
