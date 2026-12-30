# Release suites

A release suite checks several deployed sites and one Android app in a single request. You get one report with separate evidence for each target. Use [a single deployment check](deployments.md) for one site.

## Build a suite in the app

1. Open **Runs → Test a deployment** and choose **build a release suite**.
2. Select up to 10 websites or APIs. Nothing is selected for you. Sites run in the order you select them.
3. Open the test list on a site to narrow it. The report covers only the tests you keep.
4. Select **Check the release ID** on each site that publishes one. **Use ID for every release check** copies one value to the others.
5. Choose an Android app if the release includes one. [Register its journey](android-driver.md) first.
6. Choose **Review suite**. This does not contact a site or start the emulator.

The review lists every target in order with its host, tests, accounts and gaps. It also points out two environments that share a host. **Use only the ready tests** narrows a site and shows the new scope. If a saved test or a host changes after the review, the run is refused until you refresh the preview.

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

- Each entry names one `environment` or one `android` journey. `tests`, `release` and `waitSeconds` belong to an environment and work as they do for [one deployment](deployments.md#check-the-deployed-release).
- An entry without `tests` covers every test saved for that environment, including tests saved after you wrote the file. List the tests to keep the scope fixed.
- A suite cannot repeat an environment or include a second Android app. Projects and collections need [their own request](verification.md).
- The Android journey always runs first, wherever it appears in the file. Sites keep the order in the file.

## Read the result

Targets run one at a time. A failure, a wrong release or a missing app does not stop the others. The suite passes only if every target passes.

| Situation | Result for that target | Other targets |
| --- | --- | --- |
| Android app not registered or phone setup missing | Inconclusive, with the reason | Run |
| Environment or named test missing | Inconclusive, with the reason | Run |
| Different release before testing | Inconclusive. Its tests are listed as not run | Run |
| Different release after testing | Measurements kept, no pass | Run |
| Saved tests changed before the target started | Inconclusive. Its tests are listed as not run | Run |
| A check fails | Fail | Run |
| You stop the suite | The active target is cancelled | Finished results stay. Later targets are cancelled without any request |

A stopped suite is reported as cancelled. Otherwise one failure makes the suite fail, even if another target is incomplete.

Each browser or API run must belong to the environment that reports it. Opening the report and auditing the ZIP both check this. If evidence for one target is lost, only that target loses its pass, and the suite is no longer ready.

## Repeat after a fix

Use **Repeat verification** on the report or `qa verify --repeat ID --plan`. A repeat measures every original target again, including the ones that were blocked. A site whose host or saved tests changed is blocked until you review a new suite. A new build of the same Android app can be repeated if its journey is unchanged.

A suite repeat keeps every expected release ID. `--release` works only when repeating a report for one environment. To test the next release, load the selection file, change the IDs and review it.

## Limits

- Each release check covers its own site, just before and just after that site's tests. A deployment that changes later in the suite is not detected.
- The phone is offline, so its journey cannot confirm that the app works with the sites in the suite.
- Only one browser run can be active in a workspace. A run started elsewhere while a suite is between targets can leave a site incomplete.
