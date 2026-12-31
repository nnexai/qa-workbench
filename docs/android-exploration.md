# Discover and replay a route in an Android app

Give Workbench a trusted, signed standalone APK and the **native screen you expect at the end**. It looks for a short route on a private emulator. You can also start from a registered offline or staging build. The original journey stays unchanged. A pass comes only from a separate run of the saved steps on a fresh phone.

## From Apps

[Set up the emulator](android-native.md) once, start Workbench with `npm run android` and open the printed address. Choose the APK and **First test → Find a route**. For staging, attach the policy and choose an existing environment. Confirm that you trust this APK and select **Choose a goal**. For a registered build, open its journey and choose **Find a route**.

1. Choose one exact line of native text or an Android resource ID to reach. Use a new journey name. For staging, put the button labels you permit on separate lines. You can suggest a direction with a hint.
2. An offline search verifies its route on a fresh phone by default. Clear **Verify the route on a fresh phone** to only save it. Staging searches only save.
3. Choose **Review search**. Check the build, goal, action limit and whether the route will be replayed. For staging, check each site, the allowed actions and the cleanup. If the search may change data, approve it just for this attempt.
4. Choose **Find and verify**, or **Find and save** if you left out the replay. Stay on the page. Stopping a search asks Workbench to stop the phone and finish any necessary cleanup. If the connection breaks, check the app list, **Results** and outstanding cleanups before starting again.
5. After **Find and verify**, the report of the replay opens by itself. After **Find and save**, choose **Review saved journey**, inspect the steps and choose **Run journey**. Each run that may change staging data needs its own review and approval.

Finding a route is never a pass. **Find and verify** starts an ordinary verification of the saved steps on another offline phone. Its report can pass, fail or be stopped like any other. The review covers the replay, so a save-only review cannot start one. Workbench replays only the exact build, steps and emulator type that it reviewed and saved. If the saved journey was replaced or the replay could not start, the dialog says **Route saved, not verified**. Your route is kept. Open it, review its steps and run it from there.

If the dialog says **No route saved**, there is no new journey and no replay started. Choose **Change search** to adjust the goal, hint or action limit. Workbench never repeats a search or replay by itself.

### Let a model choose the controls

Browser searches select controls locally without a model by default. If local selection cannot find an offline route, tick **Let a model choose the controls** before you choose **Review search**. Use this for trusted apps with synthetic data only.

**Set it up once.** The `pi` command must work in the terminal that starts Workbench. Use a provider you signed in to with Pi or one that the host's operator configured for it. Then open **Workspace → Model settings** and enter an **Execution** model or a **Runner default** as `PROVIDER/NAME`. The Execution model is used if both are set. The browser cannot name a model, and Workbench never falls back to Pi’s own default here.

- **What is sent.** The model provider gets the goal, the hint, up to 18 control labels or IDs at a time and the earlier choices through [Pi](agent-runs.md). Labels can show app data. Workbench sends no APK, screenshots or saved sign-ins. The provider can charge for the calls.
- **What the model can do.** It can only pick an offered control, go Back or stop. The replay uses the saved steps without a model. Staging and guest apps cannot use this option.
- **What you approve.** The review names the exact model and sends nothing. Approve sharing before you can start. Each approval covers one start within 15 minutes, even if that start is refused or finds no route. If the configured model changes before the start, review the search again.
- **If it fails.** Workbench says so and never switches to local selection by itself. Review the search again with the option off to search locally.

### New APKs

For a new APK the browser sends the file for inspection and again at the start of the search. Workbench checks the digest both times and keeps a copy only when it can save a confirmed route.

## Find a route on staging

Try this with [Quiet Hours](../examples/android/hybrid/README.md#run-it). Start its server, build the sample and register its environment. You can skip the `qa android add` step. In the same shell from the Workbench checkout, define this command.

```sh
find_desk() {
  qa android explore --apk "$sample/hybrid.apk" --agent \
    --environment quiet-hours --staging examples/android/hybrid/policy.json \
    --visible "Reservation confirmed" --save-as desk-route \
    --may-tap "Reserve this desk,Browse spaces,Allow and continue,Sign in to reserve" "$@"
}
find_desk --plan
```

The preview inspects the APK without launching the app. The labels can be in any order. Review them, the APK digest, network permissions, expected state and cleanup. Replace `SEARCH_STAMP` with that preview’s stamp.

```sh
find_desk --expect SEARCH_STAMP --allow-commit
```

A successful search returns `saved`. It taps **Browse spaces**, **Sign in to reserve**, **Allow and continue** and **Reserve this desk**, then checks the native confirmation. The staging policy also requires the backend to confirm one reservation and then confirm release. Search records no screenshots. Inspect the returned steps, then request a new plan for the replay.

```sh
qa verify --android desk-route --plan
qa verify --android desk-route --expect RUN_STAMP --allow-commit --background
qa verify --result ID --wait --out desk-proof.zip --include evidence
qa verify --audit desk-proof.zip
```

Use the new preview’s stamp for `RUN_STAMP` and the job ID for `ID`. Replay uses the saved actions and the policy’s screenshot setting. These commands also run [locally on Apple Silicon](android-native.md). For a separate Linux host, see the [remote runner commands](android-remote.md#find-a-route-without-a-journey-file).

For an existing staging build, use `qa android explore NAME --agent` with the same goal, labels and review options. Omit `--apk`, `--environment` and `--staging` to use the registered build and policy. Omit `--allow-commit` when the preview requires no change approval.

- Supply 1–12 distinct, exact, single-line labels with up to 64 characters each. Use a single space between words. The command line separates labels with commas. Use the browser for labels containing commas.
- Give permission only for actions you intend the sandbox app to take. **Each label may be tapped once, in any order**, including a sign-in or submission. The explorer can tap native controls and identifiable buttons with stable IDs on [approved WebView pages](android-webview.md). It cannot go Back, type, scroll, use other apps, approve system permissions or call a model on staging.
- Discovery and replay each wait up to 30 seconds for a staging screen. The final goal must be native. For a WebView-only result or exact intermediate checks, supply a [scripted journey](android-staging.md).
- A missing required request, backend mismatch or unconfirmed cleanup prevents a save. See [cleanup recovery](android-staging.md#read-the-result-and-recover-cleanup) if test data might remain. Each approval covers one search or one verification.

## Offline discovery

In the terminal, `--save-as` on an offline APK saves a route and automatically verifies it on another fresh emulator, like **Find and verify** in the browser. Staging routes never replay automatically.

### Try it with the parcel sample

The build script needs `JAVA_HOME` and, for an SDK outside the default folder, `ANDROID_HOME`. [Find the paths of tools that Workbench installed](android-native.md#use-your-own-tools-or-ci). On a Mac, export `QA_ANDROID_BACKEND=macos-hvf` and add `--native` to the end of the build command. Run these commands from a Workbench checkout.

```sh
qa android doctor
sample=$(mktemp -d)
bash examples/android/list/build.sh "$sample/parcels.apk"
qa android explore --apk "$sample/parcels.apk" --agent \
  --visible "Opened Parcel 02" --max-steps 3 --save-as second-parcel
```

The explorer should choose **Parcel 02** from the list. The saved test taps that row and checks that the detail screen says **Opened Parcel 02**. Open the returned link in **Results** for the step evidence. Run it again with `qa verify --android second-parcel`. Replays use the stored actions, so they need no agent or model.

You can also start from an existing offline registration. Workbench uses that build from its opening screen. The original journey stays unchanged.

```sh
qa android explore second-parcel --agent --hint "Open the form" \
  --visible "Form not sent" --save-as open-form
```

### Choose how much to automate

- Use `--visible` with one exact line of text, or `--visible-id` with an Android resource name. Choose a result specific to the task. The explorer cannot replace your assertion with an easier one.
- Use `--hint` to suggest controls along the way. It changes how controls are ranked. The default local selector looks for words shared with the hint or expected result.
- `--max-steps` limits the number of taps and Back actions to 1–12, with 6 by default. The final assertion is separate. Use `--title` to name the proposed journey.
- Leave out `--save-as` to see a proposal without registering or replaying it. Use a new name to save a route. Existing names are never overwritten.
- The optional `--model PROVIDER/NAME` uses Pi and sends [the same data as the web app](#let-a-model-choose-the-controls). There is no separate approval step, so adding the option is your consent. Omit it for local selection without a model.

Use only synthetic apps and data. A button or list item can itself contain private information. The explorer filters potentially sensitive actions, but it cannot know what every tap does. In offline mode the emulator has no staging or guest access. Offline discovery cannot sign in, type, grant permissions, scroll to a distant item or control another app. Use a [reviewed journey](android-driver.md) for precise gestures and a [staging journey](android-staging.md) for a backend or WebView.

## Interpret the result

| Status | Meaning |
| --- | --- |
| `proposed` | The explorer reached your goal. Nothing has been saved or independently verified. |
| `saved` | The browser or staging search stored a route. This is not a pass. After **Find and verify**, read the report of its replay. Otherwise review and run the journey separately. |
| `replayed` | The new journey was saved. Read its `verdict` and report. A failure during replay remains a failure. |
| `inconclusive` | The explorer couldn't confirm a route. Nothing was saved. Try a more specific hint or write the steps yourself. |
| `cancelled` | Discovery stopped before saving. |

If a replay is interrupted after saving, the new journey remains available. Check `qa android list` and the run history before starting another run.
