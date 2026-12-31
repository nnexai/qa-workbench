# Test a signed Android APK

Start with a trusted, standalone APK and something its opening screen should show. Workbench tests the built app through Android’s accessibility tree on a disposable phone. You need no JSON, checkout, Gradle or signing key.

[Set up the local emulator](android-native.md) first. To choose the APK in a browser, go to [Add an app in the web app](#add-an-app-in-the-web-app). If you know the result but need a route to it, [find a route on an offline or staging build](android-exploration.md). For sign-in, a backend or a WebView, see [staging journeys](android-staging.md).

In a terminal on a Mac, first run `export QA_ANDROID_BACKEND=macos-hvf`. This allows the SDK tools to run directly under your account. From a checkout, use `node src/cli.ts` in place of `qa`.

```sh
qa android doctor
qa android add timer --apk /path/to/timer.apk --visible "Start timer"
qa verify --android timer --plan
qa verify --android timer --expect STAMP
```

Replace `STAMP` with the `stamp` from the preview. `add` reads the package from the APK, keeps a private copy and registers one check. It starts no phone and returns the next commands. The check passes only if the app shows your text. A successful launch is not enough, and Workbench never picks the text for you.

If the app never reaches its first screen, check the first step of the report. On the first launch Workbench can distinguish an Android crash, an unresponsive app, low memory and a foreground window without readable controls. These all leave the check **inconclusive**. Workbench keeps raw Android messages out of reports and model calls.

A Flutter APK can install successfully even when it contains a helper library for the emulator but lacks the matching Flutter engine. After a launch crash, Workbench checks the names of the packaged libraries. If it names `libflutter.so`, use a universal Flutter APK or one that includes the engine for the reported architecture. Recheck the new build against the same journey. [Move saved journeys together](android-updates.md) if several share the APK.

- Enter one full line as shown in the app, including capital letters. “Start” does not match “Start timer”. An accessibility description also works for a button with only an icon.
- Choose something that appears only when the app is ready. An app name on a splash screen can appear too early.
- If the text changes between runs, use a resource name instead, such as `--visible-id start_button`. Leave out the package and `:id/`.
- Add `--title "Ready to start"` to name the check in Apps and reports.
- Write `--visible=-5` if the text starts with a hyphen.

If the text was wrong, repeat the command with `--replace` and the correct text. This replaces a one-step check only. A longer journey is never discarded this way.

## Add an app in the web app

Start Workbench from the checkout with Android and APK uploads on. Both stay on until you stop the server.

```sh
npm run android
```

If you start the server another way, uploads are off by default. Set `QA_WORKBENCH_APK_IMPORT=1` for `qa ui` or `npm start` to turn them on. No other value does. A Mac also needs `QA_ANDROID_BACKEND=macos-hvf`.

Turn uploads on only where everyone who can open the web app is trusted to add builds to the host. Workbench has no separate role for this. If it runs on another computer, [open it through an SSH tunnel](android-remote.md#use-the-web-app). Do not expose it to the network.

1. Open the printed address, or **Apps → Add an Android app**. For a first app, open **Choose an APK**.
2. Choose the APK. Under **First test**, select **Check the opening screen** and enter one full line or a resource ID. If you have steps already, choose **Use a journey file** and attach the JSON. For a [staging journey](android-staging.md), attach the policy under **Staging file** and pick the existing environment.
3. Check the short name. Confirm that you trust the build, then choose **Review app**.
4. Compare the package, version, size, SHA-256 and steps with what you expect. Check any staging routes and cleanup.
5. For an offline app, choose **Save and run**. Stay on the page until the report opens. **Save app** keeps the app without starting a phone. A staging app can only be saved here. Review and approve its run on the page that opens.

**Save and run** starts one run on a fresh offline phone and never repeats it by itself. The report passes only if every step does. For an opening check, that means the app showed your line or ID.

| After **Save and run** you see | What to do |
| --- | --- |
| An error on the form | Nothing was saved. Correct it and review again. |
| **App saved, not verified** | The app is saved but no run was confirmed. Choose **Review saved check** and run it there. |
| **Result unknown** | Workbench did not answer. Look in **Results** and in the app list before trying again, because the check may be running. |
| A failed or inconclusive report | Read the first step that did not pass. Correct the check or the app, then start a new run. |

- Journey files can be up to 64 KiB, and staging files up to 96 KiB before validation. Only attach files with synthetic test data. Review shows your steps, including text to enter.
- The APK goes to the computer running Workbench. **Review app** and **Save app** start no phone and run no app code. Screenshots from later runs stay with the reports.
- The SDK reads the manifest and verifies the signature. On Linux this happens in a private sandbox without network access. On a Mac the tools run as your account. An intact signature does not prove who made the app.
- The review keeps no file. Saving sends the APK again and inspects it again. If the bytes, name or check differ from the review, nothing is saved.
- One APK of at most 160 MiB is accepted at a time. The file must arrive within five minutes. Cancelled and refused files are removed. If the server is killed during an upload, the next start with uploads on removes the partial file.
- For a later release, [move the journeys to the new APK](android-updates.md#in-the-web-app) with uploads on.
- The web app cannot change one journey of a shared build alone, remove a registration, connect a JSON endpoint, or read a path or address on the host. Use the CLI for those.

## Cover more of the app

If you have a goal and need Workbench to work out the steps, choose [**Find a route**](android-exploration.md) under **First test** or in a saved journey. The search has its own review. The verdict comes from a separate run of the saved route, which **Find and verify** starts for you on an offline build.

The opening check covers the first screen only. To add taps, input and further checks without JSON, open the app in the web app and choose **New journey for this app**. The [journey editor](android-journey-editor.md) can copy the first check into a new journey and leaves the original unchanged. It supports offline apps.

You can also supply your own steps in a file.

```sh
qa android add timekeeper --apk /path/to/timekeeper.apk --journey examples/android/timekeeper.json
```

The [Timekeeper journey](../examples/android/timekeeper.json) creates a synthetic project, starts a timer and checks it after a cold launch. It stops the timer and looks for the saved project. Use `qa android add timekeeper --apk /path/to/new.apk --replace` to check a different build with the same steps. When several journeys share that build, [update them together](android-updates.md).

## Write a journey

After registration, open **Apps → Android apps** to inspect the APK, follow a live journey, stop it, or review the captured images. An app with several journeys has one page. It shows each journey's latest result for the exact APK and steps registered now, and separates builds. Select up to four journeys on one build and choose the **Review** button below them to run them in a single report. These results are shown as recorded. Open a report to check its evidence again. For an unattended job use `qa verify --android timer --background` and collect its ID with `qa verify --result ID --wait --out phone.zip --include evidence`. The ZIP contains the APK identity, steps and screenshots. It excludes the APK and the input file. Screen images can still contain everything the app displayed.

Use `qa verify --repeat ID --plan` after replacing the APK to preview the new digest for the same journey. Then [compare the two runs](android-comparison.md) to find the first changed step. A changed journey needs a new review. Earlier reports retain their original evidence after replacement. To remove an app, run `qa android remove timer` and confirm with its revision. Remove a specific report and its private phone screenshots with `qa verify --remove ID`.

```json
{
  "title": "Keep a note after restarting",
  "package": "org.example.notes",
  "steps": [
    { "action": "visible", "label": "New note" },
    { "action": "tap", "id": "note_title" },
    { "action": "type", "text": "Test note 17" },
    { "action": "tap", "label": "Save" },
    { "action": "visible", "label": "Test note 17" },
    { "action": "relaunch" },
    { "action": "visible", "label": "Test note 17", "title": "The saved note survived a restart" }
  ]
}
```

The example above needs an app with the corresponding package and controls. Use `qa android --schema` for the input format. Each journey has 1–24 steps and must end with a `visible` or `webVisible` assertion. An optional `title` names any step in results. Use **synthetic data only**. Text and labels may appear in saved plans, screenshots and reports.

| Action | Behavior |
| --- | --- |
| `visible` | Wait for a visible control in the foreground app. A label matches one complete, case-sensitive line of text or accessibility description after trimming. An ID is the app’s resource name alone, for example `note_title`. Supply exactly one of `label` and `id`. |
| `tap` | Wait for a unique, enabled match with the same selector rules. Tap the center of the control and check the outcome in a following step. |
| `webVisible`, `webTap` | Check or tap an HTML element by ID on an exact page of the app’s [debuggable WebView](android-webview.md). These steps need a [staging policy](android-staging.md). |
| `scroll` | Scroll `down` or `up` until exactly one match is visible. It never taps. See [Reach something further down](#reach-something-further-down). |
| `type` | Enter `text` in the focused, editable, non-password field. Start with an empty field. Workbench checks the resulting value. Use 1–64 ASCII letters, digits, spaces, dots, hyphens, underscores or @ signs, starting with a letter or digit. |
| `back` | Press Android Back while the app is in front. This can dismiss a keyboard or dialog. |
| `permission` | Set `choice` to `allow` or `deny` to tap a standard Android permission button for this app. With `optional: true`, an unobstructed app can continue without a prompt. Unsupported prompts stop the run. |
| `relaunch` | Reboot the same private phone and reopen the app without reinstalling or clearing its data. Workbench verifies the new boot and checks the app launch. Use a following assertion to check persistence. |

Both `visible` and `tap` poll for up to 12 seconds by default. Override with `timeoutMs` from 500 to 30000. An in-progress accessibility read can take longer. The first failed or inconclusive step stops the journey. A missing expectation on a readable app screen fails. Ambiguous controls, service restarts and incomplete inspections can leave a step inconclusive. When screenshots are enabled, completed steps retain their PNG evidence if the run is cancelled.

### Reach something further down

Use `scroll` before you tap or check an item in a long list or form.

```json
{ "action": "scroll", "direction": "down", "label": "Parcel 47", "maxScrolls": 10, "within": "parcels" },
{ "action": "tap", "label": "Parcel 47" },
{ "action": "visible", "label": "Opened Parcel 47" }
```

Supply `direction` and exactly one `label` or `id`, with the same matching rules as a tap. `maxScrolls` is a limit in pages from 1 to 20. It is 10 if omitted. `within` is the resource ID of the scrolling area. Workbench then searches and scrolls only there. Use it when a screen has several scrolling areas or repeats a label outside the list.

Workbench asks the scrolling area to move through Android’s accessibility actions. It sends no swipe, so it cannot press or drag a row by accident. It checks the foreground app before each request and waits until the list stops moving before it looks again. A match cut off by an edge is moved fully into view if the app supports that.

| Result | When |
| --- | --- |
| Pass | One match is visible and its center is clear of system bars and the keyboard. A match that is already on screen passes without a scroll. |
| Fail | The end was reached or nothing could scroll, and the target did not appear. The end is confirmed after a three-second wait for more items. |
| Inconclusive | The limit was reached with more to scroll, the content did not move, several controls matched, several areas could scroll, the direction was unclear, or a permission prompt or system bar was in the way. |

The result states how many scrolls were used and keeps the last screen. End with a separate visible check.

- The search starts at the current position. It cannot see items in the other direction.
- A match must be unique on the screen where it is found. A duplicate further on stays unknown.
- Sideways lists are ignored. An app’s own floating button or toolbar over a row cannot be detected, so check the outcome after a tap.
- A page with more than 512 accessibility elements cannot be read. This mostly affects long forms that build every row at once.
- One step stops after three minutes. All steps share the ten-minute run limit.

To cover another path without writing JSON, use the [journey editor](android-journey-editor.md) in the web app. It creates a new journey from a registered offline build.

## Read a deployed JSON endpoint

The emulator has no general internet access. A trusted **debug build** can request a public JSON document from a registered site through a private bridge. Use a test endpoint with synthetic data. Everyone who can review this app’s screenshots may see the returned content.

1. Configure the debug client to GET `http://127.0.0.1:18765/qa-data` over HTTP/1.1 with the exact path and host. Linux also supports the older `http://10.0.2.2:18765/qa-data` endpoint. Allow cleartext for the test client only. Keep the production build separate.
2. Register the source and bind the app to it on the Workbench host. Use a journey that checks a fresh expected value on screen, then checks again after a refresh when relevant.

```sh
qa source add staging message --path /message.json --format json
qa android add inbox --apk debug.apk --journey inbox.json --environment staging --source message
qa verify --android inbox --plan
qa verify --android inbox --expect STAMP --background
```

Each read makes one guest GET from Workbench to the pinned site and path. The app cannot choose the destination or supply query parameters, headers or a body to the site. No redirects, sign-in or cookies are used. The response must have HTTP 200, a JSON media type and at most 256 KiB of valid UTF-8 JSON. Up to eight sequential reads are allowed. A lost connection, failed read or zero deliveries prevents a pass.

The report includes the approved source, host, delivery counts and total bytes. The bridge keeps no response body. Successful delivery proves the transfer only. Use visible assertions to check how the app handled the data. A replacement APK keeps its approved endpoint unless you specify a new one or use `--replace --offline`. If the source changes, review and re-register it explicitly.

The [sample client](../examples/android/guest/MainActivity.java) displays a `message` property at startup and when you tap **Read again**. With the host prerequisites and `JAVA_HOME` pointing to JDK 21, run this round trip using a temporary local server. It checks two unpredictable messages and verifies the exported screenshots. The script generates a disposable signing key. On a Mac, add `--native` to the end of each sample build command below.

```sh
sample=$(mktemp -d)
bash examples/android/guest/build.sh "$sample/bridge.apk"
QA_TEST_ANDROID_BRIDGE_APK="$sample/bridge.apk" node --test test/android-backend.test.ts
```

## Try the scrolling sample

The [list sample](../examples/android/list/MainActivity.java) is a small offline app with 60 rows, a sideways strip and a long form. Its [journey](../examples/android/list/journey.json) opens one row far down, returns to the top and submits the form. With the host prerequisites and `JAVA_HOME` pointing to JDK 21, run the following from the Workbench checkout.

```sh
sample=$(mktemp -d)
bash examples/android/list/build.sh "$sample/list.apk"
QA_TEST_ANDROID_LIST_APK="$sample/list.apk" node --test test/android-scroll.test.ts
```

The test starts four phones, one after another. It runs the full journey, then checks that a missing row fails and that a repeated label and a low limit stay inconclusive. To see the reports in the web app, register the sample.

```sh
qa android add parcels --apk "$sample/list.apk" --journey examples/android/list/journey.json
qa verify --android parcels --plan
qa verify --android parcels --expect STAMP
```

## Host requirements and limits

- Use a [local Linux x86_64 or Apple Silicon host](android-native.md), or a separate [Linux runner over SSH](android-remote.md). Both hosts use JDK 21, Python 3.9 or later and the Android SDK with platform 36, build-tools 35.0.0, current platform and command line tools, the emulator and the Android 36.1 Play image for that host. `qa android setup` previews what is missing and `qa android doctor` checks the result. Add `--smoke` for a real sample run.
- Use one regular, unlinked APK of at most 160 MiB with a launcher activity. Choose offline, one approved public JSON read endpoint or [reviewed staging routes](android-staging.md). Split APK sets, app bundles, device selection and arbitrary commands are unsupported.
- Each run creates a 540 × 1140 virtual phone with three-button navigation and 3 GiB of RAM. Linux uses a 12 GiB temporary filesystem limit. A dedicated ADB server connects the runner to its fresh AVD. Workbench builds and signs the inspector with a temporary identity. It discards the phone and identity afterward.
- The ten-minute run limit includes boot and installation. The Android 36.1 image can restart a system service while saving a foreground task thumbnail on force-stop. A deliberate reboot avoids this failure mode and tests app data across a full device restart. Unexpected system service restarts invalidate the current measurement.
- Native controls and Flutter semantics can expose labels. Custom drawings without accessibility data cannot be identified from screenshots by this driver. This check covers the virtual phone only. The [Timekeeper notification check](../examples/projects/timekeeper/README.md#android-notification-actions) remains a separate source-based profile.

## Exercise the driver

`node --test test/android-driver.test.ts test/android-scroll.test.ts test/android-opening.test.ts` runs the input, device-state, scroll and `--visible` tests without starting a phone. To exercise the full example against a trusted local Timekeeper build, run the following command from the Workbench checkout.

```sh
QA_TEST_TIMEKEEPER_APK=/path/to/timekeeper.apk node --test test/android-driver.test.ts
```

This opt-in test checks that a mismatched package and digest are rejected before launch. It then verifies each expected screenshot and removes the private test output.
