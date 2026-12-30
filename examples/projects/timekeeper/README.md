# Timekeeper tracking, editing, reports and Android notifications

## Editing an overnight shift

The default `editing` check opens a real Flutter report, selects one of two overlapping sessions in the same project and changes the first 15 minutes to a break. `editing/discard` verifies that the timeline reverts while an immediately saved tag remains. `editing/split` cancels a preview, then confirms a midnight split with unsaved edits. Each case reopens a temporary Hive database, checks the stored records and returns to Reports.

The tag chip changes immediately. Done remains disabled while Hive writes the change. The check waits for Done to become available, then for the dialog to close and the tag to appear in the editor before pressing Back. Pressing Back earlier can dismiss the tag dialog and miss the discard prompt.

Run `qa work run timekeeper --checks editing --summary` after registering the current recipe. The [coverage guide](../../../docs/timekeeper-coverage.md) explains the independent storage checks, four screenshots, two JSON files and deliberate failure controls.

## Reports and CSV downloads

The browser checks build the real Flutter web app offline. A test entry point adds three synthetic sessions to an empty Hive database in each fresh Chrome profile. The browser clock starts on January 5, 2027 in Europe/Berlin. No device or existing time records are used.

The overnight shift runs from Sunday 23:30 to Monday 01:45, with a 15-minute break at 00:15. A Sunday handover and Monday planning session distinguish the two ranges.

| Report range | Shift in report | Total in report | Work in downloaded CSV |
| --- | ---: | ---: | ---: |
| Dec 28 – Jan 3 | 30 min | 45 min | 135 min |
| Jan 4 – Jan 5 | 90 min | 120 min | 150 min |

Reports clip work at midnight. Timekeeper exports every overlapping session in full, as specified by its `test/integration/export_test.dart`. **Adding the two CSVs counts the same 120 minutes twice.** The download check records the difference in `report-export.json` and saves `last-week.png`, `this-week.png` and their matching CSVs. It checks every field, then verifies that a swapped week and a changed duration are rejected.

## Next period

The navigation check compares two fresh Chrome touch contexts at 430 × 860. It matches the rendered dates and arrow, then taps the center of **Next period** in each. The ring in `next-target.png` appears only in that screenshot. `next-canvas.png`, `next-semantics.png` and `next-period.json` show the outcomes and which element received the tap.

On revision `2d6806d` with Chrome 159 on Linux, plain canvas advances to this week. With Flutter's accessibility layer enabled, the export label extends over the arrow. The same tap downloads last week's CSV and leaves the range unchanged. The navigation check reports this failure separately. The download check uses **Return to current range**.

## Running the checks

The workbench runs these commands in a disposable source archive with writable SDK and package-cache overlays at `/sdk` and `/pub`, loopback-only networking, Chrome and workbench dependencies.

```sh
node /bench/examples/projects/timekeeper/prepare.mjs
node --test --test-reporter=tap /bench/examples/projects/timekeeper/journey.mjs
node --test --test-reporter=tap /bench/examples/projects/timekeeper/navigation.mjs
```

## Android notification actions

The optional `notifications` check starts a project, uses the Android shade to pause, resume and stop it, and compares each transition with the foreground app and Android's posted notifications. A successful run demonstrates that the timer stays still during a break, advances again, retains the break, and disappears from the shade on Stop. The foreground app stays open underneath the shade throughout.

```sh
qa project inspect ../timekeeper --android
qa project add ../timekeeper --android
qa project doctor timekeeper
qa work run timekeeper --checks notifications --summary
```

This is an opt-in Linux check for a machine with local KVM access, Flutter, its cached packages, JDK 21, the pinned Gradle distribution and its offline dependencies. It uses Android platforms 35 and 36, build-tools 35.0.0, NDK 28.2.13676358, CMake 3.22.1, the emulator, CLI and platform tools, and the Android 36.1 Google Play x86_64 image. Set `ANDROID_HOME`, `JAVA_HOME` or `GRADLE_USER_HOME` when these are outside their usual directories. No components are downloaded. Registration adds a check and a control for a deliberately ignored Pause action. The default checks stay the same.

1. A clean offline Flutter build uses a temporary debug signing identity. The build namespace has no KVM, ADB, saved Android state or signing files. It permits individual files up to 512 MiB for the unpacked engine. Its separate APK output is limited to 160 MiB.
2. A second private namespace takes only the signed APK from the build. It starts a single-use Android emulator with software rendering, a new ADB server, no existing devices and no network outside loopback. Only this stage gets `/dev/kvm`. It uses a 12 GiB temporary filesystem and a 3 GiB virtual phone. The check never contacts a host ADB server or opens an existing AVD.
3. A small, permission-free test APK reads Android accessibility nodes through the public instrumentation API. Actions are scoped to the project's own notification and use the actual control bounds. A clock can keep emitting events without an idle window. Each stage also captures the virtual display. The bench keeps the build report, state transitions and PNG evidence. APKs, keys and guest state are discarded.

This setup uses three-button navigation. The local image repeatedly restarted its display service while sampling the gesture bar, also described in [a similar emulator investigation](https://github.com/hajisensai/Fushi/blob/main/docs/agent/integration-testing.md). A system restart during the test invalidates the run. The check does not exercise background or killed-app actions, widgets, sharing, hardware GPUs or a physical phone.

On this image, leaving the foreground app can also crash Android while it saves a task thumbnail. The final inspection marks `android.json` incomplete if system services restart. It reports this specific cause only when the original system service, thumbnail thread and emulator readback failure match in the same crash. The raw guest log stays out of the proof.
