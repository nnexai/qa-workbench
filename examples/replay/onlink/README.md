# Replay eleven Onlink scenarios

This opt-in example keeps each browser test’s generated world through confirmation, comparison and linked work. It uses the project’s disposable preview, private loopback, two concurrent Node test workers and the normal Chrome controls. The default Onlink profile stays unchanged.

## Run locally

Use a trusted local Onlink V checkout, Node 22.18 or later in the 22.x series, Chrome, and the Linux [project runner](../../../docs/projects.md#isolation-and-limits). Run these commands from the Workbench checkout. Choose a separate registration ID so the existing profile stays available.

```sh
qa project add /path/to/onlink-v5 --id onlink-replay \
  --file examples/replay/onlink/project.json \
  --fixtures examples/replay/onlink
qa work run onlink-replay
qa work retry ID
qa work evidence ID --check network --name worlds.json --out worlds.json
```

Replace `ID` with the work ID printed by the initial run. To compare two locally available revisions, start with `qa work run onlink-replay --ref CANDIDATE --against REFERENCE`. For a private change to an existing result, use `qa work trial ID --patch fix.patch`. Registration freezes the fixture scripts along with the profile.

## Supported scope

| Test file | Selected cases |
|---|---|
| `test/network-next-door.e2e.mjs` | `knock-knock-320`, `knock-knock-390`, `knock-knock-1440` |
| `test/network-overdub.e2e.mjs` | `somebody-on-your-line-390`, `somebody-on-your-line-1440`, `nobody-home` |
| `test/network-extension.e2e.mjs` | `ring-for-a-stranger`, `ring-the-wheelhouse`, `ring-on-a-small-phone`, `find-the-phone-320`, `find-the-phone-1440` |

The [reporter](worlds.mjs) records the eleven native world diagnostics by file and test name. This works when several widths are declared on one line. The runner also preserves TAP on stdout. A first run selects worlds normally.

Onlink’s `ONLINK_WORLD` override bypasses its usual search predicate. On replay, the [setup hook](replay.mjs) first exercises the selected revision’s own `postsAreUp` predicate at the shared starting time. It then sets the override for that case and clears it afterward. Tests in each worker must run sequentially.

These assumptions were checked at `d6ad250`. Review the fixture if a scenario changes its world selector or start time. Scenarios with different predicates, independent SQLite world creation or separate searches need their own setup. A timeout can still be intermittent on a fixed world. For example, compare the state of the output tab in `ring-the-wheelhouse` before treating a missing button as a property of the generated town.

An existing six-case registration keeps its frozen fixtures. Register a separate copy to use the wider selection while retaining the ability to retry earlier results.

See [the replay contract](../../../docs/replay.md) for proof limits and how to interpret a comparison.
