# Replay generated test inputs

A test can keep its normal random selection on the first run and use those same inputs when Workbench checks a failure, a reference revision or a proposed fix. This is opt-in per installed project check. Existing profiles keep their current behavior.

## Declare one input file

Add both fields to the trusted check definition in the [project profile](projects.md#bring-another-project). Keep any other required artifacts in the list.

```json
{
  "artifacts": ["worlds.json"],
  "replayArtifact": "worlds.json"
}
```

Only the installed profile can choose a replay file. Work orders cannot supply file paths, seeds, environment variables or mounts. Use a regular UTF-8 JSON file of at most 64 KiB with unique object keys. Keep it free of private data. It will be available to the other revision’s test code and included in evidence exports.

## Implement the fixture

1. With `QA_REPLAY_INPUT` absent, select fresh inputs. Record the values the tests actually use, including a stable identity for each parameterized case.
2. When present, read `QA_REPLAY_INPUT` as data. It points to a single read-only copy at `/bench/replay.json` in the isolated check. Validate the keys, ranges and scenario prerequisites on this revision before using an override. Stop if a case is missing, renamed, ambiguous or no longer possible.
3. On every attempt, write the observed inputs into `$QA_ARTIFACTS/worlds.json`, including on assertion failures. Sort keys consistently. Workbench compares the exact bytes, including whitespace. Keep timing and other variable diagnostics in separate files.

The [Onlink example](../examples/replay/onlink/README.md) pairs Node’s test reporter with a per-test setup hook. A fixture can use any runner that follows the same contract. The workbench keeps the project’s ordinary test report and never needs to interpret the contents of a world or seed.

## What reuses an input

| Operation | Input source |
|---|---|
| A new independent work order | Fresh selection by the candidate |
| Confirmation and reference | The candidate of that same work order |
| Retry, revised assignment or repeated verification | The previous linked candidate for the same check |
| Private trial of an existing result | The original candidate identified by the trial |
| Regression isolation | The candidate that exposed the regression |
| A deliberate fault in a verification challenge | The clean candidate for that check |

The project, installed profile and check must match. A newly assigned check that was outside the earlier scope can choose a fresh input. If a patch adds a check through changed-file rules, retrying that trial reuses the added check’s first assignment and keeps the original inputs for the other checks. An unfinished check, missing source or damaged manifest cannot silently choose again. A fresh standalone calibration chooses its own inputs and shares them across its attempts. Device checks do not support this mount.

Workbench verifies the retained source file before copying it. Other evidence and the original work directory stay outside the new sandbox. A changed, missing or invalid output blocks a positive comparison and confirmation. A measured test failure remains visible. A clean run using different inputs cannot settle an earlier failure in project history.

## Inspect the evidence

```sh
qa work show ID
qa work evidence ID --check network --name worlds.json --out worlds.json
qa work verify ID
qa work export ID --include evidence --out replay.zip
qa work verify --file replay.zip
```

A matching attempt records `replay.name`, `replay.sha256` and, when it reused an input, `replay.from` with the source work ID. Each completed work order retains its own output, so its evidence can still be checked after the source work is removed. Summary exports carry the recorded digests. Evidence exports also include the files for independent byte verification.

A matching digest establishes that the fixture reported the same inputs. Other conditions such as scheduling, clocks and network latency can still vary. Use trusted tests that measure what ran and check the behavior under test.
