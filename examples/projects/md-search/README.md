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
