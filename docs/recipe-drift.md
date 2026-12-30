# When a Node test command changes

Workbench saves a project's detected test command at registration. A later commit might add a required `posttest` step, remove a `pretest` hook or select different test files. The saved command could then skip work the project now requires.

Automatic Node, Vitest and npm registrations record a digest of each of the root `package.json` scripts named `pretest`, `test` and `posttest`. Planning checks the selected Git revision against those digests. A missing manifest, malformed test scripts or a changed script blocks execution before anything enters the queue. The reason names the affected side and script when available. `qa project doctor` checks the registered revision without running project commands.

To review a changed project, use its existing ID and checkout path. For example, for a checkout registered as `store` at `../store`, run

```sh
qa project doctor store
qa project inspect ../store --id store
```

Check the proposed command and any new npm hooks. If the new scope is intended, repeat the registration with the original options, including any `--ref` or runtime override.

```sh
qa project add ../store --id store --replace
qa verify store --plan
qa verify store
```

## Comparisons and local edits

Both revisions in a comparison must match the registration. `--tracked` and `--patch` check the actual patched tree and the unchanged base commit. Ordinary verification reads the selected commit and ignores uncommitted edits. If two revisions deliberately use different test scripts, use a reviewed custom profile with a check that measures both versions, or verify each separately. Old receipts remain available.

JSON formatting, package versions and unrelated scripts such as `lint` do not affect this check. Changes within the three script strings do. The check does not follow other scripts or programs invoked by those commands. Dependency checks still apply separately.

## Existing registrations

Older registrations did not record whether a command was detected or provided explicitly. Doctor may suggest a one-time review for a profile that resembles a detected Node command. To enable the check on a previously detected profile, inspect and register it again as above. Explicit `--file` profiles and built-in project recipes keep their own command contracts.
