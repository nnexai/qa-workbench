# Test a signed Android APK

Use an installable, standalone APK and a JSON journey. Workbench tests the built app through Android’s accessibility tree on a disposable phone. A checkout, Gradle and the app’s signing key are unnecessary.

```sh
qa android doctor
qa android add timer --apk /path/to/timekeeper.apk --journey examples/android/timekeeper.json
qa verify --android timer --plan
qa verify --android timer
```

The [Timekeeper journey](../examples/android/timekeeper.json) creates a synthetic project, starts a timer and checks it after a cold launch. It stops the timer and looks for the saved project. Use `qa android add timer --apk /path/to/new.apk --replace` to check a different build with the same steps. When several journeys share that build, [update them together](android-updates.md). Registration keeps a private copy of the APK. Supply trusted builds only.

## Write a journey

After registration, open **Runs → Test a deployment → Android apps** to inspect the APK, follow a live journey, stop it, or review the captured images. For an unattended job use `qa verify --android timer --background` and collect its ID with `qa verify --result ID --wait --out phone.zip --include evidence`. The ZIP contains the APK identity, steps and screenshots. It excludes the APK and the input file. Screen images can still contain everything the app displayed.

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

The example above needs an app with the corresponding package and controls. Use `qa android --schema` for the input format. Each journey has 1–24 steps and must end with a `visible` assertion. An optional `title` names any step in results. Use **synthetic data only**. Text and labels may appear in saved plans, screenshots and reports.

| Action | Behavior |
| --- | --- |
| `visible` | Wait for a visible control in the foreground app. A label matches one complete, case-sensitive line of text or accessibility description after trimming. An ID is the app’s resource name alone, for example `note_title`. Supply exactly one of `label` and `id`. |
| `tap` | Wait for a unique, enabled match with the same selector rules. Tap the center of the control and check the outcome in a following step. |
| `type` | Enter `text` in the focused, editable, non-password field. Start with an empty field. Workbench checks the resulting value. Use 1–64 ASCII letters, digits, spaces, dots, hyphens, underscores or @ signs, starting with a letter or digit. |
| `back` | Press Android Back while the app is in front. This can dismiss a keyboard or dialog. |
| `permission` | Set `choice` to `allow` or `deny` to tap a standard Android permission button for this app. With `optional: true`, an unobstructed app can continue without a prompt. Unsupported prompts stop the run. |
| `relaunch` | Reboot the same private phone and reopen the app without reinstalling or clearing its data. Workbench verifies the new boot and checks the app launch. Use a following assertion to check persistence. |

Both `visible` and `tap` poll for up to 12 seconds by default. Override with `timeoutMs` from 500 to 30000. An in-progress accessibility read can take longer. The first failed or inconclusive step stops the journey. A missing expectation on a readable app screen fails. Ambiguous controls, service restarts and incomplete inspections can leave a step inconclusive. Completed steps retain their PNG evidence if the run is cancelled.

To cover another path without writing JSON, use the [journey editor](android-journey-editor.md) in the web app. It creates a new journey from a registered offline build.

## Read a deployed JSON endpoint

The emulator has no general internet access. A trusted **debug build** can request a public JSON document from a registered site through a private bridge. Use a test endpoint with synthetic data. Everyone who can review this app’s screenshots may see the returned content.

1. Configure the debug client to GET `http://10.0.2.2:18765/qa-data` over HTTP/1.1 with the exact path and host. Allow cleartext for the test client only. Keep the production build separate.
2. Register the source and bind the app to it on the Workbench host. Use a journey that checks a fresh expected value on screen, then checks again after a refresh when relevant.

```sh
qa source add staging message --path /message.json --format json
qa android add inbox --apk debug.apk --journey inbox.json --environment staging --source message
qa verify --android inbox --plan
qa verify --android inbox --expect STAMP --background
```

Each read makes one guest GET from Workbench to the pinned site and path. The app cannot choose the destination or supply query parameters, headers or a body to the site. No redirects, sign-in or cookies are used. The response must have HTTP 200, a JSON media type and at most 256 KiB of valid UTF-8 JSON. Up to eight sequential reads are allowed. A lost connection, failed read or zero deliveries prevents a pass.

The report includes the approved source, host, delivery counts and total bytes. The bridge keeps no response body. Successful delivery proves the transfer only. Use visible assertions to check how the app handled the data. A replacement APK keeps its approved endpoint unless you specify a new one or use `--replace --offline`. If the source changes, review and re-register it explicitly.

The [sample client](../examples/android/guest/MainActivity.java) displays a `message` property at startup and when you tap **Read again**. With the host prerequisites and `JAVA_HOME` pointing to JDK 21, run this round trip using a temporary local server. It checks two unpredictable messages and verifies the exported screenshots. The script generates a disposable signing key inside a private namespace.

```sh
sample=$(mktemp -d)
bash examples/android/guest/build.sh "$sample/bridge.apk"
QA_TEST_ANDROID_BRIDGE_APK="$sample/bridge.apk" node --test test/android-backend.test.ts
```

## Host requirements and limits

- Linux x86_64, KVM, bubblewrap with private namespaces, Python 3 and JDK 21. Set `JAVA_HOME` if needed.
- The local Android SDK needs the emulator, platform tools, command line tools under `latest`, platform 36, build-tools 35.0.0 and the `system-images;android-36.1;google_apis_playstore;x86_64` image. Set `ANDROID_HOME` if the SDK is outside `~/Android/Sdk`. The doctor checks local prerequisites without starting a phone or downloading components.
- Use one regular, unlinked APK of at most 160 MiB with a launcher activity. The app must work offline or use the guest bridge above. Split APK sets, app bundles, device selection and arbitrary commands are unsupported.
- Each run creates a 540 × 1140 virtual phone with three-button navigation, 3 GiB of RAM and a 12 GiB temporary filesystem limit. A private ADB server connects only to this phone. Host ADB, USB, existing AVDs, user credentials and external networking are outside the device namespace. The inspector is built and signed there with a temporary identity. The phone and identity are discarded afterward.
- The ten-minute run limit includes boot and installation. The Android 36.1 image can restart a system service while saving a foreground task thumbnail on force-stop. A deliberate reboot avoids this failure mode and tests app data across a full device restart. Unexpected system service restarts invalidate the current measurement.
- Native controls and Flutter semantics can expose labels. Custom drawings without accessibility data cannot be identified from screenshots by this driver. This check covers the virtual phone only. The [Timekeeper notification check](../examples/projects/timekeeper/README.md#android-notification-actions) remains a separate source-based profile.

## Exercise the driver

`node --test test/android-driver.test.ts` runs the input and device-state tests without starting a phone. To exercise the full example against a trusted local Timekeeper build, run the following command from the Workbench checkout.

```sh
QA_TEST_TIMEKEEPER_APK=/path/to/timekeeper.apk node --test test/android-driver.test.ts
```

This opt-in test checks that a mismatched package and digest are rejected before launch. It then verifies each expected screenshot and removes the private test output.
