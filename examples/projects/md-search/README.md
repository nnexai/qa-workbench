# md-search

Use Linux with bubblewrap, Node 22.18+, Bun and an existing hoisted install for the committed v1 text `bun.lock`. The workbench compares the single project's dependency declarations and installed package names and versions. This check cannot authenticate unpacked package contents. Run from the workbench.

```sh
export QA_WORKBENCH_HOME="$(mktemp -d)"
node src/cli.ts project add ../md-search
node src/cli.ts work run md-search --summary
```

**corpus** launches the project’s real CLI in fresh processes. Two sources share a filename. The check verifies that an ignored copy stays out of the index and an exact match outranks a partial match. It checks paths, passage lines and filters, reindexes unchanged files, then edits, moves and removes one file. It also reads SQLite independently after each index. `corpus.json` records the queries, hits, indexed paths, chunk paths and embedding counts.

The corpus, config, home and database are disposable. A loopback server inside the isolated network maps three station names to fixed vectors. This exercises retrieval and index maintenance without evaluating a trained model, downloads or hosted services.

For a negative control on `53d0d7f`, a disposable patch returned an empty deletion list from `src/indexer/change-detector.ts`. After the move the check failed twice on the stale `docs:handoff.md` row alongside `docs:dispatch.md`. The unmodified reference passed and the workbench classified the patch as a regression.

## Check the native test suite

```sh
qa verify md-search --affected --challenge --plan
qa verify md-search --checks corpus,types,native --challenge --out search.zip
qa verify --audit search.zip
```

**types** runs the installed TypeScript compiler. **native** runs the 37 explicitly listed Bun test files against disposable state. It covers the command line, chunking, links, search, refinement with a mocked response, storage, incremental indexing and related utilities. The actual model and GPU suites in `src/embedding/local.test.ts` and `src/reranker/local.test.ts` are outside the selection. Model opt-ins stay off and the test environment has only private loopback.

Bun writes a JUnit report. The profile keeps it as `bun-test.txt` and saves counts in `native.json`. The reader checks the file list, minimum results per file, nested assertion and outcome totals, and Bun’s exit status. It emits TAP for the Workbench parser. A truncated report or a process error without reported failures cannot pass.

With Bun 1.3.14 on revision `53d0d7f`, the 789 examples produced 787 distinct results. Two parameterized pairs have duplicate names and line numbers. Each pair gets one result for the whole group. Either failure fails the group, a skip prevents a pass, and an incomplete pair is invalid. No individual argument is credited. Other duplicate names require investigation.

The named `native/terms` case rejects a mixed response containing a string and an invalid search term. The `mixed-terms` control deliberately accepts a single valid element as enough. Both modified copies must fail that test alone, and the original must pass it. The separate `keep-deleted-files` control exercises the end-to-end corpus.

When adding a suite, inspect its offline requirements first. Update the command’s literal file minimums, the profile minimum and the selected files in `changes.json` together. The route and report tests check that they agree.
