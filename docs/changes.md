# Check a change

From a registered Git project, use `qa verify --affected`. This runs the usual checks, adds relevant checks from the installed profile and flags changed tests the commands will miss. A request still needs explicit evidence for each acceptance criterion. No rule installs dependencies, edits the checkout or makes an assignment for you.

```sh
qa verify factory --affected --plan
qa verify --all --affected --background
qa verify timekeeper --since HEAD~5 --out recent.zip
qa verify family-week-planner --patch proposed.patch
qa verify onlink-v5 --ref origin/main --against origin/main~1 --affected
qa verify qa-workbench --since :empty --plan
```

**Local projects → Combined reports → Add checks for changed files** gives the same preview. Open a result to inspect selected files and the reasons for any additional checks. Review the omissions and the actual test failures before accepting the work. On the command line a preview returns 3 for a change that needs review and 2 for missing assignments or a blocked target. `qa work plan` returns the underlying plan directly.

## What changes are included?

| Request | Selection | Extra execution |
|---|---|---|
| `--affected` | Changes since the first parent of the tested commit. A root commit includes its tree. | None |
| `--since REF` | Endpoint difference from a local commit, branch or tag | None |
| `--since :empty` | Every tracked file in the selected tree, useful for inspecting discovery | None |
| `--against REF --affected` | Changes since that reference | Same selected checks at the reference |
| `--tracked` or `--patch FILE` | Difference between the private patched tree and its base | Same checks at the unmodified commit |

Plain patch trials include change selection automatically when the installed profile has rules. If you limit the scope with checks or criteria, add `--affected` to widen it. Untracked files stay out of `--tracked`. File selection never opts into a separate Android device check. Use `--checks notifications` explicitly on an Android-enabled Timekeeper profile.

Specify `affected: true` or `since: "HEAD~5"` in a project entry in a [verification request](verification.md) or a [work order](projects.md). For multiple projects, the command-line base resolves separately in each checkout. An explicit `since` wins for file selection if you also execute a comparison. The preview includes resolved commit IDs and a stamp. Pass `--expect STAMP` to reject a changed plan. Repeats and linked revisions preserve the original comparison range and all previously selected checks, even after the branch advances.

## Read the result

- **Selected in full** means an installed check declares that test file as part of its command. The runner must still complete and prove its result. Named tests, skips, runner problems and changed evidence are checked separately.
- **Partial** means a filter selects only some cases. **Outside** means none of the chosen commands declares the file. **Removed** includes both deletions and the old path of a rename. Each holds a passing result for review.
- A missing prerequisite, an undeclared mapping or an area the profile flags for human attention also requires review. A failed test remains a failure. A setup or evidence problem stays inconclusive.
- Counts include every changed path once per comparison. The report lists up to eight examples per group. Test totals count observations in the candidate commands. A focused check and a wider suite can execute the same test. Confirmations and references are counted separately.

A passing result describes the selected checks. A path rule cannot tell whether a test is well designed or whether the change needs an entirely new test. For a known risk, [try a deliberate fault](projects.md#check-that-the-tests-can-catch-faults). For a specific expectation, attach acceptance criteria.

## Add selection rules

Use the built-in [examples](../examples/projects) as a starting point. Each bundled `changes.json` becomes the `changes` field of the registered profile. For a custom profile, declare it inline alongside `checks` and `defaults`.

```json
{
  "tests": ["test/**/*.test.ts"],
  "suites": [
    { "check": "smoke", "tests": ["test/sign-in.test.ts"] },
    {
      "check": "storage",
      "tests": ["test/storage/*.test.ts"],
      "when": ["src/database/**/*.ts", "migrations/*.sql"],
      "requires": ["test/storage/bootstrap.ts"]
    },
    { "check": "short", "partial": ["test/browser.test.ts"] }
  ],
  "attention": [
    { "when": ["native/**"], "reason": "Verify this change on the device." }
  ]
}
```

Use repository-relative, case-sensitive paths. A single `*` matches within one component and `**` matches directories. Use separate entries for alternatives. Check IDs must exist in the installed profile. A changed test can add a check when none of the original choices selects that file in full. A `when` match can add a complementary journey even if a unit test already covers the path. `requires` lists exact files which must exist in the candidate before Workbench adds the check. Only preinstalled checks can run.

Install the reviewed profile with `qa project add PATH --file profile.json`. Already installed profiles keep their original definitions until replaced. Check `qa project show ID` before replacing one. New mappings change the profile fingerprint, so an earlier pass cannot certify the new setup.

Selection reads local Git objects and fails closed on a missing parent, invalid UTF-8, unsafe filenames, more than 4,096 changed files or a diff listing above 2 MiB. It neither fetches objects nor reads the contents of untracked files.
