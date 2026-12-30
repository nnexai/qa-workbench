# Release suites

A release suite checks several deployed sites and up to four Android journeys in a single request. You get one report with separate evidence for each target. Use [a single deployment check](deployments.md) for one site.

## Build a suite in the app

1. Open **Apps** and choose **Build a release suite**.
2. Select up to 10 websites or APIs. The first selection is empty. Sites run in the order you select them.
3. Open the test list on a site to narrow it. **Every saved test, including later ones** includes tests saved after the selection. Turn it off to keep an exact list, even when you select every current test.
4. Select **Check the release ID** on each site that publishes one. If the IDs differ, a link below the field copies one value to every release check.
5. Select up to four Android journeys if the release includes an app. [Register them](android-driver.md) first. They run in the order you select them.
6. Choose **Review suite**. This does not contact a site or start the emulator.

Workbench remembers the selection in this tab when you open a site, a report or refresh the page. Use **Clear all** for a fresh selection or **Restore it** to go back. A link to a specific selection opens its own review first.

The review lists every target in order with its host, tests, accounts and gaps. It also points out two environments that share a host. If some tests on a site are blocked, a link narrows that site to the ready ones and shows the new scope. If a saved test or a host changes after the review, the run is refused until you refresh the preview.

**Run in background** starts the reviewed scope. **Download selection** saves it as `qa-suite.json`. **Load selection** opens such a file again, for example to enter the next release ID. Targets that are missing on this machine stay in the selection and are marked.

## Run it unattended

Edit [the example](../examples/release-suite.json) or use a downloaded file.

```sh
qa verify --file qa-suite.json --plan
qa verify --file qa-suite.json --expect STAMP --background
qa verify --result ID --wait --out suite.zip --include evidence
qa verify --audit suite.zip
```

Exit codes match every other verification. The preview exits 2 if any target has a gap.

```json
{
  "format": "qa.verify/v1",
  "title": "Release candidate 17",
  "deployments": [
    { "android": "timer" },
    {
      "environment": "storefront",
      "tests": ["sign-in-page", "checkout-page"],
      "release": { "source": "build", "path": "/build/id", "expected": "rc-17" },
      "waitSeconds": 120
    },
    { "environment": "orders-api" }
  ]
}
```

- Each entry names one `environment` or one `android` journey. A suite takes up to 10 environments and 4 journeys, and can consist of journeys alone. `tests`, `release` and `waitSeconds` belong to an environment and work as they do for [one deployment](deployments.md#check-the-deployed-release).
- An entry without `tests` covers every test saved for that environment, including tests saved after you wrote the file. List the tests to keep the scope fixed.
- A suite cannot repeat an environment or a journey. Projects and collections need [their own request](verification.md).
- Android journeys always run first, wherever they appear in the file. Journeys and sites each keep the order in the file.

## Check several Android journeys

Register each journey under its own name and list the names in the file, or give them to `--android`.

```sh
qa verify --android timer,backup,share --plan
qa verify --android timer,backup,share --expect STAMP --background
```

- Every journey gets a new emulator with its own installation and no data from the journey before it. A journey can take up to ten minutes, so four can take forty.
- Journeys for the same application ID must use the same APK. A pass could otherwise combine results from two builds. If the builds differ, those journeys are blocked and the reason names each version. Use [`qa android update`](android-updates.md) to move them together, or test each build in its own suite. Different apps can have different builds.
- Each journey has its own result, receipt, screenshots, history and comparison. Lost or changed evidence for one journey never affects another.
- An evidence ZIP holds 96 MiB. If the screenshots need more, the export is refused with their size and the results stay available. Export a summary, or split the journeys into two suites. The local report always shows every screenshot.

## Confirm every release around the whole suite

By default each release check covers only its own site. In a long suite, a site can move to another build after its turn, or serve the wrong one while the phone is using it. Select **Confirm every release before and after the whole suite** to close that gap, or add `releaseWindow` to the file. It needs at least one release check.

```json
{
  "format": "qa.verify/v1",
  "releaseWindow": true,
  "deployments": [
    { "android": "timer" },
    {
      "environment": "storefront",
      "release": { "source": "build", "path": "/build/id", "expected": "rc-17" },
      "waitSeconds": 300
    },
    {
      "environment": "orders-api",
      "release": { "source": "entry", "path": "/version", "expected": "rc-17" },
      "waitSeconds": 300
    }
  ]
}
```

1. Workbench reads every release ID together. No test, browser or emulator starts until all of them match in the same round. An earlier match does not count, because that site can change while another catches up.
2. Each `waitSeconds` starts with the suite. The wait ends as soon as one site without a match has no time left or returns an answer that cannot be retried. The usual limit of 600 seconds applies to the whole wait. A site without `waitSeconds` must match in every round.
3. Each site is still read just before and just after its own tests. These readings do not wait, so a change during the suite is reported and not hidden.
4. After the last target, every release ID is read once more. This reading is never retried.

If a release check cannot be planned, for example because its environment is missing, nothing is contacted. The review names it, and also names every site without a release check and any unchecked site that an Android journey reads.

The report has a **Suite-wide release check** section with both readings for each site. The same facts are in the JSON result under `releaseWindow`, the Markdown and HTML reports, the ZIP and the JUnit properties. The ZIP audit confirms that the readings surround every browser and API run. A repeat keeps the option and all expected IDs. Turning it on or off changes the preview stamp.

## Read the result

Targets run one at a time. A failure, a wrong release or a missing app does not stop the others. The suite passes only if every target passes.

| Situation | Result for that target | Other targets |
| --- | --- | --- |
| Android journey not registered or phone setup missing | Inconclusive, with the reason | Run |
| Journeys for one app use different APKs | Inconclusive for each of them, with the versions | Run |
| Environment or named test missing | Inconclusive, with the reason | Run |
| Different release before testing | Inconclusive. Its tests are listed as not run | Run |
| Different release after testing | Measurements kept, no pass | Run |
| Suite-wide check not confirmed before the suite | Inconclusive for every target. Nothing is tested | Not run |
| Suite-wide check not confirmed after the suite | Measurements kept, no pass. A failure stays a failure | An Android journey that read this site also loses its pass. All other targets keep their results. The suite does not pass |
| Saved tests changed before the target started | Inconclusive. Its tests are listed as not run | Run |
| A check fails | Fail | Run |
| You stop the suite | The active target is cancelled | Finished results stay. Later targets are cancelled without any request |

A stopped suite is reported as cancelled. Otherwise one failure makes the suite fail, even if another target is incomplete.

Each browser or API run must belong to the environment that reports it. Opening the report and auditing the ZIP both check this. If evidence for one target is lost, only that target loses its pass, and the suite is no longer ready.

## Follow a target over time

Each target links to its own [deployment history](release-history.md), which includes suites and single checks. After a repeat, use **Compare Android with previous run**, or the link on each journey if there are several, to [compare the journey's steps and screens](android-comparison.md#release-suites). Both views name the suite's result separately from the target's.

## Repeat after a fix

Use **Run again** on the report or `qa verify --repeat ID --plan`. A repeat measures every original target again, including the ones that were blocked. A site whose host or saved tests changed is blocked until you review a new suite. A new build of the same Android app can be repeated if its journey is unchanged. Move every journey for that app to the new build first.

A suite repeat keeps every expected release ID. `--release` works only when repeating a report for one environment. To test the next release, load the selection file, change the IDs and review it.

## Limits

- Without the suite-wide option, each release check covers its own site, just before and just after that site's tests. A deployment that changes later in the suite is not detected.
- With it, the release IDs are still readings at single moments. A change that is reverted between them, or different builds behind one address, can go unnoticed. Phone steps have no recorded times, so the ZIP audit cannot place them between the readings.
- A site without a release check can run any build at any time.
- An Android journey reaches the backend only through its registered guest endpoint or [staging policy](android-staging.md). Including a site in the suite grants no extra access. Review the suite, then use `--expect STAMP --allow-commit` if its staging journeys need approval. The choice applies to this start only. A repeat needs fresh approval.
- Only one browser run can be active in a workspace. A run started elsewhere while a suite is between targets can leave a site incomplete.
